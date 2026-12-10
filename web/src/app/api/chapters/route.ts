import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { categories, chapterProgress, chapters, exercises, subjects } from "@/db/schema";
import { route } from "@/server/http";
import { courseChapters, problemsOf, solvedExerciseIds } from "@/server/queries";

export const GET = route(async (_req, _ctx, userId) => {
  const [subs, cats, chs, exs, solved, course] = await Promise.all([
    db.select().from(subjects).orderBy(asc(subjects.position)),
    db.select({ c: categories }).from(categories).leftJoin(subjects, eq(subjects.slug, categories.subject))
      .orderBy(asc(subjects.position), asc(categories.position)),
    db.select({ ch: chapters, readAt: chapterProgress.readAt }).from(chapters)
      .leftJoin(chapterProgress, and(eq(chapterProgress.chapterId, chapters.id), eq(chapterProgress.userId, userId))).orderBy(asc(chapters.position)),
    db.select({ id: exercises.id, chapterId: exercises.chapterId }).from(exercises),
    solvedExerciseIds(userId),
    courseChapters(userId),
  ]);
  const probs = await problemsOf(userId, course.map((r) => r.id));
  const locked = new Set(course.filter((r) => r.locked).map((r) => r.id));
  return {
    subjects: subs.map((s) => ({ slug: s.slug, title: s.title, order: s.position })),
    categories: cats.map(({ c }) => ({
      subject: c.subject, slug: c.slug, title: c.title, order: c.position, topicCount: c.topicCount, mustCount: c.mustCount,
      chapters: chs.filter(({ ch }) => ch.category === c.slug).map(({ ch, readAt }) => {
        const own = exs.filter((e) => e.chapterId === ch.id);
        const ownProbs = probs.filter((p) => p.chapterId === ch.id);
        return {
          slug: ch.slug, title: ch.title, order: ch.position, must: ch.isMust, available: ch.available, locked: locked.has(ch.id),
          summary: ch.summary, readingMinutes: ch.readingMinutes, definition: ch.definition, xp: ch.xp, read: readAt !== null,
          exercises: { total: own.length, solved: own.filter((e) => solved.has(e.id)).length },
          problems: { total: ownProbs.length, done: ownProbs.filter((p) => p.problem.done).length },
        };
      }),
    })),
  };
});
