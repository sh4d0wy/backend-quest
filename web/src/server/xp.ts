import { db } from "@/db";
import { activityDays, xpEvents } from "@/db/schema";
import { dayOf } from "./streak";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Awards XP at most once per (reason, chapter, exercise) (D9); a day with earned XP counts toward the streak. Returns the XP awarded now. */
export async function awardXp(tx: Tx, ev: { amount: number; reason: "chapter_read" | "exercise_solved"; chapterId?: number; exerciseId?: number }) {
  const [row] = await tx.insert(xpEvents).values(ev).onConflictDoNothing().returning({ amount: xpEvents.amount });
  if (!row) return 0;
  await tx.insert(activityDays).values({ day: dayOf() }).onConflictDoNothing();
  return row.amount;
}
