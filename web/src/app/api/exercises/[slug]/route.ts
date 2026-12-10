import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { loadExercise } from "judge";
import { db } from "@/db";
import { chapters, exercises, submissions } from "@/db/schema";
import { exerciseDir, splitFrontmatter } from "@/server/content";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked } from "@/server/queries";

export const GET = route(async (_req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Exercise");
  const [row] = await db.select({ ex: exercises, chapter: chapters.slug }).from(exercises)
    .innerJoin(chapters, eq(chapters.id, exercises.chapterId)).where(eq(exercises.slug, slug));
  if (!row) throw notFound("Exercise");
  const { ex, chapter } = row;
  await assertUnlocked(userId, ex.chapterId);
  const dir = exerciseDir(ex.slug);
  // Never read solution.js here (D12); hidden cases are filtered out below.
  const [problem, starterCode, tests, [solved], [last]] = await Promise.all([
    readFile(join(dir, "problem.md"), "utf8"),
    readFile(join(dir, "starter.js"), "utf8"),
    loadExercise(dir),
    db.select({ id: submissions.id }).from(submissions).where(and(eq(submissions.userId, userId), eq(submissions.exerciseId, ex.id), eq(submissions.verdict, "AC"))).limit(1),
    db.select({ code: submissions.code }).from(submissions).where(and(eq(submissions.userId, userId), eq(submissions.exerciseId, ex.id))).orderBy(desc(submissions.id)).limit(1),
  ]).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw notFound("Exercise");
    throw e;
  });
  return {
    slug: ex.slug, title: ex.title, chapter, difficulty: ex.difficulty, xp: ex.xp,
    markdown: splitFrontmatter(problem).body,
    starterCode,
    entry: tests.entry, timeLimitMs: tests.timeLimitMs ?? 1000, memoryLimitMb: tests.memoryLimitMb ?? 128,
    examples: tests.cases.flatMap((c, index) => (c.hidden ? [] : [{ index, args: c.args, expected: c.expected }])),
    totalCases: tests.cases.length,
    solved: !!solved,
    lastCode: last?.code ?? null,
  };
});
