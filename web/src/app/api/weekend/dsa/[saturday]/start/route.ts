import { startDsaTest } from "@/server/dsa-weekend";
import { route } from "@/server/http";

export const POST = route(async (_req, ctx: { params: Promise<{ saturday: string }> }, userId) => startDsaTest(userId, (await ctx.params).saturday));
