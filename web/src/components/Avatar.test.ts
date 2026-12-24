import assert from "node:assert/strict";
import { test } from "node:test";
import { FORMS, levelFor } from "./Avatar";
import { crossed } from "./LevelUp";

const id = (f: { id: string } | null) => f?.id ?? null;

test("levelFor: 50·L·(L−1) XP to reach level L", () => {
  const pick = (xp: number) => {
    const { level, into, need, form, nextForm } = levelFor(xp);
    return { level, into, need, form: form.id, next: id(nextForm) };
  };
  assert.deepEqual(pick(0), { level: 1, into: 0, need: 100, form: "base", next: "ssj" });
  assert.deepEqual(pick(99), { level: 1, into: 99, need: 100, form: "base", next: "ssj" });
  assert.deepEqual(pick(100), { level: 2, into: 0, need: 200, form: "base", next: "ssj" });
  assert.deepEqual(pick(370), { level: 3, into: 70, need: 300, form: "base", next: "ssj" });
  assert.deepEqual(pick(30000), { level: 25, into: 0, need: 2500, form: "ui", next: null });
});

test("levelFor: every form starts exactly at its level", () => {
  assert.deepEqual(
    FORMS.map((f) => f.minLevel),
    [1, 4, 7, 10, 13, 16, 20, 25],
  );
  for (const [i, f] of FORMS.entries()) {
    const xp = 50 * f.minLevel * (f.minLevel - 1);
    assert.equal(levelFor(xp).level, f.minLevel);
    assert.equal(levelFor(xp).form.id, f.id);
    if (xp > 0) assert.equal(levelFor(xp - 1).form.id, FORMS[i - 1].id);
  }
});

test("crossed: level-ups and transformations", () => {
  assert.deepEqual(crossed(null, 5), { levelUp: false, newForm: null }); // nothing stored: record silently
  assert.deepEqual(crossed(3, 3), { levelUp: false, newForm: null });
  assert.deepEqual(crossed(4, 3), { levelUp: false, newForm: null });
  assert.deepEqual(crossed(2, 3), { levelUp: true, newForm: null });
  assert.equal(id(crossed(3, 4).newForm), "ssj");
  assert.equal(id(crossed(3, 8).newForm), "ssj2"); // SSJ skipped, newest wins
  assert.equal(id(crossed(1, 30).newForm), "ui");
});
