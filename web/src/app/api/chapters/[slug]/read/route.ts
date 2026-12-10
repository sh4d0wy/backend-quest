import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { chapterProgress, chapters } from "@/db/schema";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { assertUnlocked } from "@/server/queries";
import { awardXp } from "@/server/xp";

export const POST = route(async (_req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Chapter");
  const [ch] = await db.select().from(chapters).where(and(eq(chapters.slug, slug), eq(chapters.available, true)));
  if (!ch) throw notFound("Chapter");
  await assertUnlocked(userId, ch.id);
  return db.transaction(async (tx) => {
    const [inserted] = await tx.insert(chapterProgress).values({ userId, chapterId: ch.id }).onConflictDoNothing().returning();
    const readAt = inserted?.readAt
      ?? (await tx.select().from(chapterProgress).where(and(eq(chapterProgress.userId, userId), eq(chapterProgress.chapterId, ch.id))))[0].readAt;
    const xpAwarded = await awardXp(tx, userId, { amount: ch.xp, reason: "chapter_read", chapterId: ch.id });
    return { readAt: readAt.toISOString(), xpAwarded };
  });
});
