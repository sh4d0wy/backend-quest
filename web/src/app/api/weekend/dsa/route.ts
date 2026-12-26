import { getDsaWeekend } from "@/server/dsa-weekend";
import { route } from "@/server/http";

export const GET = route((_req, _ctx, userId) => getDsaWeekend(userId));
