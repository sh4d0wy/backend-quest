import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGlossary } from "./glossary";

const slugs = ["idempotency", "saga-pattern"];

test("missing file is treated as {}: every topic is missing", () => {
  const g = parseGlossary(null, slugs);
  assert.equal(g.definitions.size, 0);
  assert.deepEqual(g.missing, slugs);
});

test("valid entries are returned, topics without one are listed as missing", () => {
  const g = parseGlossary(JSON.stringify({ "saga-pattern": "A sequence of local transactions." }), slugs);
  assert.equal(g.definitions.get("saga-pattern"), "A sequence of local transactions.");
  assert.deepEqual(g.missing, ["idempotency"]);
});

test("rejects an unknown slug", () => {
  assert.throws(() => parseGlossary(JSON.stringify({ nope: "x" }), slugs), /not a curriculum slug/);
});

test("rejects empty, non-string and over-long values; 200 chars is fine", () => {
  for (const bad of ["", "   ", 42, null, "x".repeat(201)]) {
    assert.throws(() => parseGlossary(JSON.stringify({ idempotency: bad }), slugs), /non-empty string/);
  }
  assert.equal(parseGlossary(JSON.stringify({ idempotency: "x".repeat(200) }), slugs).definitions.size, 1);
});

test("rejects a non-object file", () => {
  assert.throws(() => parseGlossary("[]", slugs), /must be an object/);
});
