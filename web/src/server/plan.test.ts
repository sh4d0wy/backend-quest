import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPlan, dayMood, parseResetBody, unitDay, type PlanItemIn } from "./plan";

const item = (slug: string, doneDay: string | null = null): PlanItemIn =>
  ({ kind: "chapter", subject: "backend", slug, title: slug, href: `/chapters/${slug}`, available: true, locked: false, doneDay });

test("day split: covers 1..90, first unit day 1, last day 90, monotone, balanced", () => {
  for (const n of [90, 91, 128, 179, 246, 1000]) {
    const days = Array.from({ length: n }, (_, i) => unitDay(i, n));
    assert.equal(days[0], 1);
    assert.equal(days[n - 1], 90);
    days.forEach((d, i) => i > 0 && assert.ok(d === days[i - 1] || d === days[i - 1] + 1, `n=${n} i=${i}`));
    const counts = Array.from({ length: 90 }, (_, k) => days.filter((d) => d === k + 1).length);
    assert.ok(Math.min(...counts) >= 1, `n=${n} empty day`);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `n=${n} unbalanced`);
  }
});

test("mood thresholds", () => {
  assert.equal(dayMood(49, 100), "sad");
  assert.equal(dayMood(50, 100), "smile");
  assert.equal(dayMood(99, 100), "smile");
  assert.equal(dayMood(100, 100), "starry");
  assert.equal(dayMood(0, 3), "sad");
});

test("90 days, endDay = start + 89, dayNumber, units of a subject stay together", () => {
  const units = Array.from({ length: 128 }, (_, i) => [item(`c${i}`), item(`c${i}-ex`)]);
  const p = buildPlan("2026-12-30", "2027-01-02", [units]);
  assert.equal(p.days.length, 90);
  assert.equal(p.endDay, "2027-03-29");
  assert.equal(p.days[89].date, "2027-03-29");
  assert.equal(p.days[2].date, "2027-01-01");
  assert.equal(p.dayNumber, 4);
  assert.deepEqual(p.days[0].items.map((i) => i.slug), ["c0", "c0-ex", "c1", "c1-ex"]);
  assert.equal(p.days.reduce((s, d) => s + d.total, 0), 256);
});

test("late completions count, future days have no mood, subjects in order", () => {
  // 90 units per subject = one unit per day each; day 1 = 12-01, today = day 2.
  const backend = Array.from({ length: 90 }, (_, i) => [item(`b${i}`)]);
  const dsa = Array.from({ length: 90 }, (_, i) => [{ ...item(`d${i}`), subject: "dsa" }]);
  backend[0][0].doneDay = "2026-12-01"; // day 1, on time
  dsa[0][0].doneDay = "2026-12-02";     // day 1's item, a day late
  dsa[1][0].doneDay = "2026-12-02";     // day 2's item, on time
  dsa[2][0].doneDay = "2026-12-02";     // day 3's item, early
  const p = buildPlan("2026-12-01", "2026-12-02", [backend, dsa]);
  const [d1, d2, d3] = p.days;
  assert.deepEqual(d1.items.map((i) => [i.slug, i.done]), [["b0", true], ["d0", true]]); // late item still shows done
  assert.deepEqual([d1.done, d1.total, d1.mood], [2, 2, "starry"]); // ...and counts toward day 1's face
  assert.deepEqual([d2.done, d2.mood], [1, "smile"]);
  assert.deepEqual([d3.done, d3.mood, p.days[89].mood], [1, null, null]);
});

test("reset body: empty or {} = no reset, boolean reset passes, anything else is invalid", () => {
  for (const t of ["", "  ", "{}", '{"reset":false}', '{"other":1}']) assert.equal(parseResetBody(t), false, t);
  assert.equal(parseResetBody('{"reset":true}'), true);
  for (const t of ["{", "null", "[]", "true", '"reset"', '{"reset":"true"}', '{"reset":1}', '{"reset":null}']) assert.equal(parseResetBody(t), null, t);
});
