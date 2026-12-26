import assert from "node:assert/strict";
import { test } from "node:test";
import { isFinishing, pickProblems, solvedInWindow, testWindow, testXp, toDsaTest, type DsaTestProblem, type PoolProblem } from "./dsa-test";

// 2026-12-19, 2026-12-26 and 2027-01-02 are Saturdays; their week numbers (rotation seeds) are 2972, 2973 and 2974.
let nextId = 0;
const prob = (chapterSlug: string, slug: string, difficulty: string): PoolProblem => ({ problemId: ++nextId, slug, title: slug.toUpperCase(), difficulty, chapterSlug });
const ch = (slug: string, readDay: string) => ({ slug, title: slug.toUpperCase(), readDay });
const slugs = (xs: { slug: string }[]) => xs.map((x) => x.slug);
const ids = (xs: PoolProblem[], ...wanted: string[]) => new Set(xs.filter((p) => wanted.includes(p.slug)).map((p) => p.problemId));
// Every problem test-only: the D62/D63 order rules on their own.
const pickAll = (saturday: string, read: ReturnType<typeof ch>[], ps: PoolProblem[], done: Set<number>) =>
  pickProblems(saturday, read, ps, done, new Set(ps.map((p) => p.problemId)));

test("pick: unsolved of that week, then unsolved earlier, never solved ones", () => {
  const read = [ch("early", "2026-12-10"), ch("wk", "2026-12-15")];
  const ps = [
    prob("early", "e-e1", "easy"), prob("early", "e-m1", "medium"), prob("early", "e-h1", "hard"),
    prob("wk", "w-e1", "easy"), prob("wk", "w-m1", "medium"), prob("wk", "w-m2", "medium"), prob("wk", "w-h1", "hard"),
  ];
  assert.deepEqual(slugs(pickAll("2026-12-19", read, ps, new Set())), ["w-e1", "w-m1", "w-m2", "w-h1"]);
  // One unsolved left in the week: the earlier chapter fills the mix, its unsolved easy beats a solved medium.
  assert.deepEqual(slugs(pickAll("2026-12-19", read, ps, ids(ps, "w-m1", "w-m2", "w-h1"))), ["w-e1", "e-e1", "e-m1", "e-h1"]);
  // Only two unsolved left: a shorter test, no solved problem fills it (D65).
  assert.deepEqual(slugs(pickAll("2026-12-19", read, ps, ids(ps, "w-e1", "w-m1", "w-m2", "w-h1", "e-m1"))), ["e-e1", "e-h1"]);
});

test("pick: round-robin across chapters in a week without reading; the start rotates weekly", () => {
  const read = ["a", "b", "c", "d"].map((s) => ch(s, "2026-12-14"));
  const ps = read.flatMap(({ slug }) => [prob(slug, `${slug}-m1`, "medium"), prob(slug, `${slug}-m2`, "medium")]);
  assert.deepEqual(slugs(pickAll("2026-12-26", read, ps, new Set())), ["b-m1", "c-m1", "d-m1", "a-m1"]); // 2973 % 4 = 1
  assert.deepEqual(slugs(pickAll("2027-01-02", read, ps, new Set())), ["c-m1", "d-m1", "a-m1", "b-m1"]); // 2974 % 4 = 2
  // Same inputs, same pick.
  assert.deepEqual(pickAll("2026-12-26", read, ps, new Set()), pickAll("2026-12-26", read, ps, new Set()));
});

test("pick: 1 easy, 2 medium, 1 hard, listed by difficulty; falls back to what is available", () => {
  const read = [ch("wk", "2026-12-19")];
  const mixed = [prob("wk", "h1", "hard"), prob("wk", "e1", "easy"), prob("wk", "e2", "easy"), prob("wk", "m1", "medium"), prob("wk", "m2", "medium"), prob("wk", "m3", "medium"), prob("wk", "h2", "hard")];
  assert.deepEqual(slugs(pickAll("2026-12-19", read, mixed, new Set())), ["e1", "m1", "m2", "h1"]);
  const easies = ["e1", "e2", "e3", "e4", "e5"].map((s) => prob("wk", s, "easy"));
  assert.deepEqual(slugs(pickAll("2026-12-19", read, easies, new Set())), ["e1", "e2", "e3", "e4"]);
  const noMedium = [prob("wk", "e1", "easy"), prob("wk", "e2", "easy"), prob("wk", "e3", "easy"), prob("wk", "h1", "hard")];
  assert.deepEqual(slugs(pickAll("2026-12-19", read, noMedium, new Set())), ["e1", "e2", "e3", "h1"]);
});

test("pick: pool smaller than 4; chapters read after the Saturday are not in it", () => {
  const read = [ch("wk", "2026-12-15"), ch("later", "2026-12-20")];
  const ps = [prob("wk", "w1", "easy"), prob("wk", "w2", "hard"), prob("later", "l1", "medium"), prob("later", "l2", "medium")];
  assert.deepEqual(slugs(pickAll("2026-12-19", read, ps, new Set())), ["w1", "w2"]);
  assert.deepEqual(pickAll("2026-12-19", read, ps, ids(ps, "w1", "w2")), []); // all solved: empty, Start answers 400
  assert.deepEqual(pickAll("2026-12-19", [], ps, new Set()), []);
});

test("pick (D68): only unsolved test-only problems, never a practice problem, solved or not", () => {
  const read = [ch("early", "2026-12-10"), ch("wk", "2026-12-15")];
  const practice = [prob("wk", "p-e1", "easy"), prob("wk", "p-m1", "medium"), prob("wk", "p-m2", "medium"), prob("wk", "p-h1", "hard")];
  const tests = [prob("wk", "t-e1", "easy"), prob("wk", "t-e2", "easy"), prob("early", "t-m1", "medium"), prob("early", "t-e3", "easy")];
  const ps = [...practice, ...tests];
  const testOnly = new Set(tests.map((p) => p.problemId));
  // All practice unsolved and a perfect mix, yet only test-only problems: mix first (week easy, earlier medium), then any difficulty, week first.
  assert.deepEqual(slugs(pickProblems("2026-12-19", read, ps, new Set(), testOnly)), ["t-e1", "t-e2", "t-e3", "t-m1"]);
  // Two test-only solved: a 2-problem test, practice never fills it.
  assert.deepEqual(slugs(pickProblems("2026-12-19", read, ps, ids(ps, "t-e2", "t-e3"), testOnly)), ["t-e1", "t-m1"]);
  // Every test-only problem solved: empty (Start answers 400), though every practice problem is unsolved.
  assert.deepEqual(pickProblems("2026-12-19", read, ps, testOnly, testOnly), []);
  // No test-only problems at all: empty.
  assert.deepEqual(pickProblems("2026-12-19", read, practice, new Set(), new Set()), []);
});

test("pick (D68): never a solved or a practice problem, for any solved subset", () => {
  const read = [ch("a", "2026-12-08"), ch("b", "2026-12-14"), ch("c", "2026-12-16")];
  const diffs = ["easy", "medium", "hard"];
  const ps = read.flatMap(({ slug }) => Array.from({ length: 4 }, (_, i) => prob(slug, `${slug}-${i}`, diffs[i % 3])));
  const testOnly = new Set(ps.filter((_, i) => i % 2).map((p) => p.problemId));
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let run = 0; run < 300; run++) {
    const done = new Set(ps.filter(() => rand() < run / 300).map((p) => p.problemId));
    const pool = ps.filter((p) => testOnly.has(p.problemId) && !done.has(p.problemId)).length;
    const pick = pickProblems("2026-12-19", read, ps, done, testOnly);
    assert.ok(pick.every((p) => !done.has(p.problemId)), `run ${run}: picked a solved problem`);
    assert.ok(pick.every((p) => testOnly.has(p.problemId)), `run ${run}: picked a practice problem`);
    assert.equal(pick.length, Math.min(4, pool), `run ${run}: size`);
    assert.equal(new Set(pick).size, pick.length);
  }
});

test("solved in window: edges inclusive, 1 s outside is not; earliest AC; a kept solve never changes", () => {
  const { startedAt, endsAt } = testWindow(new Date("2026-12-19T12:00:00.750Z"));
  assert.equal(startedAt.toISOString(), "2026-12-19T12:00:00.000Z");
  assert.equal(endsAt.toISOString(), "2026-12-19T13:30:00.000Z");
  const tp = (slug: string, solvedAt: string | null = null): DsaTestProblem => ({ ...prob("c", slug, "easy"), solvedAt });
  const ac = (titleSlug: string, iso: string) => ({ titleSlug, at: new Date(iso) });
  const out = solvedInWindow(
    [tp("at-start"), tp("at-end"), tp("before"), tp("after"), tp("twice"), tp("kept", "2026-12-19T12:10:00.000Z"), tp("none")],
    [
      ac("at-start", "2026-12-19T12:00:00Z"), ac("at-end", "2026-12-19T13:30:00Z"),
      ac("before", "2026-12-19T11:59:59Z"), ac("after", "2026-12-19T13:30:01Z"),
      ac("twice", "2026-12-19T13:00:00Z"), ac("twice", "2026-12-19T12:30:00Z"), ac("kept", "2026-12-19T12:05:00Z"),
    ],
    startedAt, endsAt,
  );
  assert.deepEqual(out.map((p) => [p.slug, p.solvedAt]), [
    ["at-start", "2026-12-19T12:00:00.000Z"], ["at-end", "2026-12-19T13:30:00.000Z"], ["before", null], ["after", null],
    ["twice", "2026-12-19T12:30:00.000Z"], ["kept", "2026-12-19T12:10:00.000Z"], ["none", null],
  ]);
});

test("XP: 100 split per solved problem, the full score takes the remainder, 0 solved gives nothing", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => testXp(4, k)), [0, 25, 50, 75, 100]);
  assert.deepEqual([0, 1, 2, 3].map((k) => testXp(3, k)), [0, 33, 66, 100]);
  assert.deepEqual([testXp(1, 1), testXp(2, 1), testXp(0, 0)], [100, 50, 0]);
});

test("finishing and the contract shape: hidden until Start, xpEarned once finished", () => {
  const p = { ...prob("wk", "two-sum", "easy"), solvedAt: null };
  const endsAt = new Date("2026-12-19T13:30:00Z");
  assert.equal(isFinishing([p], endsAt, new Date("2026-12-19T13:31:59Z")), false);
  assert.equal(isFinishing([p], endsAt, new Date("2026-12-19T13:32:00Z")), true);
  assert.equal(isFinishing([{ ...p, solvedAt: "2026-12-19T12:30:00Z" }], endsAt, new Date("2026-12-19T12:31:00Z")), true);

  const title = (slug: string) => slug.toUpperCase();
  const ready = toDsaTest(1, "2026-12-19", undefined, [p], title);
  assert.equal(ready.status, "ready");
  assert.deepEqual(ready.problems, [{ slug: null, title: null, url: null, difficulty: "easy", chapter: { slug: "wk", title: "WK" }, solvedAt: null }]);
  assert.equal(ready.xpEarned, null);

  const attempt = { saturday: "2026-12-19", startedAt: new Date("2026-12-19T12:00:00Z"), endsAt, problems: [p, { ...p, slug: "b", solvedAt: "2026-12-19T12:30:00.000Z" }], checkedAt: null, lastError: null, finishedAt: null };
  const running = toDsaTest(1, "2026-12-19", attempt, [], title);
  assert.equal(running.status, "running");
  assert.equal(running.problems[0].url, "https://leetcode.com/problems/two-sum/");
  assert.equal(running.xpEarned, null);
  const finished = toDsaTest(1, "2026-12-19", { ...attempt, finishedAt: new Date("2026-12-19T13:33:00Z") }, [], title);
  assert.deepEqual([finished.status, finished.xpEarned, finished.endsAt], ["finished", 50, "2026-12-19T13:30:00.000Z"]);
});
