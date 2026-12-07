import assert from "node:assert/strict";
import { test } from "node:test";
import { unlockedChapterIds, type CourseRow } from "./unlock";

const row = (id: number, read = false): CourseRow => ({ id, read });
const ids = (rows: CourseRow[]) => [...unlockedChapterIds(rows)].sort((a, b) => a - b);

test("fresh learner: only the first chapter in course order is unlocked", () => {
  assert.deepEqual(ids([row(1), row(2), row(3)]), [1]);
});

test("reading the first unlocks the second", () => {
  assert.deepEqual(ids([row(1, true), row(2), row(3)]), [1, 2]);
});

test("an unwritten frontier blocks everything after it (e.g. idempotency stays locked for a fresh learner)", () => {
  // Rows carry no availability: chapter 1 unwritten is still the frontier, so the written chapter 3 is locked.
  assert.deepEqual(ids([row(1), row(2), row(3)]), [1]);
  assert.deepEqual(ids([row(1, true), row(2), row(3)]), [1, 2]);
});

test("a chapter inserted earlier after progress becomes the frontier; read chapters stay open", () => {
  // 1 and 3 read (4 was the frontier); then 2 appears in between unread.
  assert.deepEqual(ids([row(1, true), row(2), row(3, true), row(4)]), [1, 2, 3]);
});

test("reading every chapter unlocks all of them", () => {
  assert.deepEqual(ids([row(1, true), row(2, true), row(3, true)]), [1, 2, 3]);
});

test("empty course", () => {
  assert.deepEqual(ids([]), []);
});
