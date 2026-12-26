import { checkDsaTest } from "@/server/dsa-weekend";
import { route } from "@/server/http";

export const POST = route(async (_req, ctx: { params: Promise<{ saturday: string }> }, userId) => checkDsaTest(userId, (await ctx.params).saturday));
