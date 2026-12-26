import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { problemProgress, problems } from "@/db/schema";
import { ApiError, notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked } from "@/server/queries";
import { awardXp } from "@/server/xp";

// Manual mark (D27): respects chapter locks; XP once; unmarking keeps the XP.
export const PUT = route(async (req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Problem");
  const body: unknown = await req.json().catch(() => null);
  const done = (body as { done?: unknown } | null)?.done;
  if (typeof done !== "boolean") throw new ApiError(400, "bad_request", "Body must be JSON { done: boolean }");
  const [p] = await db.select().from(problems).where(eq(problems.slug, slug));
  if (!p || p.testOnly) throw notFound("Problem"); // test-only problems can't be marked by hand (D65)
  await assertUnlocked(userId, p.chapterId);
  if (!done) {
    await db.delete(problemProgress).where(and(eq(problemProgress.userId, userId), eq(problemProgress.problemId, p.id)));
    return { done, xpAwarded: 0 };
  }
  return db.transaction(async (tx) => {
    await tx.insert(problemProgress).values({ userId, problemId: p.id }).onConflictDoNothing();
    return { done, xpAwarded: await awardXp(tx, userId, { amount: p.xp, reason: "problem_done", problemId: p.id }) };
  });
});
