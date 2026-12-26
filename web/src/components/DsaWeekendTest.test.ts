import assert from "node:assert/strict";
import { test } from "node:test";
import type { DsaTest, DsaTestResult } from "./api";
import {
  announcement,
  applyResult,
  checkedAgo,
  clock,
  type DsaView,
  finishedSince,
  floorWait,
  mmss,
  phaseOf,
  remainingMs,
  resultLabel,
  shouldPoll,
  skewOf,
  solvedAfter,
  startBlock,
  xpSplitLabel,
} from "./DsaWeekendTest";

const T0 = Date.parse("2026-12-26T14:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

const prob = (difficulty: "easy" | "medium" | "hard", solvedAt: string | null = null, slug: string | null = `p-${difficulty}`) => ({
  slug,
  title: slug && `Title ${slug}`,
  url: slug && `https://leetcode.com/problems/${slug}/`,
  difficulty,
  chapter: { slug: "arrays-hashing", title: "Arrays & Hashing" },
  solvedAt,
});

function makeTest(over: Partial<DsaTest> = {}): DsaTest {
  return {
    n: 2,
    saturday: "2026-12-26",
    status: "running",
    durationMin: 90,
    xp: 100,
    startedAt: iso(T0),
    endsAt: iso(T0 + 90 * MIN),
    finishedAt: null,
    checkedAt: null,
    lastError: null,
    xpEarned: null,
    problems: [prob("easy"), prob("medium"), prob("medium", null, "p-medium-2"), prob("hard")],
    ...over,
  };
}
const view = (tests: DsaTest[], over: Partial<DsaView> = {}): DsaView => ({
  linked: true,
  next: { saturday: "2027-01-02", topics: 0 },
  running: tests.find((t) => t.status === "running")?.saturday ?? null,
  tests,
  now: iso(T0),
  skew: 0,
  ...over,
});
const result = (t: DsaTest, xpAwarded = 0): DsaTestResult => ({ ...t, xpAwarded, now: iso(T0 + 10 * MIN) });

test("clock: h:mm:ss over an hour, m:ss below, rounded up, never negative", () => {
  assert.equal(clock(90 * MIN), "1:30:00");
  assert.equal(clock(90 * MIN - 1), "1:30:00"); // 89:59.999 still reads 1:30:00 until the second has passed
  assert.equal(clock(60 * MIN), "1:00:00");
  assert.equal(clock(60 * MIN - 1000), "59:59");
  assert.equal(clock(4 * MIN + 5000), "4:05");
  assert.equal(clock(1), "0:01");
  assert.equal(clock(0), "0:00");
  assert.equal(clock(-5000), "0:00");
});

test("mmss: time since start, minutes not wrapped into hours", () => {
  assert.equal(mmss(0), "00:00");
  assert.equal(mmss(7 * MIN + 5999), "07:05");
  assert.equal(mmss(90 * MIN), "90:00");
  assert.equal(mmss(-1), "00:00");
  assert.equal(solvedAfter(prob("easy", iso(T0 + 23 * MIN + 41_000)), iso(T0)), "23:41");
  assert.equal(solvedAfter(prob("easy"), iso(T0)), null);
});

test("skew: the countdown follows the server clock, not the client's", () => {
  const clientNow = T0 + 30 * MIN - 2 * MIN; // client clock 2 minutes behind the server
  const skew = skewOf(iso(T0 + 30 * MIN), clientNow);
  assert.equal(skew, 2 * MIN);
  const endsAt = iso(T0 + 90 * MIN);
  assert.equal(clock(remainingMs(endsAt, clientNow + skew)), "1:00:00");
  assert.equal(clock(remainingMs(endsAt, clientNow)), "1:02:00"); // uncorrected, it would be 2 minutes off
  assert.equal(remainingMs(endsAt, T0 + 100 * MIN), 0);
});

test("checkedAgo", () => {
  assert.equal(checkedAgo(null, T0), "Not checked yet");
  assert.equal(checkedAgo(iso(T0), T0 + 12_400), "Checked 12 s ago");
  assert.equal(checkedAgo(iso(T0), T0 - 3000), "Checked 0 s ago"); // small skew error: never negative
  assert.equal(checkedAgo(iso(T0), T0 + 3 * MIN), "Checked 3 min ago");
});

test("phaseOf: running turns into collecting at 0, until the server says finished", () => {
  const t = makeTest();
  assert.equal(phaseOf(t, T0 + 89 * MIN), "running");
  assert.equal(phaseOf(t, T0 + 90 * MIN), "collecting");
  assert.equal(phaseOf(t, T0 + 200 * MIN), "collecting");
  assert.equal(phaseOf(makeTest({ status: "finished" }), T0), "finished");
  assert.equal(phaseOf(makeTest({ status: "ready", startedAt: null, endsAt: null }), T0), "ready");
});

test("labels: result and live-region text come from status and xpEarned", () => {
  const solved = makeTest({
    status: "finished",
    xpEarned: 75,
    problems: [prob("easy", iso(T0 + MIN)), prob("medium", iso(T0 + 2 * MIN)), prob("medium", null, "m2"), prob("hard", iso(T0 + 3 * MIN))],
  });
  assert.equal(resultLabel(solved), "3/4 solved · +75 XP");
  assert.equal(announcement(solved), "Test 2 finished: 3 of 4 solved, +75 XP");
  assert.equal(resultLabel(makeTest({ status: "finished", xpEarned: 0 })), "0/4 solved · +0 XP");
  assert.equal(announcement(makeTest()), "Test 2: 0 of 4 solved");
  assert.equal(announcement(makeTest({ status: "ready" })), "");
});

test("labels: shorter tests (1-3 problems, D68) count what they have", () => {
  const one = makeTest({ status: "finished", xpEarned: 100, problems: [prob("medium", iso(T0 + MIN))] });
  assert.equal(resultLabel(one), "1/1 solved · +100 XP");
  assert.equal(announcement(one), "Test 2 finished: 1 of 1 solved, +100 XP");
  const three = makeTest({ problems: [prob("easy", iso(T0 + MIN)), prob("medium"), prob("hard")] });
  assert.equal(announcement(three), "Test 2: 1 of 3 solved");
  assert.equal(resultLabel({ ...three, status: "finished", xpEarned: 33 }), "1/3 solved · +33 XP");
});

test("xpSplitLabel: floor share per solve, the remainder only for all", () => {
  assert.equal(xpSplitLabel(4, 100), "+25 XP per problem solved");
  assert.equal(xpSplitLabel(3, 100), "+33 XP per problem solved, +100 XP for all 3");
  assert.equal(xpSplitLabel(2, 100), "+50 XP per problem solved");
  assert.equal(xpSplitLabel(1, 100), "+100 XP if you solve it");
  assert.equal(xpSplitLabel(0, 100), "");
});

test("startBlock and shouldPoll", () => {
  const ready = makeTest({ status: "ready", saturday: "2026-12-19", startedAt: null, endsAt: null });
  const running = makeTest();
  assert.equal(startBlock(view([ready]), ready), null);
  assert.equal(startBlock(view([running, ready]), ready), "running");
  assert.equal(startBlock(view([ready], { linked: false }), ready), "unlinked");
  assert.equal(startBlock(view([running, ready], { linked: false }), ready), "running");
  // every test problem of the chapters read by then is solved: no Start, even while another test runs or when unlinked
  const empty = { ...ready, problems: [] };
  assert.equal(startBlock(view([empty]), empty), "empty");
  assert.equal(startBlock(view([running, empty]), empty), "empty");
  assert.equal(startBlock(view([empty], { linked: false }), empty), "empty");
  assert.equal(shouldPoll(view([running]), running), true);
  assert.equal(shouldPoll(view([running], { linked: false }), running), false);
  assert.equal(shouldPoll(view([ready]), ready), false);
  assert.equal(shouldPoll(view([]), makeTest({ status: "finished" })), false);
});

test("applyResult: start, check, finish; a finished test never goes back to running", () => {
  const ready = makeTest({ status: "ready", startedAt: null, endsAt: null, problems: [prob("easy", null, null)] });
  const older = makeTest({ status: "finished", saturday: "2026-12-19", n: 1, xpEarned: 25 });
  const v0 = view([ready, older], { running: null });

  const started = applyResult(v0, result(makeTest()), 5);
  assert.equal(started.running, "2026-12-26");
  assert.equal(started.skew, 5);
  assert.equal(started.tests[0].status, "running");
  assert.equal(started.tests[1], older);
  assert.ok(!("xpAwarded" in started.tests[0]) && !("now" in started.tests[0]));

  const done = makeTest({ status: "finished", xpEarned: 25, problems: [prob("easy", iso(T0 + MIN))] });
  const finished = applyResult(started, result(done, 35), 0);
  assert.equal(finished.running, null);
  assert.equal(finished.tests[0].xpEarned, 25);

  // A check that raced the finishing GET answers with the old running row: ignored.
  assert.equal(applyResult(finished, result(makeTest()), 0), finished);
  // Another test's result does not clear this one's running flag.
  assert.equal(applyResult(started, result(older), 0).running, "2026-12-26");
});

test("floorWait: Submitted waits out the server's 5 s floor", () => {
  assert.equal(floorWait(null, T0), 0);
  assert.equal(floorWait(iso(T0), T0 + 2000), 3250);
  assert.equal(floorWait(iso(T0), T0 + 6000), 0);
});

test("finishedSince: did this GET finish a test?", () => {
  const v = view([makeTest({ status: "finished", finishedAt: iso(T0 + 92 * MIN) })]);
  assert.equal(finishedSince(v, T0 + 91 * MIN), true);
  assert.equal(finishedSince(v, T0 + 93 * MIN), false);
  assert.equal(finishedSince(view([makeTest()]), 0), false);
});
