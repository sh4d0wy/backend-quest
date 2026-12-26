import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProblems, parseTestProblems } from "./problems";

const topics = ["hash-maps", "two-pointers"];
const nc = (n: number, chapter = "hash-maps") =>
  Array.from({ length: n }, (_, i) => ({ slug: `nc-${i}`, title: `NC ${i}`, difficulty: "medium", chapter, neetcode150: true }));
const parse = (list: unknown) => parseProblems(JSON.stringify(list), topics);

test("missing file = no problems", () => {
  assert.deepEqual(parseProblems(null, topics), []);
});

test("valid file: xp from difficulty, position = file order within the chapter", () => {
  const list = [
    { slug: "two-sum", title: "Two Sum", difficulty: "easy", chapter: "hash-maps", neetcode150: false },
    { slug: "3sum", title: "3Sum", difficulty: "hard", chapter: "two-pointers", neetcode150: false },
    ...nc(150),
  ];
  const out = parse(list);
  assert.equal(out.length, 152);
  assert.deepEqual(out[0], { slug: "two-sum", title: "Two Sum", chapter: "hash-maps", difficulty: "easy", neetcode150: false, xp: 10, position: 0 });
  assert.equal(out[1].xp, 30);
  assert.equal(out[1].position, 0);
  assert.equal(out[2].position, 1); // second problem of hash-maps
  assert.equal(out[2].xp, 20);
});

test("rejects a duplicate slug", () => {
  assert.throws(() => parse([...nc(150), { ...nc(1)[0] }]), /duplicate slug "nc-0"/);
});

test("rejects a bad slug", () => {
  assert.throws(() => parse([{ ...nc(1)[0], slug: "Two Sum" }]), /bad slug/);
});

test("rejects a chapter that is not a dsa topic", () => {
  assert.throws(() => parse([{ ...nc(1)[0], chapter: "idempotency" }]), /not a topic of a dsa category/);
});

test("rejects a bad difficulty", () => {
  assert.throws(() => parse([{ ...nc(1)[0], difficulty: "Easy" }]), /difficulty/);
});

test("rejects a NeetCode 150 count other than 150", () => {
  assert.throws(() => parse(nc(149)), /149 entries have neetcode150: true/);
  assert.throws(() => parse(nc(151)), /151 entries/);
});

test("rejects a non-array file", () => {
  assert.throws(() => parseProblems("{}", topics), /must be an array/);
});

test("test-only problems (D65): no neetcode150, position after the chapter's practice problems, missing file = none", () => {
  const practice = [{ slug: "two-sum", chapter: "hash-maps" }, { slug: "group-anagrams", chapter: "hash-maps" }];
  const list = [
    { slug: "contains-duplicate-ii", title: "Contains Duplicate II", difficulty: "easy", chapter: "hash-maps" },
    { slug: "valid-palindrome-ii", title: "Valid Palindrome II", difficulty: "medium", chapter: "two-pointers" },
    { slug: "isomorphic-strings", title: "Isomorphic Strings", difficulty: "easy", chapter: "hash-maps" },
  ];
  const out = parseTestProblems(JSON.stringify(list), topics, practice);
  assert.deepEqual(out[0], { slug: "contains-duplicate-ii", title: "Contains Duplicate II", chapter: "hash-maps", difficulty: "easy", neetcode150: false, xp: 10, position: 2 });
  assert.deepEqual(out.map((p) => p.position), [2, 0, 3]);
  assert.deepEqual(parseTestProblems(null, topics, practice), []);
});

test("test-only problems: rejects a practice slug, a duplicate, a bad difficulty and a non-DSA chapter", () => {
  const ok = { slug: "contains-duplicate-ii", title: "Contains Duplicate II", difficulty: "easy", chapter: "hash-maps" };
  const parseT = (list: unknown[]) => parseTestProblems(JSON.stringify(list), topics, [{ slug: "two-sum", chapter: "hash-maps" }]);
  assert.throws(() => parseT([{ ...ok, slug: "two-sum" }]), /"two-sum" is also in content\/problems.json/);
  assert.throws(() => parseT([ok, ok]), /duplicate slug/);
  assert.throws(() => parseT([{ ...ok, difficulty: "insane" }]), /difficulty must be/);
  assert.throws(() => parseT([{ ...ok, chapter: "idempotency" }]), /content\/test-problems.json\[0\].*not a topic of a dsa category/);
  assert.throws(() => parseT([{ ...ok, chapter: "no-such-topic" }]), /not a topic of a dsa category/);
});
