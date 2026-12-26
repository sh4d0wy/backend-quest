import { and, asc, count, eq, sql, sum } from "drizzle-orm";
import { db } from "@/db";
import { activityDays, categories, chapterProgress, chapters, exercises, problemProgress, problems, subjects, xpEvents } from "@/db/schema";
import { route } from "@/server/http";
import { courseChapters, solvedExerciseIds } from "@/server/queries";
import { computeStreak, dayOf, TIME_ZONE } from "@/server/streak";

const percent = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0);
const countIf = (cond: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${cond})`.mapWith(Number);

export const GET = route(async (_req, _ctx, userId) => {
  const [[xp], days, subs, cats, readByCat, [exCount], solved, course, [probs]] = await Promise.all([
    db.select({ total: sum(xpEvents.amount).mapWith(Number) }).from(xpEvents).where(eq(xpEvents.userId, userId)),
    db.select({ day: activityDays.day }).from(activityDays).where(eq(activityDays.userId, userId)),
    db.select().from(subjects).orderBy(asc(subjects.position)),
    db.select({ c: categories }).from(categories).leftJoin(subjects, eq(subjects.slug, categories.subject))
      .orderBy(asc(subjects.position), asc(categories.position)),
    db.select({ category: chapters.category, read: count(), mustRead: countIf(sql`${chapters.isMust}`) })
      .from(chapterProgress).innerJoin(chapters, eq(chapters.id, chapterProgress.chapterId))
      .where(eq(chapterProgress.userId, userId)).groupBy(chapters.category),
    db.select({ n: count() }).from(exercises),
    solvedExerciseIds(userId),
    courseChapters(userId),
    db.select({
      total: count(), done: countIf(sql`${problemProgress.problemId} is not null`),
      ncTotal: countIf(sql`${problems.neetcode150}`), ncDone: countIf(sql`${problems.neetcode150} and ${problemProgress.problemId} is not null`),
    }).from(problems).leftJoin(problemProgress, and(eq(problemProgress.problemId, problems.id), eq(problemProgress.userId, userId)))
      .where(eq(problems.testOnly, false)), // practice problems only (D65)
  ]);
  const today = dayOf();
  const { current, longest, activeToday } = computeStreak(days.map((d) => d.day), today);
  const readOf = (slug: string) => readByCat.find((r) => r.category === slug);
  const total = (list: typeof cats, f: (c: (typeof cats)[number]["c"]) => number) => list.reduce((n, { c }) => n + f(c), 0);
  return {
    xp: xp?.total ?? 0,
    streak: { current, longest, activeToday, today, timeZone: TIME_ZONE },
    subjects: subs.map((s) => {
      const own = cats.filter(({ c }) => c.subject === s.slug);
      const topicCount = total(own, (c) => c.topicCount);
      const read = total(own, (c) => readOf(c.slug)?.read ?? 0);
      const mustTotal = total(own, (c) => c.mustCount);
      const mustRead = total(own, (c) => readOf(c.slug)?.mustRead ?? 0);
      const next = course.find((r) => r.subject === s.slug && !r.read); // this subject's frontier
      return {
        slug: s.slug, title: s.title, topicCount, read, percent: percent(read, topicCount),
        must: { total: mustTotal, read: mustRead, percent: percent(mustRead, mustTotal) },
        next: next ? { slug: next.slug, title: next.title, available: next.available } : null,
      };
    }),
    categories: cats.map(({ c }) => {
      const read = readOf(c.slug)?.read ?? 0;
      return { subject: c.subject, slug: c.slug, title: c.title, topicCount: c.topicCount, read, percent: percent(read, c.topicCount) };
    }),
    exercises: { solved: solved.size, available: exCount.n },
    problems: { done: probs.done, total: probs.total, neetcode150: { done: probs.ncDone, total: probs.ncTotal } },
  };
});
