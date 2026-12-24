import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crossed, FORMS, levelFor } from "./Avatar";

const THRESHOLDS = [0, 150, 400, 800, 1400, 2200, 3300, 4800, 7000];

test("levelFor: 9 forms, one per level, at the D59 thresholds", () => {
  assert.deepEqual(
    FORMS.map((f) => f.xp),
    THRESHOLDS,
  );
  for (const [i, xp] of THRESHOLDS.entries()) {
    const at = levelFor(xp);
    assert.equal(at.level, i + 1);
    assert.equal(at.form.id, FORMS[i].id);
    assert.equal(at.into, 0);
    assert.equal(at.stars, 0);
    if (i > 0) {
      const below = levelFor(xp - 1);
      assert.equal(below.level, i);
      assert.equal(below.stars, 4);
      assert.equal(below.need - below.into, 1);
    }
  }
});

test("levelFor: 370 XP is Lv 2 Super Saiyan, 4 stars, 30 XP to SSJ2", () => {
  const { level, form, nextForm, into, need, stars } = levelFor(370);
  assert.deepEqual({ level, form: form.id, next: nextForm?.id, into, need, stars }, { level: 2, form: "ssj", next: "ssj2", into: 220, need: 250, stars: 4 });
  assert.equal(need - into, 30);
});

test("levelFor: star k fills at threshold + k/5 of the gap", () => {
  // SSJ: 150 -> 400, a star every 50 XP
  assert.deepEqual(
    [199, 200, 249, 250, 349, 350].map((xp) => levelFor(xp).stars),
    [0, 1, 1, 2, 3, 4],
  );
  // UI Sign: 4800 -> 7000, a star every 440 XP
  assert.equal(levelFor(5239).stars, 0);
  assert.equal(levelFor(5240).stars, 1);
  assert.equal(levelFor(0).stars, 0);
});

test("levelFor: Lv 9 is MAX with no next form and no stars", () => {
  for (const xp of [7000, 12345]) {
    const at = levelFor(xp);
    assert.deepEqual({ level: at.level, next: at.nextForm, stars: at.stars, need: at.need }, { level: 9, next: null, stars: 0, need: 0 });
    assert.equal(at.into, xp - 7000);
  }
});

test("crossed: transformations and power stars", () => {
  const none = { levelUp: false, newForm: null, newStar: null };
  assert.deepEqual(crossed(null, 370), none); // nothing stored: record silently
  assert.deepEqual(crossed(370, 370), none);
  assert.deepEqual(crossed(400, 370), none);
  assert.deepEqual(crossed(1500, 0), none); // plan reset (D61): XP drops to 0 silently, useCrossing then stores 0
  assert.deepEqual(crossed(360, 370), none); // same star
  assert.deepEqual(crossed(340, 370), { levelUp: false, newForm: null, newStar: 4 });
  assert.deepEqual(crossed(170, 370), { levelUp: false, newForm: null, newStar: 4 }); // several stars: the newest
  assert.equal(crossed(370, 400).newForm?.id, "ssj2");
  assert.equal(crossed(370, 400).newStar, null);
  assert.equal(crossed(100, 900).newForm?.id, "ssj3"); // forms skipped: the newest wins
  assert.equal(crossed(6999, 9000).newForm?.id, "ui");
  assert.deepEqual(crossed(7000, 9000), none); // MAX has no stars
});

test("FORMS frame data matches the cut strips in public/avatar", () => {
  const size = (src: string) => {
    const png = readFileSync(`public${src}`); // run from web/ (pnpm -F web test)
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };
  for (const { id, sprite } of FORMS) {
    for (const strip of [sprite.idle, sprite.action]) assert.deepEqual(size(strip.src), [sprite.w * strip.frames, sprite.h], `${id} ${strip.src}`);
    assert.ok((sprite.action.loop ?? 0) < sprite.action.frames, `${id} loop`);
  }
});

test("every form fits its real room at each scale (.sprite-stage: 3x below sm, 4x from sm)", () => {
  // Card or popup content width in CSS px, borders included, at the narrowest width of each scale.
  const room = {
    3: 320 - 2 * 16 - 2 * 24 - 2, // 320 px phone: main px-4, panel p-6 (popup: dialog p-4, px-6), 1 px borders = 238
    4: Math.min(640 - 2 * 16 - 2 * 32 - 2, 448 - 2 * 24 - 2, 320 - 12 - 1), // sm card, popup max-w-md, lg column 320 px minus pr-3 and border-r
  };
  const widest = Math.max(...FORMS.map((f) => f.sprite.w));
  for (const [scale, px] of Object.entries(room)) assert.ok(widest * Number(scale) <= px, `${widest} px x${scale} in ${px} px`);
});
