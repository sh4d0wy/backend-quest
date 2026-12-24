import { and, eq } from "drizzle-orm";
import { runSubmission, type JudgeResult } from "judge";
import { db } from "@/db";
import { exercises, solutionReveals, submissions } from "@/db/schema";
import { exerciseDir } from "@/server/content";
import { ApiError, notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked } from "@/server/queries";
import { awardXp } from "@/server/xp";

// No `runtime = "nodejs"` export: with cacheComponents, Next 16 rejects it and Node.js is the only runtime anyway.
const MAX_CODE_BYTES = 64 * 1024; // the judge's limit

export const POST = route(async (req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Exercise");
  const body: unknown = await req.json().catch(() => null);
  const code = (body as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || code.length === 0) throw new ApiError(400, "bad_request", "Body must be JSON { code: string } with non-empty code");
  if (Buffer.byteLength(code) > MAX_CODE_BYTES) throw new ApiError(400, "bad_request", "code must be at most 64 KB");

  const [ex] = await db.select().from(exercises).where(eq(exercises.slug, slug));
  if (!ex) throw notFound("Exercise");
  await assertUnlocked(userId, ex.chapterId); // before the insert: a locked submission is neither stored nor judged
  const [revealed] = await db.select({ id: solutionReveals.exerciseId }).from(solutionReveals).where(and(eq(solutionReveals.userId, userId), eq(solutionReveals.exerciseId, ex.id)));
  if (revealed) throw new ApiError(403, "solution_revealed", "You viewed the solution, so this side quest can't be submitted"); // D38: not stored, not judged

  // Saved before judging so the code survives a judge crash (D9).
  const [{ id }] = await db.insert(submissions).values({ userId, exerciseId: ex.id, code }).returning({ id: submissions.id });

  let result: JudgeResult;
  try {
    result = await runSubmission(exerciseDir(ex.slug), code);
  } catch (e) {
    console.error(`judge failed for submission ${id}:`, e);
    throw new ApiError(503, "judge_unavailable", "The judge is unavailable (is Docker running and node:24-alpine pulled?). Your code was saved.");
  }

  return db.transaction(async (tx) => {
    const [kept] = await tx.update(submissions).set({ verdict: result.verdict, results: result, judgedAt: new Date() }).where(eq(submissions.id, id)).returning({ id: submissions.id });
    if (!kept) return { submissionId: id, result, xpAwarded: 0, solved: false }; // deleted by a plan reset while judging (D61): award nothing
    const xpAwarded = result.verdict === "AC" ? await awardXp(tx, userId, { amount: ex.xp, reason: "exercise_solved", exerciseId: ex.id }) : 0;
    const solved = result.verdict === "AC"
      || (await tx.select({ id: submissions.id }).from(submissions).where(and(eq(submissions.userId, userId), eq(submissions.exerciseId, ex.id), eq(submissions.verdict, "AC"))).limit(1)).length > 0;
    return { submissionId: id, result, xpAwarded, solved };
  });
});
