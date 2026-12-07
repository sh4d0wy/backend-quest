import { asc, count, eq, sql, sum } from "drizzle-orm";
import { db } from "@/db";
import { activityDays, categories, chapterProgress, chapters, exercises, xpEvents } from "@/db/schema";
import { route } from "@/server/http";
import { courseChapters, solvedExerciseIds } from "@/server/queries";
import { computeStreak, dayOf, TIME_ZONE } from "@/server/streak";

const percent = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : 0);

export const GET = route(async () => {
  const [[xp], days, cats, readByCat, [exCount], solved, course] = await Promise.all([
    db.select({ total: sum(xpEvents.amount).mapWith(Number) }).from(xpEvents),
    db.select({ day: activityDays.day }).from(activityDays),
    db.select().from(categories).orderBy(asc(categories.position)),
    db.select({ category: chapters.category, read: count(), mustRead: sql<number>`count(*) filter (where ${chapters.isMust})`.mapWith(Number) })
      .from(chapterProgress).innerJoin(chapters, eq(chapters.id, chapterProgress.chapterId)).groupBy(chapters.category),
    db.select({ n: count() }).from(exercises),
    solvedExerciseIds(),
    courseChapters(),
  ]);
  const next = course.find((r) => !r.read); // the frontier
  const today = dayOf();
  const { current, longest, activeToday } = computeStreak(days.map((d) => d.day), today);
  const readOf = (slug: string) => readByCat.find((r) => r.category === slug);
  const mustTotal = cats.reduce((n, c) => n + c.mustCount, 0);
  const mustRead = cats.reduce((n, c) => n + (readOf(c.slug)?.mustRead ?? 0), 0);
  return {
    xp: xp?.total ?? 0,
    streak: { current, longest, activeToday, today, timeZone: TIME_ZONE },
    categories: cats.map((c) => {
      const read = readOf(c.slug)?.read ?? 0;
      return { slug: c.slug, title: c.title, topicCount: c.topicCount, read, percent: percent(read, c.topicCount) };
    }),
    must: { total: mustTotal, read: mustRead, percent: percent(mustRead, mustTotal) },
    exercises: { solved: solved.size, available: exCount.n },
    next: next ? { slug: next.slug, title: next.title, available: next.available } : null,
  };
});
