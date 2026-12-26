import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { leetcodeAccount, problemProgress, problems } from "@/db/schema";
import { ApiError } from "./http";
import { fetchRecentAc, type RecentAc } from "./leetcode";
import { awardXp, type Tx } from "./xp";

const MIN_INTERVAL_MS = 60_000;

const account = (userId: string) => eq(leetcodeAccount.userId, userId);

export async function getAccount(userId: string) {
  const [a] = await db.select().from(leetcodeAccount).where(account(userId));
  return { username: a?.username ?? null, syncedAt: a?.syncedAt?.toISOString() ?? null, lastError: a?.lastError ?? null };
}

/** Links (or with null unlinks) a username; a new link starts with no sync history. */
export async function setUsername(userId: string, username: string | null) {
  const row = { userId, username, syncedAt: null, lastError: null };
  await db.insert(leetcodeAccount).values(row).onConflictDoUpdate({ target: leetcodeAccount.userId, set: row });
}

/** Fetches the recent ACs; on failure stores the message as the account's lastError (and runs `onError`) and throws 502. */
export async function fetchOrRecord(userId: string, username: string, onError?: (message: string) => Promise<unknown>) {
  try {
    return await fetchRecentAc(username);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await Promise.all([db.update(leetcodeAccount).set({ lastError: message }).where(account(userId)), onError?.(message)]);
    throw new ApiError(502, "leetcode_unavailable", message);
  }
}

/**
 * Marks every known problem in the user's recent accepted list as done, ignoring chapter locks (D29).
 * XP and the streak day are dated at the submission. Skips LeetCode within 60 s of the last successful sync.
 */
export async function syncLeetCode(userId: string) {
  const [acc] = await db.select().from(leetcodeAccount).where(account(userId));
  if (!acc?.username) throw new ApiError(400, "bad_request", "No LeetCode username is linked");
  if (acc.syncedAt && Date.now() - acc.syncedAt.getTime() < MIN_INTERVAL_MS) {
    return { matched: [] as string[], xpAwarded: 0, syncedAt: acc.syncedAt.toISOString() };
  }

  const recent = await fetchOrRecord(userId, acc.username);
  return db.transaction(async (tx) => {
    await lockLink(tx, userId, acc.username!);
    const { matched, xpAwarded } = await recordAccepted(tx, userId, recent);
    const syncedAt = await markSynced(tx, userId);
    return { matched, xpAwarded, syncedAt: syncedAt.toISOString() };
  });
}

/**
 * Locks the user's link row with this username for the transaction; throws 400 if a plan reset (D61) or an unlink/relink removed
 * or changed it while LeetCode was fetched (then nothing is written). A reset that starts later waits for this commit and deletes what it wrote.
 */
export async function lockLink(tx: Tx, userId: string, username: string) {
  const [still] = await tx.select({ userId: leetcodeAccount.userId }).from(leetcodeAccount)
    .where(and(account(userId), eq(leetcodeAccount.username, username))).for("update");
  if (!still) throw new ApiError(400, "bad_request", "No LeetCode username is linked");
}

/** Records a successful sync: syncedAt = now, lastError cleared. */
export async function markSynced(tx: Tx, userId: string) {
  const syncedAt = new Date();
  await tx.update(leetcodeAccount).set({ syncedAt, lastError: null }).where(account(userId));
  return syncedAt;
}

/** Marks every known problem in the recent accepted list as done (D29), XP and streak day dated at its earliest AC. Returns the newly marked slugs. */
export async function recordAccepted(tx: Tx, userId: string, recent: RecentAc[]) {
  // The list is newest first and may repeat a problem: keep its earliest accepted time.
  const firstAc = new Map<string, Date>();
  for (const s of recent) if (!firstAc.has(s.titleSlug) || s.at < firstAc.get(s.titleSlug)!) firstAc.set(s.titleSlug, s.at);
  const known = firstAc.size ? await tx.select().from(problems).where(inArray(problems.slug, [...firstAc.keys()])) : [];
  const matched: string[] = [];
  let xpAwarded = 0;
  for (const p of known) {
    const at = firstAc.get(p.slug)!;
    const [inserted] = await tx.insert(problemProgress).values({ userId, problemId: p.id, doneAt: at }).onConflictDoNothing().returning();
    if (!inserted) continue;
    matched.push(p.slug);
    xpAwarded += await awardXp(tx, userId, { amount: p.xp, reason: "problem_done", problemId: p.id, at });
  }
  return { matched, xpAwarded };
}
