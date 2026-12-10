import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { exercises, solutionReveals } from "@/db/schema";
import { exerciseDir } from "@/server/content";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked } from "@/server/queries";

// Reveals solution.js and records it (D38): from then on the exercise's submissions are refused. Cannot be undone.
export const POST = route(async (_req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Exercise");
  const [ex] = await db.select().from(exercises).where(eq(exercises.slug, slug));
  if (!ex) throw notFound("Exercise");
  await assertUnlocked(userId, ex.chapterId);
  // Read before recording, so a missing file doesn't forfeit the exercise.
  const solution = await readFile(join(exerciseDir(ex.slug), "solution.js"), "utf8").catch((e) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw notFound("Exercise");
    throw e;
  });
  await db.insert(solutionReveals).values({ userId, exerciseId: ex.id }).onConflictDoNothing();
  return { solution };
});
