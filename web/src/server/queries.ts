import { eq } from "drizzle-orm";
import { db } from "@/db";
import { submissions } from "@/db/schema";

/** Exercise ids with at least one AC submission. */
export async function solvedExerciseIds() {
  const rows = await db.selectDistinct({ id: submissions.exerciseId }).from(submissions).where(eq(submissions.verdict, "AC"));
  return new Set(rows.map((r) => r.id));
}
