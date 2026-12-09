import assert from "node:assert/strict";
import { test } from "node:test";
import { monthGrid } from "./PlanCalendar";

test("monthGrid: Mon-first months covering a 90-day plan", () => {
  const g = monthGrid("2026-12-09", "2027-03-08");
  assert.deepEqual(g.map((m) => m.key), ["2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01"]);
  assert.equal(g[0].cells.indexOf("2026-12-01"), 1); // Dec 1 2026 is a Tuesday
  assert.equal(g[1].cells.indexOf("2027-01-01"), 4); // Friday
  assert.equal(g[2].cells.filter(Boolean).length, 28);
  assert.equal(g[3].cells.at(-1), "2027-03-31");
});
