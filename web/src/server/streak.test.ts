import assert from "node:assert/strict";
import { test } from "node:test";
import { computeStreak, dayOf } from "./streak";

const today = "2026-12-07";

test("no activity", () => {
  assert.deepEqual(computeStreak([], today), { current: 0, longest: 0, activeToday: false });
});

test("run ending today", () => {
  assert.deepEqual(computeStreak(["2026-12-05", "2026-12-06", "2026-12-07"], today), { current: 3, longest: 3, activeToday: true });
});

test("run ending yesterday is still alive", () => {
  assert.deepEqual(computeStreak(["2026-12-05", "2026-12-06"], today), { current: 2, longest: 2, activeToday: false });
});

test("last activity two days ago breaks the streak", () => {
  assert.deepEqual(computeStreak(["2026-12-04", "2026-12-05"], today), { current: 0, longest: 2, activeToday: false });
});

test("gaps: longest is an older run, current is the latest one; unsorted and duplicate input", () => {
  const days = ["2026-12-07", "2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-12-06", "2026-12-07", "2026-11-20"];
  assert.deepEqual(computeStreak(days, today), { current: 2, longest: 4, activeToday: true });
});

test("runs across month and year boundaries", () => {
  assert.deepEqual(computeStreak(["2026-12-30", "2026-12-31", "2027-01-01"], "2027-01-02"), { current: 3, longest: 3, activeToday: false });
  assert.deepEqual(computeStreak(["2026-02-28", "2026-03-01"], "2026-03-01").current, 2);
});

test("dayOf formats YYYY-MM-DD", () => {
  assert.match(dayOf(new Date("2026-12-07T12:00:00Z")), /^\d{4}-\d{2}-\d{2}$/);
});
