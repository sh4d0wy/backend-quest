import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { xpEvents } from "@/db/schema";
import { CONTENT_DIR, readIfExists, weekendFile } from "@/server/content";
import { route } from "@/server/http";
import { readBackendTopics } from "@/server/queries";
import { dayOf } from "@/server/streak";
import { buildWeekend, parseWeekendFile, type WeekendFile } from "@/server/weekend";

export const GET = route(async (_req, _ctx, userId) => {
  const [project, read, done] = await Promise.all([
    readIfExists(join(CONTENT_DIR, "weekend-project.md")),
    readBackendTopics(userId),
    db.select({ weekend: xpEvents.weekend }).from(xpEvents).where(and(eq(xpEvents.userId, userId), eq(xpEvents.reason, "weekend_done"))),
  ]);
  const files = new Map<string, WeekendFile>();
  await Promise.all(read.map(async ({ slug }) => {
    const text = await readIfExists(weekendFile(slug));
    if (text !== null) files.set(slug, parseWeekendFile(slug, text));
  }));
  return { project: project ?? "", ...buildWeekend(dayOf(), read, files, new Set(done.map((d) => d.weekend!))) };
});
