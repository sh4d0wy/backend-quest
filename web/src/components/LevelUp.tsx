"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { authClient } from "./auth-client";
import { type Form, formAt, levelFor, Sprite } from "./Avatar";

/** What moving from `prev` to `level` unlocked; with several forms skipped the newest wins. `prev` null = nothing stored yet. */
export function crossed(prev: number | null, level: number) {
  if (prev === null || level <= prev) return { levelUp: false, newForm: null };
  const f = formAt(level);
  return { levelUp: true, newForm: f === formAt(prev) ? null : f };
}

/** Transformation popup, mounted once in the site layout: XP can be earned on any page (D58). */
export function LevelUp() {
  const { data } = useSWR<Stats>("/api/stats", fetcher);
  const [shown, setShown] = useState<{ from: Form; to: Form; level: number }>();
  const [acting, setActing] = useState(true);
  const [checked, setChecked] = useState<string>();
  const level = data && levelFor(data.xp).level;
  // Per account: progress is per user (D35) and a shared browser must not leak one user's level into another's (D37).
  const userId = authClient.useSession().data?.user.id;
  const key = userId && `avatar-level:${userId}`;

  // Compare with the stored level during render (reads only; stats are client-only, so never during SSR), store it after commit.
  if (key && level !== undefined && `${key}=${level}` !== checked) {
    setChecked(`${key}=${level}`);
    const stored = Number(localStorage.getItem(key) ?? NaN);
    const prev = Number.isFinite(stored) ? stored : null;
    const { newForm } = crossed(prev, level);
    if (newForm) {
      setActing(true);
      setShown({ from: formAt(prev!), to: newForm, level });
    }
  }
  useEffect(() => {
    if (key && level !== undefined) localStorage.setItem(key, String(level));
  }, [key, level]);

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
          <div className="tf-old [grid-area:1/1]">
            <Sprite form={shown.from} />
          </div>
          <div className="tf-new [grid-area:1/1]">
            <Sprite form={shown.to} acting={acting} onActEnd={() => setActing(false)} actDelay="1.15s" />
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
