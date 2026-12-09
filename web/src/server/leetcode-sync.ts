import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { leetcodeAccount, problemProgress, problems } from "@/db/schema";
import { ApiError } from "./http";
import { fetchRecentAc } from "./leetcode";
import { awardXp } from "./xp";

const ACCOUNT = eq(leetcodeAccount.id, 1);
const MIN_INTERVAL_MS = 60_000;

export async function getAccount() {
  const [a] = await db.select().from(leetcodeAccount).where(ACCOUNT);
  return { username: a?.username ?? null, syncedAt: a?.syncedAt?.toISOString() ?? null, lastError: a?.lastError ?? null };
}

/** Links (or with null unlinks) a username; a new link starts with no sync history. */
export async function setUsername(username: string | null) {
  const row = { id: 1, username, syncedAt: null, lastError: null };
  await db.insert(leetcodeAccount).values(row).onConflictDoUpdate({ target: leetcodeAccount.id, set: row });
}

/**
 * Marks every known problem in the user's recent accepted list as done, ignoring chapter locks (D29).
 * XP and the streak day are dated at the submission. Skips LeetCode within 60 s of the last successful sync.
 */
export async function syncLeetCode() {
  const [acc] = await db.select().from(leetcodeAccount).where(ACCOUNT);
  if (!acc?.username) throw new ApiError(400, "bad_request", "No LeetCode username is linked");
  if (acc.syncedAt && Date.now() - acc.syncedAt.getTime() < MIN_INTERVAL_MS) {
    return { matched: [] as string[], xpAwarded: 0, syncedAt: acc.syncedAt.toISOString() };
  }

  let recent;
  try {
    recent = await fetchRecentAc(acc.username);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.update(leetcodeAccount).set({ lastError: message }).where(ACCOUNT);
    throw new ApiError(502, "leetcode_unavailable", message);
  }

  // The list is newest first and may repeat a problem: keep its earliest accepted time.
  const firstAc = new Map<string, Date>();
  for (const s of recent) if (!firstAc.has(s.titleSlug) || s.at < firstAc.get(s.titleSlug)!) firstAc.set(s.titleSlug, s.at);

  return db.transaction(async (tx) => {
    const known = firstAc.size ? await tx.select().from(problems).where(inArray(problems.slug, [...firstAc.keys()])) : [];
    const matched: string[] = [];
    let xpAwarded = 0;
    for (const p of known) {
      const at = firstAc.get(p.slug)!;
      const [inserted] = await tx.insert(problemProgress).values({ problemId: p.id, doneAt: at }).onConflictDoNothing().returning();
      if (!inserted) continue;
      matched.push(p.slug);
      xpAwarded += await awardXp(tx, { amount: p.xp, reason: "problem_done", problemId: p.id, at });
    }
    const syncedAt = new Date();
    await tx.update(leetcodeAccount).set({ syncedAt, lastError: null }).where(ACCOUNT);
    return { matched, xpAwarded, syncedAt: syncedAt.toISOString() };
  });
}
