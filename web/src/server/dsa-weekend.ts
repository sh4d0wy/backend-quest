// DB side of the DSA weekend tests (D62, D63; contracts.md "DSA weekend tests"). The rules themselves are pure, in dsa-test.ts.
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { db } from "@/db";
import { dsaTestAttempts, leetcodeAccount } from "@/db/schema";
import { CHECK_FLOOR_MS, GRACE_MS, isFinishing, pickProblems, solvedInWindow, testWindow, testXp, toDsaTest, type Attempt } from "./dsa-test";
import { ApiError, notFound } from "./http";
import { fetchOrRecord, lockLink, markSynced, recordAccepted } from "./leetcode-sync";
import { addDays } from "./plan";
import { problemsOf, readTopics } from "./queries";
import { dayOf } from "./streak";
import { openSaturdays, saturdayOf } from "./weekend";
import { awardXp } from "./xp";

type Read = Awaited<ReturnType<typeof readTopics>>;
type Ctx = { read: Read; today: string; saturdays: string[]; title: (slug: string) => string };

const attemptOf = (userId: string, saturday: string) => and(eq(dsaTestAttempts.userId, userId), eq(dsaTestAttempts.saturday, saturday));
const noUsername = () => new ApiError(400, "bad_request", "No LeetCode username is linked");

async function context(userId: string): Promise<Ctx> {
  const read = await readTopics(userId, "dsa");
  const today = dayOf();
  const titles = new Map(read.map((c) => [c.slug, c.title]));
  return { read, today, saturdays: openSaturdays(read.map((c) => c.readDay), today), title: (slug) => titles.get(slug) ?? slug };
}

/** The open Saturday's context; 404 for anything else (so a malformed date never reaches Postgres). */
async function openContext(userId: string, saturday: string) {
  const ctx = await context(userId);
  if (!ctx.saturdays.includes(saturday)) throw notFound("DSA test");
  return ctx;
}

async function username(userId: string) {
  const [acc] = await db.select({ username: leetcodeAccount.username }).from(leetcodeAccount).where(eq(leetcodeAccount.userId, userId));
  return acc?.username ?? null;
}

async function getAttempt(userId: string, saturday: string) {
  const [row] = await db.select().from(dsaTestAttempts).where(attemptOf(userId, saturday));
  return row;
}

/** The problems of the read DSA chapters, test-only ones included (problem order), which the user has done, and which are test-only (only those are picked, D68). */
async function pool(userId: string, read: Read) {
  const slugOf = new Map(read.map((c) => [c.id, c.slug]));
  const rows = await problemsOf(userId, read.map((c) => c.id), true);
  return {
    problems: rows.map((r) => ({ problemId: r.problemId, slug: r.problem.slug, title: r.problem.title, difficulty: r.problem.difficulty, chapterSlug: slugOf.get(r.chapterId)! })),
    done: new Set(rows.filter((r) => r.doneAt).map((r) => r.problemId)),
    testOnly: new Set(rows.filter((r) => r.testOnly).map((r) => r.problemId)),
  };
}

const NOTHING_LEFT = "You've solved every test problem of the DSA chapters read by this Saturday: read the next chapter to unlock a new test";

const result = (ctx: Ctx, attempt: Attempt, xpAwarded: number) =>
  ({ ...toDsaTest(ctx.saturdays.indexOf(attempt.saturday) + 1, attempt.saturday, attempt, [], ctx.title), xpAwarded, now: new Date().toISOString() });

/**
 * One check of a running test. Claims the 5 s slot with a conditional update (inside it: returns the stored row, no LeetCode call),
 * fetches the recent ACs, then in one transaction: link lock (same order as the plan reset: link, then attempt), attempt lock,
 * records the ACs like a sync, sets solvedAt, and finishes + awards the test's XP when due.
 */
async function runCheck(userId: string, name: string, saturday: string) {
  const now = new Date();
  const [claimed] = await db.update(dsaTestAttempts).set({ checkedAt: now })
    .where(and(attemptOf(userId, saturday), isNull(dsaTestAttempts.finishedAt),
      or(isNull(dsaTestAttempts.checkedAt), lt(dsaTestAttempts.checkedAt, new Date(now.getTime() - CHECK_FLOOR_MS)))))
    .returning();
  if (!claimed) {
    const row = await getAttempt(userId, saturday);
    if (!row) throw notFound("Started DSA test");
    return { attempt: row, xpAwarded: 0 };
  }

  const recent = await fetchOrRecord(userId, name, (message) =>
    db.update(dsaTestAttempts).set({ lastError: message }).where(attemptOf(userId, saturday)));

  return db.transaction(async (tx) => {
    await lockLink(tx, userId, name);
    const [row] = await tx.select().from(dsaTestAttempts).where(attemptOf(userId, saturday)).for("update");
    if (!row) throw notFound("Started DSA test"); // deleted by a plan reset (D61): write nothing
    let { xpAwarded } = await recordAccepted(tx, userId, recent);
    await markSynced(tx, userId);
    if (row.finishedAt) return { attempt: row, xpAwarded };
    const problems = solvedInWindow(row.problems, recent, row.startedAt, row.endsAt);
    const at = new Date();
    const finishedAt = isFinishing(problems, row.endsAt, at) ? at : null;
    const amount = testXp(problems.length, problems.filter((p) => p.solvedAt).length);
    if (finishedAt && amount > 0) xpAwarded += await awardXp(tx, userId, { amount, reason: "dsa_test_done", weekend: saturday, at });
    const [updated] = await tx.update(dsaTestAttempts).set({ problems, lastError: null, finishedAt }).where(attemptOf(userId, saturday)).returning();
    return { attempt: updated, xpAwarded };
  });
}

/** GET /api/weekend/dsa. Finishes an overdue running test first with one check; a failed check leaves it running (lastError). */
export async function getDsaWeekend(userId: string) {
  const [ctx, name] = await Promise.all([context(userId), username(userId)]);
  const all = () => db.select().from(dsaTestAttempts).where(eq(dsaTestAttempts.userId, userId));
  let attempts = await all();
  const overdue = attempts.find((a) => !a.finishedAt && Date.now() >= a.endsAt.getTime() + GRACE_MS);
  if (overdue && name) {
    try {
      await runCheck(userId, name, overdue.saturday);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
    attempts = await all();
  }
  const byDay = new Map(attempts.map((a) => [a.saturday, a]));
  const { problems, done, testOnly } = ctx.saturdays.some((s) => !byDay.has(s)) ? await pool(userId, ctx.read) : { problems: [], done: new Set<number>(), testOnly: new Set<number>() };
  const next = saturdayOf(addDays(ctx.today, 1));
  return {
    linked: name !== null,
    next: { saturday: next, topics: ctx.read.filter((c) => saturdayOf(c.readDay) === next).length },
    running: attempts.find((a) => !a.finishedAt)?.saturday ?? null,
    tests: ctx.saturdays.map((s, i) => {
      const attempt = byDay.get(s);
      return toDsaTest(i + 1, s, attempt, attempt ? [] : pickProblems(s, ctx.read, problems, done, testOnly), ctx.title);
    }).reverse(),
    now: new Date().toISOString(),
  };
}

/** POST .../start: freezes the pick and starts the clock; a repeat returns the existing attempt. */
export async function startDsaTest(userId: string, saturday: string) {
  const ctx = await openContext(userId, saturday);
  const existing = await getAttempt(userId, saturday);
  if (existing) return result(ctx, existing, 0);
  if (!(await username(userId))) throw noUsername();
  const { problems, done, testOnly } = await pool(userId, ctx.read);
  const pick = pickProblems(saturday, ctx.read, problems, done, testOnly);
  if (!pick.length) throw new ApiError(400, "bad_request", NOTHING_LEFT);
  const { startedAt, endsAt } = testWindow(new Date());
  // No conflict target: catches both the PK (a concurrent start of this test) and the one-running partial index (another test runs).
  const [row] = await db.insert(dsaTestAttempts).values({ userId, saturday, startedAt, endsAt, problems: pick.map((p) => ({ ...p, solvedAt: null })) })
    .onConflictDoNothing().returning();
  const attempt = row ?? await getAttempt(userId, saturday);
  if (attempt) return result(ctx, attempt, 0);
  const [running] = await db.select({ saturday: dsaTestAttempts.saturday }).from(dsaTestAttempts)
    .where(and(eq(dsaTestAttempts.userId, userId), isNull(dsaTestAttempts.finishedAt)));
  throw new ApiError(409, "test_running", `The DSA test of ${running?.saturday ?? "another Saturday"} is still running: finish it first`);
}

/** POST .../check. A finished test returns its stored state without calling LeetCode. */
export async function checkDsaTest(userId: string, saturday: string) {
  const ctx = await openContext(userId, saturday);
  const attempt = await getAttempt(userId, saturday);
  if (!attempt) throw notFound("Started DSA test");
  if (attempt.finishedAt) return result(ctx, attempt, 0);
  const name = await username(userId);
  if (!name) throw noUsername();
  const { attempt: after, xpAwarded } = await runCheck(userId, name, saturday);
  return result(ctx, after, xpAwarded);
}
