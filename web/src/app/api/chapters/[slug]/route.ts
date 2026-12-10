import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { categories, chapterProgress, chapters, exercises } from "@/db/schema";
import { chapterFile, readIfExists, splitFrontmatter } from "@/server/content";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked, problemsOf, revealedExerciseIds, solvedExerciseIds } from "@/server/queries";

export const GET = route(async (_req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Chapter");
  const [row] = await db.select({ ch: chapters, readAt: chapterProgress.readAt, subject: categories.subject }).from(chapters)
    .innerJoin(categories, eq(categories.slug, chapters.category))
    .leftJoin(chapterProgress, and(eq(chapterProgress.chapterId, chapters.id), eq(chapterProgress.userId, userId)))
    .where(and(eq(chapters.slug, slug), eq(chapters.available, true)));
  if (!row) throw notFound("Chapter");
  const { ch, readAt, subject } = row;
  await assertUnlocked(userId, ch.id);
  const file = await readIfExists(chapterFile(ch.category, ch.slug));
  if (file === null) throw notFound("Chapter");
  const [exs, solved, revealed, probs] = await Promise.all([
    db.select().from(exercises).where(eq(exercises.chapterId, ch.id)).orderBy(asc(exercises.position)),
    solvedExerciseIds(userId),
    revealedExerciseIds(userId),
    problemsOf(userId, [ch.id]),
  ]);
  return {
    subject,
    slug: ch.slug, title: ch.title, category: ch.category, order: ch.position, must: ch.isMust,
    xp: ch.xp, summary: ch.summary, readingMinutes: ch.readingMinutes,
    markdown: splitFrontmatter(file).body,
    readAt: readAt?.toISOString() ?? null,
    exercises: exs.map((e) => ({ slug: e.slug, title: e.title, difficulty: e.difficulty, xp: revealed.has(e.id) && !solved.has(e.id) ? 0 : e.xp, solved: solved.has(e.id) })),
    problems: probs.map((p) => p.problem),
  };
});
