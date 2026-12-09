import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRecentAc, USERNAME } from "./leetcode";

test("good payload: slugs and submission times", () => {
  const out = parseRecentAc({ data: { recentAcSubmissionList: [{ titleSlug: "two-sum", timestamp: "1765238400" }, { titleSlug: "3sum", timestamp: "1765152000" }] } });
  assert.deepEqual(out, [
    { titleSlug: "two-sum", at: new Date("2025-12-09T00:00:00Z") },
    { titleSlug: "3sum", at: new Date("2025-12-08T00:00:00Z") },
  ]);
  assert.deepEqual(parseRecentAc({ data: { recentAcSubmissionList: [] } }), []);
});

test("GraphQL errors payload (e.g. unknown user) throws its message", () => {
  assert.throws(
    () => parseRecentAc({ data: { recentAcSubmissionList: null }, errors: [{ message: "That user does not exist." }] }),
    /^Error: LeetCode: That user does not exist\.$/,
  );
});

test("missing or malformed fields throw", () => {
  assert.throws(() => parseRecentAc({ data: {} }), /without recentAcSubmissionList/);
  assert.throws(() => parseRecentAc({}), /without recentAcSubmissionList/);
  assert.throws(() => parseRecentAc({ data: { recentAcSubmissionList: [{ titleSlug: "two-sum" }] } }), /missing titleSlug\/timestamp/);
  assert.throws(() => parseRecentAc({ data: { recentAcSubmissionList: [{ titleSlug: "two-sum", timestamp: 1765238400 }] } }), /missing/);
  assert.throws(() => parseRecentAc({ data: { recentAcSubmissionList: [null] } }), /missing/);
});

test("non-object body (e.g. an HTML error page) throws", () => {
  for (const bad of [null, "<html>blocked</html>", 42, undefined]) assert.throws(() => parseRecentAc(bad), /unexpected response/);
});

test("username pattern", () => {
  for (const ok of ["neet_code", "a-b-1", "x".repeat(40)]) assert.ok(USERNAME.test(ok), ok);
  for (const bad of ["", "x".repeat(41), "a b", "a/b", "ü"]) assert.ok(!USERNAME.test(bad), bad);
});
