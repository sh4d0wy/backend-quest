import { db } from "@/db";
import { activityDays, xpEvents } from "@/db/schema";
import { dayOf } from "./streak";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Awards XP at most once per (reason, chapter, exercise, problem, weekend) (D9); a day with earned XP counts toward the streak.
 * `at` = when it happened (LeetCode sync: the submission time), default now. Returns the XP awarded now.
 */
export async function awardXp(tx: Tx, userId: string, { at, ...ev }: {
  amount: number; reason: "chapter_read" | "exercise_solved" | "problem_done" | "weekend_done" | "dsa_test_done";
  chapterId?: number; exerciseId?: number; problemId?: number; weekend?: string; at?: Date;
}) {
  const [row] = await tx.insert(xpEvents).values({ ...ev, userId, createdAt: at }).onConflictDoNothing().returning({ amount: xpEvents.amount });
  if (!row) return 0;
  await tx.insert(activityDays).values({ userId, day: dayOf(at) }).onConflictDoNothing();
  return row.amount;
}
