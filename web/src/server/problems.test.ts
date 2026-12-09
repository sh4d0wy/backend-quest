import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProblems } from "./problems";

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
