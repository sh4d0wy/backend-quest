import { asc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { categories, chapterProgress, chapters, submissions } from "@/db/schema";
import { ApiError } from "./http";
import { unlockedChapterIds } from "./unlock";

/** Exercise ids with at least one AC submission. */
export async function solvedExerciseIds() {
  const rows = await db.selectDistinct({ id: submissions.exerciseId }).from(submissions).where(eq(submissions.verdict, "AC"));
  return new Set(rows.map((r) => r.id));
}

/** Every chapter in course order (category position, then chapter position) with its read state and lock state. */
export async function courseChapters() {
  const rows = await db.select({ id: chapters.id, slug: chapters.slug, title: chapters.title, available: chapters.available, read: isNotNull(chapterProgress.chapterId).mapWith(Boolean) })
    .from(chapters)
    .innerJoin(categories, eq(categories.slug, chapters.category))
    .leftJoin(chapterProgress, eq(chapterProgress.chapterId, chapters.id))
    .orderBy(asc(categories.position), asc(chapters.position));
  const unlocked = unlockedChapterIds(rows);
  return rows.map((r) => ({ ...r, unlocked: unlocked.has(r.id), locked: !unlocked.has(r.id) }));
}

/** Throws 403 `locked` if the chapter is locked (D20). */
export async function assertUnlocked(chapterId: number) {
  if ((await courseChapters()).find((r) => r.id === chapterId)?.locked) throw new ApiError(403, "locked", "Finish the previous chapter first");
}
