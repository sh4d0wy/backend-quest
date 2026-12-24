// Pure (no DB import) so node:test can load it without DATABASE_URL. The 90-day plan rule (D32, contracts.md "90-day plan").
import { dayNumber } from "./streak";

export const PLAN_DAYS = 90;

export type PlanItem = {
  kind: "chapter" | "exercise" | "problem"; subject: string;
  slug: string; title: string; href: string;
  available: boolean; locked: boolean; done: boolean;
};
/** A plan item plus the day (YYYY-MM-DD, D15 zone) it was done, null = not done. */
export type PlanItemIn = Omit<PlanItem, "done"> & { doneDay: string | null };
/** Items that always share a day: a backend chapter with its exercises, or one DSA chapter or problem. */
export type Unit = PlanItemIn[];
export type Mood = "sad" | "smile" | "starry";

/** Day (1..90) of unit i (0-based) of n: contiguous, monotone, balanced; first unit day 1, last day 90 when n >= 90. */
export const unitDay = (i: number, n: number) => Math.floor((i * PLAN_DAYS) / n) + 1;

/** Under 50% sad, under 100% smile, else starry. */
export const dayMood = (done: number, total: number): Mood => (done * 2 < total ? "sad" : done < total ? "smile" : "starry");

export const addDays = (day: string, n: number) => new Date((dayNumber(day) + n) * 86_400_000).toISOString().slice(0, 10);

/** subjects = each subject's units in course order, subjects in order (so a day lists backend items, then dsa). */
export function buildPlan(startDay: string, today: string, subjects: Unit[][]) {
  const days = Array.from({ length: PLAN_DAYS }, (_, i) => ({ n: i + 1, date: addDays(startDay, i), items: [] as PlanItemIn[] }));
  for (const units of subjects) units.forEach((u, i) => days[unitDay(i, units.length) - 1].items.push(...u));
  return {
    startDay, endDay: addDays(startDay, PLAN_DAYS - 1), today,
    dayNumber: dayNumber(today) - dayNumber(startDay) + 1,
    days: days.map(({ n, date, items }) => {
      // Late completions count: finishing a past day's items later upgrades its face.
      const done = items.filter((it) => it.doneDay !== null).length;
      return {
        n, date, done, total: items.length,
        mood: date > today ? null : dayMood(done, items.length),
        items: items.map(({ doneDay, ...it }): PlanItem => ({ ...it, done: doneDay !== null })),
      };
    }),
  };
}
export type Plan = ReturnType<typeof buildPlan>;

/** `PUT /api/plan` body: empty or `{}` = no reset, `{ reset: boolean }` = that; anything else (bad JSON, non-object, non-boolean reset) = null (400). */
export function parseResetBody(text: string): boolean | null {
  if (!text.trim()) return false;
  let body: unknown;
  try { body = JSON.parse(text); } catch { return null; }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { reset } = body as { reset?: unknown };
  return reset === undefined ? false : typeof reset === "boolean" ? reset : null;
}
