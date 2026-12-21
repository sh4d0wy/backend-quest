import assert from "node:assert/strict";
import { test } from "node:test";
import { buildWeekend, openSaturdays, parseWeekendFile, saturdayOf, type WeekendTopic } from "./weekend";

// 2026-12-19 and 2026-12-26 are Saturdays.
const topic = (slug: string, readDay: string, time = "12:00"): WeekendTopic =>
  ({ slug, title: slug.toUpperCase(), must: false, readDay, readAt: new Date(`${readDay}T${time}:00Z`) });
const filesFor = (...slugs: string[]) => new Map(slugs.map((s) => [s, { question: `${s}?`, markdown: `${s} task` }]));
const slugs = (xs: { slug: string }[]) => xs.map((x) => x.slug);
const build = (today: string, read: WeekendTopic[], done: string[] = []) => buildWeekend(today, read, filesFor(...slugs(read)), new Set(done));

test("Saturday belongs to its own test, Sunday to the next one", () => {
  assert.equal(saturdayOf("2026-12-19"), "2026-12-19");
  assert.equal(saturdayOf("2026-12-20"), "2026-12-26");
  assert.equal(saturdayOf("2026-12-25"), "2026-12-26");
  const w = build("2026-12-26", [topic("sat", "2026-12-19"), topic("sun", "2026-12-20")]);
  assert.deepEqual(w.tests.map((t) => [t.n, t.saturday, slugs(t.tasks)]), [[2, "2026-12-26", ["sun"]], [1, "2026-12-19", ["sat"]]]);
});

test("nothing read yet: no tests, next Saturday with 0 topics", () => {
  assert.deepEqual(build("2026-12-21", []), { next: { saturday: "2026-12-26", topics: 0 }, tests: [] });
  assert.deepEqual(openSaturdays([], "2026-12-26"), []);
});

test("first week: opens on its Saturday; on a Saturday, next is the following one", () => {
  const read = [topic("a", "2026-12-20"), topic("b", "2026-12-25")];
  assert.deepEqual(build("2026-12-25", read), { next: { saturday: "2026-12-26", topics: 2 }, tests: [] });
  const w = build("2026-12-26", read, ["2026-12-26"]);
  assert.deepEqual(w.next, { saturday: "2027-01-02", topics: 0 });
  assert.deepEqual(w.tests, [{
    n: 1, saturday: "2026-12-26", done: true, xp: 100,
    tasks: [{ slug: "a", title: "A", must: false, markdown: "a task" }, { slug: "b", title: "B", must: false, markdown: "b task" }],
    questions: [{ slug: "a", title: "A", question: "a?" }, { slug: "b", title: "B", question: "b?" }],
  }]);
});

test("a week without reading still has a test, questions only; year change", () => {
  const w = build("2027-01-09", [topic("a", "2026-12-26"), topic("b", "2027-01-03")]);
  assert.deepEqual(w.tests.map((t) => [t.n, t.saturday, slugs(t.tasks), slugs(t.questions)]), [
    [3, "2027-01-09", ["b"], ["a", "b"]],
    [2, "2027-01-02", [], ["a"]],
    [1, "2026-12-26", ["a"], ["a"]],
  ]);
});

test("questions rotate by read time (ties in course order) and wrap around", () => {
  // Course order a..g; g was read first, the others at the same moment.
  const read = [..."abcdef"].map((s) => topic(s, "2026-12-19")).concat(topic("g", "2026-12-19", "08:00"));
  const w = build("2027-01-02", read);
  assert.deepEqual(w.tests.map((t) => slugs(t.questions).join("")), ["cdefg", "efgab", "gabcd"]); // tests 3, 2, 1
  assert.equal(slugs(w.tests[2].tasks).join(""), "abcdefg"); // tasks stay in course order
});

test("an earlier test does not change when later chapters are read", () => {
  const early = [topic("c", "2026-12-15"), topic("d", "2026-12-22")];
  const later = [topic("a", "2026-12-28"), ...early, topic("e", "2027-01-05")]; // "a" comes first in course order
  assert.deepEqual(build("2027-01-09", later).tests.slice(2), build("2026-12-26", early).tests);
});

test("a topic without a weekend file is left out of tasks and questions but counts as read", () => {
  const w = buildWeekend("2026-12-26", [topic("a", "2026-12-15"), topic("b", "2026-12-21"), topic("c", "2026-12-27")], filesFor("b"), new Set());
  assert.deepEqual(w.tests.map((t) => [slugs(t.tasks), slugs(t.questions)]), [[["b"], ["b"]], [[], []]]);
  assert.equal(w.next.topics, 1);
});

test("parseWeekendFile: question and body are required, question at most 400 characters", () => {
  const file = (question: string, body = "Build it.\n") => `---\nquestion: ${question}\n---\n${body}`;
  assert.deepEqual(parseWeekendFile("a", file("Why?")), { question: "Why?", markdown: "Build it.\n" });
  parseWeekendFile("a", file("x".repeat(400)));
  for (const bad of ["", "42", "'  '", "x".repeat(401)]) assert.throws(() => parseWeekendFile("a", file(bad)), /weekend\/a\.md: question must be/);
  assert.throws(() => parseWeekendFile("a", file("Why?", " \n")), /body is empty/);
  assert.throws(() => parseWeekendFile("a", "No frontmatter"), /weekend\/a\.md: missing YAML frontmatter/);
  assert.throws(() => parseWeekendFile("a", file("a: b: c")), /weekend\/a\.md: /);
});
