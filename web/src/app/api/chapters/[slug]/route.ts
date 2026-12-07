import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { chapterProgress, chapters, exercises } from "@/db/schema";
import { chapterFile, readIfExists, splitFrontmatter } from "@/server/content";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked, solvedExerciseIds } from "@/server/queries";

export const GET = route(async (_req, ctx: SlugCtx) => {
  const slug = await slugParam(ctx, "Chapter");
  const [row] = await db.select({ ch: chapters, readAt: chapterProgress.readAt }).from(chapters)
    .leftJoin(chapterProgress, eq(chapterProgress.chapterId, chapters.id))
    .where(and(eq(chapters.slug, slug), eq(chapters.available, true)));
  if (!row) throw notFound("Chapter");
  const { ch, readAt } = row;
  await assertUnlocked(ch.id);
  const file = await readIfExists(chapterFile(ch.category, ch.slug));
  if (file === null) throw notFound("Chapter");
  const [exs, solved] = await Promise.all([
    db.select().from(exercises).where(eq(exercises.chapterId, ch.id)).orderBy(asc(exercises.position)),
    solvedExerciseIds(),
  ]);
  return {
    slug: ch.slug, title: ch.title, category: ch.category, order: ch.position, must: ch.isMust,
    xp: ch.xp, summary: ch.summary, readingMinutes: ch.readingMinutes,
    markdown: splitFrontmatter(file).body,
    readAt: readAt?.toISOString() ?? null,
    exercises: exs.map((e) => ({ slug: e.slug, title: e.title, difficulty: e.difficulty, xp: e.xp, solved: solved.has(e.id) })),
  };
});
