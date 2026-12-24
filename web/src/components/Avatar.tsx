"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { authClient } from "./auth-client";
import { CountUp, LoadError, Loading } from "./ui";

type Strip = { src: string; frames: number; ms: number; loop?: number }; // loop: first action frame the card plays (D59)
export type Form = {
  id: string;
  name: string;
  xp: number; // XP to reach this form; level = position in FORMS + 1
  aura: string;
  sprite: { w: number; h: number; idle: Strip; action: Strip }; // w, h: native frame px; drawn at 3× or 4× (.sprite-stage in quest.css)
};

// Frame sizes and counts come from the sprite cut (D59); every action frame plays for 120 ms. The action strip is the popup's whole
// transformation; the card's 10 s action plays it from `loop`, where only frames already in this form remain.
const form = (
  id: string,
  name: string,
  xp: number,
  aura: string,
  [w, h]: [number, number],
  idle: [number, number],
  [frames, loop]: [number, number],
): Form => ({
  id,
  name,
  xp,
  aura,
  sprite: {
    w,
    h,
    idle: { src: `/avatar/${id}-idle.png`, frames: idle[0], ms: idle[1] },
    action: { src: `/avatar/${id}-action.png`, frames, ms: frames * 120, loop },
  },
});

/** Goku's nine forms, one per level (D59). */
export const FORMS: Form[] = [
  form("base", "Base Goku", 0, "#bfe3ff", [70, 81], [4, 720], [7, 0]),
  form("ssj", "Super Saiyan", 150, "#ffc53d", [70, 83], [4, 1000], [13, 6]),
  form("ssj2", "Super Saiyan 2", 400, "#ffd84a", [74, 82], [4, 1000], [11, 2]),
  form("ssj3", "Super Saiyan 3", 800, "#ffb020", [74, 85], [4, 1000], [13, 7]),
  form("god", "Super Saiyan God", 1400, "#ff3b5c", [62, 87], [4, 1000], [10, 3]),
  form("blue", "Super Saiyan Blue", 2200, "#3dd8ff", [60, 87], [2, 200], [9, 4]),
  form("kaioken", "Blue Kaioken ×100", 3300, "#ff2d55", [76, 82], [4, 720], [10, 3]),
  form("ui-sign", "Ultra Instinct Sign", 4800, "#c7c9ff", [60, 68], [4, 720], [9, 2]),
  form("ui", "Mastered Ultra Instinct", 7000, "#e8eeff", [66, 66], [4, 720], [8, 0]),
];

export const STARS = 5;

/** Level, form and power stars for a total XP. Star k of the current form fills at `form.xp + k/5 · gap`; Lv 9 is MAX with no stars. */
export function levelFor(xp: number) {
  const i = FORMS.findLastIndex((f) => f.xp <= xp);
  const form = FORMS[Math.max(0, i)];
  const nextForm = FORMS[i + 1] ?? null;
  const into = xp - form.xp;
  const need = nextForm ? nextForm.xp - form.xp : 0;
  return { level: Math.max(0, i) + 1, form, nextForm, into, need, stars: need ? Math.floor((into * STARS) / need) : 0 };
}

/** What moving from `prevXp` to `xp` crossed: a level (always a new form) or, within a level, a new power star. `prevXp` null = nothing stored yet. */
export function crossed(prevXp: number | null, xp: number) {
  const none = { levelUp: false, newForm: null, newStar: null };
  if (prevXp === null || xp <= prevXp) return none;
  const a = levelFor(prevXp),
    b = levelFor(xp);
  if (b.level > a.level) return { levelUp: true, newForm: b.form, newStar: null };
  if (b.stars > a.stars) return { levelUp: false, newForm: null, newStar: b.stars };
  return none;
}

/**
 * Compares stats.xp with the XP last seen under `localStorage["<name>:<user id>"]` and calls `onCross` once per crossing.
 * Per account (D35, D37); reads during render (stats load client-side only, never in SSR), stores after commit. Each caller uses its own name.
 */
export function useCrossing(name: string, onCross: (c: ReturnType<typeof crossed>, prevXp: number) => void) {
  const { data } = useSWR<Stats>("/api/stats", fetcher);
  const userId = authClient.useSession().data?.user.id;
  const key = userId && `${name}:${userId}`;
  const xp = data?.xp;
  const [checked, setChecked] = useState<string>();
  if (key && xp !== undefined && `${key}=${xp}` !== checked) {
    setChecked(`${key}=${xp}`);
    const stored = Number(localStorage.getItem(key) ?? NaN);
    const c = crossed(Number.isFinite(stored) ? stored : null, xp);
    if (c.levelUp || c.newStar) onCross(c, stored);
  }
  useEffect(() => {
    if (key && xp !== undefined) localStorage.setItem(key, String(xp));
  }, [key, xp]);
}

/** True once `src` has loaded, false if it failed, undefined while loading. */
function useLoaded(src: string) {
  const [state, setState] = useState<{ src: string; ok: boolean }>();
  useEffect(() => {
    const img = new Image();
    img.onload = () => setState({ src, ok: true });
    img.onerror = () => setState({ src, ok: false });
    img.src = src;
  }, [src]);
  return state?.src === src ? state.ok : undefined;
}

function Silhouette({ aura }: { aura: string }) {
  return (
    <svg viewBox="0 0 56 72" aria-hidden className="relative block h-full w-full" style={{ filter: `drop-shadow(0 0 6px ${aura})` }}>
      <path
        fill="var(--ink-700)"
        stroke={aura}
        strokeOpacity="0.5"
        strokeWidth="0.8"
        d="M14 16 20 12 17 5 25 9 28 1 31 9 39 5 36 12 42 16 36 18 37 24C37 29 33 32 28 32 23 32 19 29 19 24L20 18ZM17 34H39L45 40 48 52 43 53 40 44 39 52 41 70H32L28 55 24 70H15L17 52 16 44 13 53 8 52 11 40Z"
      />
    </svg>
  );
}

/**
 * Aura and the pixel sprite. Idle loops; `acting` plays the action strip once from its `loop` frame (the whole strip with `whole`, for the
 * transformation popup), then `onActEnd`. `power` (stars) brightens the aura.
 */
export function Sprite({
  form,
  acting = false,
  onActEnd,
  actDelay,
  power = 0,
  whole = false,
}: {
  form: Form;
  acting?: boolean;
  onActEnd?: () => void;
  actDelay?: string;
  power?: number;
  whole?: boolean;
}) {
  const { w, h } = form.sprite;
  const px = (n: number) => `calc(${n} * var(--px))`; // whole-number scale from .sprite-stage, so pixels stay crisp
  const idleOk = useLoaded(form.sprite.idle.src);
  const actOk = useLoaded(form.sprite.action.src);
  const playing = acting && actOk === true;
  const strip = playing ? form.sprite.action : form.sprite.idle;
  const from = playing && !whole ? (strip.loop ?? 0) : 0; // the action keyframe has no `from`, so it starts at this background-position
  return (
    <div
      className="sprite-stage relative grid place-items-end justify-items-center"
      style={{ "--aura": form.aura, "--power": power, width: px(w), height: px(h) } as React.CSSProperties}
      onAnimationEnd={(e) => e.animationName === "sprite-act" && onActEnd?.()}
    >
      <span aria-hidden className={`aura ${playing ? "aura-flare" : ""}`} />
      {idleOk ? (
        <div
          role="img"
          aria-label={form.name}
          className={`sprite ${playing ? "acting" : ""}`}
          style={
            {
              width: px(w),
              height: px(h),
              backgroundImage: `url(${strip.src})`,
              backgroundSize: `${px(w * strip.frames)} ${px(h)}`,
              "--strip-w": px(w * strip.frames),
              backgroundPosition: `${px(-from * w)} 0`,
              "--frames": strip.frames - from,
              "--dur": `${(strip.ms * (strip.frames - from)) / strip.frames}ms`,
              "--act-delay": actDelay ?? "0s",
            } as React.CSSProperties
          }
        />
      ) : (
        <span role="img" aria-label={form.name} className="h-full w-full">
          <Silhouette aura={form.aura} />
        </span>
      )}
    </div>
  );
}

function Star({ on, pop, color }: { on: boolean; pop: boolean; color: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden
      className={`h-4 w-4 ${pop ? "stamp" : ""}`}
      style={on ? { color, filter: `drop-shadow(0 0 4px ${color})` } : undefined}
    >
      <path fill={on ? "currentColor" : "var(--ink-700)"} d="M10 1.5 12.6 7l6 .7-4.5 4.1 1.2 5.9L10 14.8l-5.3 2.9 1.2-5.9L1.4 7.7l6-.7Z" />
    </svg>
  );
}

/** Dashboard character card: Goku in the current form, level, power stars, XP to the next form (D59). */
export function Avatar() {
  const { data, error } = useSWR<Stats>("/api/stats", fetcher);
  const [acting, setActing] = useState(false);
  const [starPop, setStarPop] = useState<number>();

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setActing(true), 10_000);
    return () => clearInterval(id);
  }, []);

  // A new star (no new form; that is LevelUp's popup): pop it and power up once. Own storage name, since this card mounts later than the layout.
  useCrossing("avatar-card-xp", (c) => {
    if (!c.newStar) return;
    setStarPop(c.newStar);
    setActing(true);
  });

  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading avatar" />;
  const { level, into, need, form, nextForm, stars } = levelFor(data.xp);

  return (
    <div
      aria-label={`Goku, ${form.name}, level ${level}`}
      role="group"
      className="flex min-w-0 flex-col items-center gap-4 border-ink-800 pb-6 max-lg:border-b lg:border-r lg:pr-3 lg:pb-0"
    >
      <div className="relative flex w-full justify-center pt-6">
        <span className="absolute top-0 left-0 z-10 flex items-baseline gap-1 rounded-md border border-gold/40 bg-gold/10 px-2.5 py-1 font-display font-bold text-gold shadow-[0_0_16px_color-mix(in_srgb,var(--gold)_20%,transparent)]">
          <span className="text-[0.65rem] tracking-widest">LV</span>
          <span className="text-xl leading-none tabular-nums">{nextForm ? level : "MAX"}</span>
        </span>
        <div className="relative">
          <Sprite form={form} acting={acting} onActEnd={() => setActing(false)} power={nextForm ? stars : STARS} />
          <span aria-hidden className="absolute -bottom-1 left-1/2 h-3 w-3/5 -translate-x-1/2 rounded-[50%] bg-black/60 blur-[3px]" />
        </div>
      </div>

      <div className="w-full space-y-2">
        <p className="text-center font-display text-lg font-bold tracking-[0.15em] uppercase" style={{ color: form.aura }}>
          {form.name}
        </p>
        {nextForm ? (
          <>
            <div className="flex justify-center gap-1" role="img" aria-label={`${stars} of ${STARS} power stars`}>
              {Array.from({ length: STARS }, (_, k) => (
                <Star key={k} on={k < stars} pop={k + 1 === starPop} color={form.aura} />
              ))}
            </div>
            <span role="status" className="sr-only">
              {starPop ? `Power star ${starPop} of ${STARS}` : ""}
            </span>
            <div className="flex items-baseline justify-between font-display text-sm font-bold">
              <span className="text-gold">
                <CountUp value={into} /> / {need} XP
              </span>
              <span className="text-ink-400">Lv {level + 1}</span>
            </div>
            <div
              role="progressbar"
              aria-label={`XP to level ${level + 1}`}
              aria-valuemin={0}
              aria-valuemax={need}
              aria-valuenow={into}
              className="h-2.5 overflow-hidden rounded-full border border-ink-700 bg-ink-900"
            >
              <div
                className="h-full origin-left animate-[grow-x_1.1s_cubic-bezier(0.2,0.8,0.2,1)_0.15s_both] rounded-full bg-gold shadow-[0_0_10px_var(--gold)] transition-[width] duration-700"
                style={{ width: `${(into / need) * 100}%` }}
              />
            </div>
            <p className="flex items-center justify-center gap-1.5 text-center text-xs text-ink-400">
              {need - into} XP to
              <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: nextForm.aura, boxShadow: `0 0 6px ${nextForm.aura}` }} />
              <span className="font-semibold text-ink-100">{nextForm.name}</span>
            </p>
          </>
        ) : (
          <p className="text-center font-display text-sm font-bold text-gold">
            Final form · <CountUp value={data.xp} /> XP total
          </p>
        )}
      </div>

      <p className="text-[0.65rem] text-ink-500">Sprites: Que~ (qsab101), Ultimate LSW</p>
    </div>
  );
}
