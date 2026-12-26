import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { categories, chapterProgress, chapters, problemProgress, problems, solutionReveals, subjects, submissions } from "@/db/schema";
import { ApiError } from "./http";
import { problemUrl } from "./problems";
import { dayOf } from "./streak";
import { unlockedChapterIds } from "./unlock";

/** Exercise ids the user has at least one AC submission for. */
export async function solvedExerciseIds(userId: string) {
  const rows = await db.selectDistinct({ id: submissions.exerciseId }).from(submissions)
    .where(and(eq(submissions.userId, userId), eq(submissions.verdict, "AC")));
  return new Set(rows.map((r) => r.id));
}

export async function revealedExerciseIds(userId: string) {
  const rows = await db.select({ id: solutionReveals.exerciseId }).from(solutionReveals).where(eq(solutionReveals.userId, userId));
  return new Set(rows.map((r) => r.id));
}

/** Every chapter in course order (subject, category, chapter position) with the user's read state and lock state (per subject, D26). */
export async function courseChapters(userId: string) {
  const rows = await db.select({
    id: chapters.id, slug: chapters.slug, title: chapters.title, must: chapters.isMust, available: chapters.available, category: chapters.category,
    subject: categories.subject, read: isNotNull(chapterProgress.chapterId).mapWith(Boolean), readAt: chapterProgress.readAt,
  })
    .from(chapters)
    .innerJoin(categories, eq(categories.slug, chapters.category))
    .leftJoin(subjects, eq(subjects.slug, categories.subject)) // left: a missing subjects row (before the seed) must not hide chapters
    .leftJoin(chapterProgress, and(eq(chapterProgress.chapterId, chapters.id), eq(chapterProgress.userId, userId)))
    .orderBy(asc(subjects.position), asc(categories.position), asc(chapters.position));
  const unlocked = unlockedChapterIds(rows);
  return rows.map((r) => ({ ...r, unlocked: unlocked.has(r.id), locked: !unlocked.has(r.id) }));
}

/** The chapters of a subject the user has read, in course order, for the weekend tests (Backend D48, DSA D62). */
export async function readTopics(userId: string, subject: "backend" | "dsa") {
  return (await courseChapters(userId)).flatMap(({ id, subject: s, slug, title, must, readAt }) =>
    s === subject && readAt ? [{ id, slug, title, must, readAt, readDay: dayOf(readAt) }] : []);
}

/** Throws 403 `locked` if the chapter is locked for the user (D20). */
export async function assertUnlocked(userId: string, chapterId: number) {
  if ((await courseChapters(userId)).find((r) => r.id === chapterId)?.locked) throw new ApiError(403, "locked", "Finish the previous chapter first");
}

/**
 * The problems of these chapters in order, as the contract's `Problem` (done = by this user) plus their chapterId.
 * Practice problems only, unless `withTestOnly` (the DSA weekend test pool, D65): test-only ones never reach the curriculum.
 */
export async function problemsOf(userId: string, chapterIds: number[], withTestOnly = false) {
  if (!chapterIds.length) return [];
  const rows = await db.select({ p: problems, doneAt: problemProgress.doneAt }).from(problems)
    .leftJoin(problemProgress, and(eq(problemProgress.problemId, problems.id), eq(problemProgress.userId, userId)))
    .where(and(inArray(problems.chapterId, chapterIds), withTestOnly ? undefined : eq(problems.testOnly, false))).orderBy(asc(problems.position));
  return rows.map(({ p, doneAt }) => ({
    problemId: p.id, chapterId: p.chapterId, doneAt, testOnly: p.testOnly,
    problem: { slug: p.slug, title: p.title, difficulty: p.difficulty, url: problemUrl(p.slug), neetcode150: p.neetcode150, xp: p.xp, done: doneAt !== null },
  }));
}
