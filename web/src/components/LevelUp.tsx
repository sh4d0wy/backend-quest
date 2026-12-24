"use client";

import { useState } from "react";
import { FORMS, type Form, levelFor, Sprite, useCrossing } from "./Avatar";

// Lightning around the sprite (viewBox 100×120, figure in the middle third): [points, flicker period s, delay s after the flash].
const BOLTS: [string, number, number][] = [
  ["18,2 24,18 15,26 26,44 19,52 28,70", 1.7, 0],
  ["84,0 76,16 86,24 74,42 82,50 72,66", 1.9, 0.05],
  ["4,46 14,56 7,64 20,74 12,82 23,98", 1.5, 0.45],
  ["98,38 88,52 95,58 83,70 91,78 79,94", 1.6, 0.8],
  ["38,0 33,10 41,14 34,28", 1.3, 0.25],
  ["62,0 67,9 59,14 66,26", 1.4, 0.6],
  ["24,18 33,22 29,32", 1.7, 0],
  ["74,42 64,46 68,56", 1.6, 0.8],
];

/** Transformation popup, mounted once in the site layout: XP can be earned on any page, and every level is a new form (D59). */
export function LevelUp() {
  const [shown, setShown] = useState<{ from: Form; to: Form; level: number }>();
  const [acting, setActing] = useState(true);
  useCrossing("avatar-xp", (c, prevXp) => {
    if (!c.newForm) return;
    setActing(true);
    setShown({ from: levelFor(prevXp).form, to: c.newForm, level: FORMS.indexOf(c.newForm) + 1 });
  });

  if (!shown) return null;
  return (
    <dialog
      ref={(d) => {
        if (d && !d.open) d.showModal();
      }}
      onClose={() => setShown(undefined)}
      aria-labelledby="tf-title"
      aria-describedby="tf-desc"
      className="tf-dialog m-0 h-full max-h-none w-full max-w-none place-items-center overflow-hidden bg-transparent p-4 text-ink-100 open:grid"
      style={{ "--aura": shown.to.aura } as React.CSSProperties}
    >
      <span aria-hidden className="tf-flash" />
      <div className="panel panel-ticks relative flex w-full max-w-md flex-col items-center gap-5 overflow-hidden rounded-xl px-6 py-8 text-center">
        <span aria-hidden className="tf-rays" />
        <div className="relative grid place-items-end justify-items-center">
          <span aria-hidden className="tf-burst" />
          <svg aria-hidden className="tf-bolts" viewBox="0 0 100 120" preserveAspectRatio="none">
            {BOLTS.map(([points, t, d], i) => (
              <polyline
                key={i}
                points={points}
                vectorEffect="non-scaling-stroke"
                className="tf-bolt"
                style={{ "--t": `${t}s`, "--d": `${d}s` } as React.CSSProperties}
              />
            ))}
          </svg>
          <div className="tf-old [grid-area:1/1]">
            <Sprite form={shown.from} />
          </div>
          <div className="tf-new [grid-area:1/1]">
            <Sprite form={shown.to} acting={acting} onActEnd={() => setActing(false)} actDelay="1.15s" whole />
          </div>
        </div>
        <div aria-live="assertive" className="tf-text relative space-y-1">
          <p id="tf-title" className="font-display text-sm font-bold tracking-[0.3em] text-gold uppercase">
            Level up · Lv {shown.level}
          </p>
          <p id="tf-desc" className="font-display text-2xl font-bold tracking-tight">
            Goku transformed: <span style={{ color: shown.to.aura }}>{shown.to.name}</span>
          </p>
        </div>
        <form method="dialog" className="relative">
          <button
            autoFocus
            className="rounded-md bg-signal px-5 py-2.5 font-display font-bold text-void shadow-[0_0_24px_color-mix(in_srgb,var(--signal)_35%,transparent)] transition hover:brightness-110"
          >
            Continue
          </button>
        </form>
      </div>
    </dialog>
  );
}
