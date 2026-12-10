import { route } from "@/server/http";
import { syncLeetCode } from "@/server/leetcode-sync";

export const POST = route((_req, _ctx, userId) => syncLeetCode(userId));
