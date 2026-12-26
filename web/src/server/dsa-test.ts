// Pure (no DB import) so node:test can load it without DATABASE_URL. The DSA weekend test rules (D62, D63, contracts.md "DSA weekend tests").
import type { RecentAc } from "./leetcode";
import { problemUrl } from "./problems";
import { dayNumber } from "./streak";
import { saturdayOf } from "./weekend";

export const DSA_TEST_SIZE = 4;
export const DSA_TEST_MINUTES = 90;
export const DSA_TEST_XP = 100;
export const GRACE_MS = 2 * 60_000; // a check this long after endsAt finishes the test
export const CHECK_FLOOR_MS = 5_000; // at most one LeetCode call per test per 5 s

const MIX: Record<string, number> = { easy: 1, medium: 2, hard: 1 };
const RANK: Record<string, number> = { easy: 0, medium: 1, hard: 2 };

/** A read DSA chapter, in course order; readDay = YYYY-MM-DD (D15 zone). */
export type DsaChapter = { slug: string; title: string; readDay: string };
/** A problem of a DSA chapter, in problem order within its chapter. */
export type PoolProblem = { problemId: number; slug: string; title: string; difficulty: string; chapterSlug: string };
/** A test problem as frozen in dsa_test_attempts.problems; solvedAt = ISO time of the AC inside the window. */
export type DsaTestProblem = PoolProblem & { solvedAt: string | null };

/**
 * The test's problems for a Saturday (D62/D63/D68): min(4, pool), pool = the unsolved (not in doneIds) test-only problems (testOnlyIds)
 * of the read chapters; practice problems are never picked. Aiming for 1 easy / 2 medium / 1 hard, that week's chapters before
 * earlier ones, chapters taking turns. May return fewer than 4, or none. Returned easy, medium, hard (stable).
 */
export function pickProblems(saturday: string, read: DsaChapter[], problems: PoolProblem[], doneIds: Set<number>, testOnlyIds: Set<number>): PoolProblem[] {
  const week = new Set(read.filter((c) => saturdayOf(c.readDay) === saturday).map((c) => c.slug));
  const earlier = new Set(read.filter((c) => c.readDay <= saturday && !week.has(c.slug)).map((c) => c.slug));
  const order = read.map((c) => c.slug);
  const of = (chapters: Set<string>) => problems.filter((p) => chapters.has(p.chapterSlug) && testOnlyIds.has(p.problemId) && !doneIds.has(p.problemId));
  const start = Math.floor(dayNumber(saturday) / 7); // rotates the first chapter weekly

  const picked: PoolProblem[] = [];
  const count = (d: string) => picked.filter((p) => p.difficulty === d).length;
  const used = (slug: string) => picked.filter((p) => p.chapterSlug === slug).length;
  // Round-robin: each turn goes to the chapter with the fewest picks so far, ties in course order rotated by the week.
  const fill = (group: PoolProblem[], mix: boolean) => {
    const chapters = order.filter((slug) => group.some((p) => p.chapterSlug === slug));
    const turn = chapters.length ? start % chapters.length : 0;
    const rotated = [...chapters.slice(turn), ...chapters.slice(0, turn)];
    const fits = (q: PoolProblem) => !picked.includes(q) && (!mix || count(q.difficulty) < (MIX[q.difficulty] ?? 0));
    while (picked.length < DSA_TEST_SIZE) {
      const next = rotated.map((slug, i) => ({ slug, i, p: group.find((q) => q.chapterSlug === slug && fits(q)) }))
        .filter((c) => c.p).sort((a, b) => used(a.slug) - used(b.slug) || a.i - b.i)[0];
      if (!next) return;
      picked.push(next.p!);
    }
  };
  const [weekGroup, earlierGroup] = [of(week), of(earlier)];
  fill(weekGroup, true);
  fill(earlierGroup, true);
  fill(weekGroup, false);
  fill(earlierGroup, false);
  return picked.toSorted((a, b) => (RANK[a.difficulty] ?? 3) - (RANK[b.difficulty] ?? 3));
}

/** Sets solvedAt for each unsolved problem with an AC of its slug in [startedAt, endsAt] (the earliest one). Kept solvedAt never changes. */
export function solvedInWindow(problems: DsaTestProblem[], recent: RecentAc[], startedAt: Date, endsAt: Date): DsaTestProblem[] {
  return problems.map((p) => {
    if (p.solvedAt) return p;
    const times = recent.filter((s) => s.titleSlug === p.slug && s.at >= startedAt && s.at <= endsAt).map((s) => s.at.getTime());
    return times.length ? { ...p, solvedAt: new Date(Math.min(...times)).toISOString() } : p;
  });
}

/** floor(100 / total) per solved problem; a full score takes the remainder so it is exactly 100. */
export function testXp(total: number, solved: number) {
  if (!total || !solved) return 0;
  const share = Math.floor(DSA_TEST_XP / total);
  return share * solved + (solved >= total ? DSA_TEST_XP - share * total : 0);
}

/** Start time truncated to whole seconds (LeetCode timestamps are seconds) and the end of the 90-minute window. */
export function testWindow(now: Date) {
  const startedAt = new Date(Math.floor(now.getTime() / 1000) * 1000);
  return { startedAt, endsAt: new Date(startedAt.getTime() + DSA_TEST_MINUTES * 60_000) };
}

/** A successful check finishes the test when every problem is solved or it runs 2+ min after the end. */
export const isFinishing = (problems: DsaTestProblem[], endsAt: Date, now: Date) =>
  problems.every((p) => p.solvedAt) || now.getTime() >= endsAt.getTime() + GRACE_MS;

export type Attempt = {
  saturday: string; startedAt: Date; endsAt: Date; problems: DsaTestProblem[];
  checkedAt: Date | null; lastError: string | null; finishedAt: Date | null;
};

/** The contract's DsaTest. `problems` = the frozen attempt's, or the live pick (hidden: no slug/title/url) when not started. */
export function toDsaTest(n: number, saturday: string, attempt: Attempt | undefined, pick: PoolProblem[], chapterTitle: (slug: string) => string) {
  const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
  const chapter = (slug: string) => ({ slug, title: chapterTitle(slug) });
  const problems = attempt
    ? attempt.problems.map((p) => ({ slug: p.slug, title: p.title, url: problemUrl(p.slug), difficulty: p.difficulty, chapter: chapter(p.chapterSlug), solvedAt: p.solvedAt }))
    : pick.map((p) => ({ slug: null, title: null, url: null, difficulty: p.difficulty, chapter: chapter(p.chapterSlug), solvedAt: null }));
  const finished = !!attempt?.finishedAt;
  return {
    n, saturday,
    status: !attempt ? "ready" as const : finished ? "finished" as const : "running" as const,
    durationMin: DSA_TEST_MINUTES, xp: DSA_TEST_XP,
    startedAt: iso(attempt?.startedAt), endsAt: iso(attempt?.endsAt), finishedAt: iso(attempt?.finishedAt),
    checkedAt: iso(attempt?.checkedAt), lastError: attempt?.lastError ?? null,
    xpEarned: finished ? testXp(problems.length, problems.filter((p) => p.solvedAt).length) : null,
    problems,
  };
}
