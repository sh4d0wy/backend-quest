import { db } from "@/db";
import { notFound, route } from "@/server/http";
import { readBackendTopics } from "@/server/queries";
import { dayOf } from "@/server/streak";
import { openSaturdays, WEEKEND_XP } from "@/server/weekend";
import { awardXp } from "@/server/xp";

export const POST = route(async (_req, ctx: { params: Promise<{ saturday: string }> }, userId) => {
  const { saturday } = await ctx.params;
  const read = await readBackendTopics(userId);
  // Exact match against the generated dates, so any malformed value is a 404 too.
  if (!openSaturdays(read.map((t) => t.readDay), dayOf()).includes(saturday)) throw notFound("Weekend test");
  return db.transaction(async (tx) => ({ xpAwarded: await awardXp(tx, userId, { amount: WEEKEND_XP, reason: "weekend_done", weekend: saturday }) }));
});
