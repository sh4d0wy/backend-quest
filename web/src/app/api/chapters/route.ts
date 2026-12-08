import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { categories, chapterProgress, chapters, exercises } from "@/db/schema";
import { route } from "@/server/http";
import { courseChapters, solvedExerciseIds } from "@/server/queries";

export const GET = route(async () => {
  const [cats, chs, exs, solved, course] = await Promise.all([
    db.select().from(categories).orderBy(asc(categories.position)),
    db.select({ ch: chapters, readAt: chapterProgress.readAt }).from(chapters)
      .leftJoin(chapterProgress, eq(chapterProgress.chapterId, chapters.id)).orderBy(asc(chapters.position)),
    db.select({ id: exercises.id, chapterId: exercises.chapterId }).from(exercises),
    solvedExerciseIds(),
    courseChapters(),
  ]);
  const locked = new Set(course.filter((r) => r.locked).map((r) => r.id));
  return {
    categories: cats.map((c) => ({
      slug: c.slug, title: c.title, order: c.position, topicCount: c.topicCount, mustCount: c.mustCount,
      chapters: chs.filter(({ ch }) => ch.category === c.slug).map(({ ch, readAt }) => {
        const own = exs.filter((e) => e.chapterId === ch.id);
        return {
          slug: ch.slug, title: ch.title, order: ch.position, must: ch.isMust, available: ch.available, locked: locked.has(ch.id),
          summary: ch.summary, readingMinutes: ch.readingMinutes, definition: ch.definition, xp: ch.xp, read: readAt !== null,
          exercises: { total: own.length, solved: own.filter((e) => solved.has(e.id)).length },
        };
      }),
    })),
  };
});
