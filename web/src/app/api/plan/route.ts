import { and, asc, eq, min } from "drizzle-orm";
import { db } from "@/db";
import { activityDays, chapterProgress, dsaTestAttempts, exercises, leetcodeAccount, problemProgress, solutionReveals, studyPlan, submissions, xpEvents } from "@/db/schema";
import { ApiError, route } from "@/server/http";
import { buildPlan, parseResetBody, type Unit } from "@/server/plan";
import { courseChapters, problemsOf } from "@/server/queries";
import { dayOf } from "@/server/streak";

const doneDay = (at: Date | null) => (at ? dayOf(at) : null);

async function getPlan(userId: string) {
  const [row] = await db.select().from(studyPlan).where(eq(studyPlan.userId, userId));
  if (!row) return null;
  const [course, exs] = await Promise.all([
    courseChapters(userId),
    // Each exercise with the user's first AC time (null = unsolved).
    db.select({ chapterId: exercises.chapterId, slug: exercises.slug, title: exercises.title, solvedAt: min(submissions.createdAt) })
      .from(exercises)
      .leftJoin(submissions, and(eq(submissions.exerciseId, exercises.id), eq(submissions.userId, userId), eq(submissions.verdict, "AC")))
      .groupBy(exercises.id).orderBy(asc(exercises.position), asc(exercises.id)),
  ]);
  const probs = await problemsOf(userId, course.filter((c) => c.subject === "dsa").map((c) => c.id));

  const units = new Map<string, Unit[]>(); // subject -> units, in course (subject) order
  for (const c of course) {
    const { available, locked, subject } = c;
    const chapter: Unit = [{ kind: "chapter", subject, slug: c.slug, title: c.title, href: `/chapters/${c.slug}`, available, locked, doneDay: doneDay(c.readAt) }];
    const exItems: Unit = exs.filter((e) => e.chapterId === c.id).map((e) => (
      { kind: "exercise", subject, slug: e.slug, title: e.title, href: `/exercises/${e.slug}`, available, locked, doneDay: doneDay(e.solvedAt) }));
    const probUnits: Unit[] = probs.filter((p) => p.chapterId === c.id).map(({ problem: p, doneAt }) => (
      [{ kind: "problem", subject, slug: p.slug, title: p.title, href: p.url, available, locked, doneDay: doneDay(doneAt) }]));
    // Backend: exercises ride on their chapter's day; DSA: chapter and each problem are separate units (D32).
    const list = units.get(subject) ?? units.set(subject, []).get(subject)!;
    if (subject === "dsa") list.push(chapter, ...probUnits);
    else list.push([...chapter, ...exItems]);
  }
  return buildPlan(row.startDay, dayOf(), [...units.values()]);
}

export const GET = route(async (_req, _ctx, userId) => ({ plan: await getPlan(userId) }));

// Starts or restarts the plan: day 1 = today (D15 zone). `{ reset: true }` also wipes all of the user's progress and unlinks LeetCode (D61).
export const PUT = route(async (req, _ctx, userId) => {
  const reset = parseResetBody(await req.text());
  if (reset === null) throw new ApiError(400, "bad_request", "Body must be empty or JSON { reset?: boolean }");
  const startDay = dayOf();
  await db.transaction(async (tx) => {
    if (reset) {
      // Order matters (READ COMMITTED): the first deletes (link, DSA test attempts, submissions) wait for an in-flight LeetCode sync, DSA test check
      // or judge result holding their row locks, so the later deletes run after it commits and also remove what it wrote; one starting afterwards
      // finds its row gone and writes nothing. A DSA check locks the link before its attempt, the same order as here, so the two can't deadlock.
      for (const t of [leetcodeAccount, dsaTestAttempts, submissions, problemProgress, chapterProgress, solutionReveals, xpEvents, activityDays]) {
        await tx.delete(t).where(eq(t.userId, userId));
      }
    }
    await tx.insert(studyPlan).values({ userId, startDay }).onConflictDoUpdate({ target: studyPlan.userId, set: { startDay } });
  });
  return { plan: await getPlan(userId) };
});
