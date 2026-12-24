"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { CountUp, LoadError, Loading } from "./ui";

type Strip = { src: string; frames: number; ms: number };
export type Form = {
  id: string;
  name: string;
  minLevel: number;
  aura: string;
  sparks?: boolean;
  sprite: { w: number; h: number; scale: number; idle: Strip; action: Strip };
};

const GOLD = "#ffc53d",
  CRIMSON = "#ff3b5c",
  CYAN = "#3dd8ff",
  SILVER = "#dfe6ff";

// shortcut: placeholder frame sizes, counts and durations until the sprite sheets are cut; the cut script's output replaces them per form.
const form = (id: string, name: string, minLevel: number, aura: string, sparks = false): Form => ({
  id,
  name,
  minLevel,
  aura,
  sparks,
  sprite: {
    w: 56,
    h: 72,
    scale: 3,
    idle: { src: `/avatar/${id}-idle.png`, frames: 4, ms: 700 },
    action: { src: `/avatar/${id}-action.png`, frames: 8, ms: 1400 },
  },
});

/** Goku's transformations by minimum level (D58). */
export const FORMS: Form[] = [
  form("base", "Base Goku", 1, GOLD),
  form("ssj", "Super Saiyan", 4, GOLD),
  form("ssj2", "Super Saiyan 2", 7, GOLD, true),
  form("ssj3", "Super Saiyan 3", 10, GOLD),
  form("god", "Super Saiyan God", 13, CRIMSON),
  form("blue", "Super Saiyan Blue", 16, CYAN),
  form("ui-sign", "Ultra Instinct Sign", 20, SILVER),
  form("ui", "Mastered Ultra Instinct", 25, SILVER),
];

export const formAt = (level: number) => FORMS.findLast((f) => f.minLevel <= level)!;

/** XP to reach level L is 50·L·(L−1): L2 100, L4 600, L10 4500, L25 30000. */
export function levelFor(xp: number) {
  const reach = (l: number) => 50 * l * (l - 1);
  let level = Math.max(1, Math.floor((1 + Math.sqrt(1 + Math.max(0, xp) / 12.5)) / 2));
  while (reach(level + 1) <= xp) level++; // guard float rounding either way
  while (level > 1 && reach(level) > xp) level--;
  return {
    level,
    into: xp - reach(level),
    need: reach(level + 1) - reach(level),
    form: formAt(level),
    nextForm: FORMS.find((f) => f.minLevel > level) ?? null,
  };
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

function Silhouette({ w, h, aura }: { w: number; h: number; aura: string }) {
  return (
    <svg viewBox="0 0 56 72" width={w} height={h} aria-hidden className="relative block" style={{ filter: `drop-shadow(0 0 6px ${aura})` }}>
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

/** Aura, optional SSJ2 sparks and the pixel sprite. Idle loops; `acting` plays the action strip once, then `onActEnd`. */
export function Sprite({ form, acting = false, onActEnd, actDelay }: { form: Form; acting?: boolean; onActEnd?: () => void; actDelay?: string }) {
  const { w, h, scale } = form.sprite;
  const idleOk = useLoaded(form.sprite.idle.src);
  const actOk = useLoaded(form.sprite.action.src);
  const playing = acting && actOk === true;
  const strip = playing ? form.sprite.action : form.sprite.idle;
  return (
    <div
      className="relative grid place-items-end justify-items-center"
      style={{ "--aura": form.aura, width: w * scale, height: h * scale } as React.CSSProperties}
      onAnimationEnd={(e) => e.animationName === "sprite-act" && onActEnd?.()}
    >
      <span aria-hidden className={`aura ${playing ? "aura-flare" : ""}`} />
      {form.sparks && (
        <svg aria-hidden viewBox="0 0 100 100" className="sparks" fill="none" strokeWidth="2.5" strokeLinejoin="bevel">
          <path d="M18 20 28 34 20 38 32 56" />
          <path d="M80 26 70 40 79 44 66 62" />
          <path d="M50 4 44 16 54 20 46 30" />
        </svg>
      )}
      {idleOk ? (
        <div
          role="img"
          aria-label={form.name}
          className={`sprite ${playing ? "acting" : ""}`}
          style={
            {
              width: w * scale,
              height: h * scale,
              backgroundImage: `url(${strip.src})`,
              backgroundSize: `${w * strip.frames * scale}px ${h * scale}px`,
              "--strip-w": `${w * strip.frames * scale}px`,
              "--frames": strip.frames,
              "--dur": `${strip.ms}ms`,
              "--act-delay": actDelay ?? "0s",
            } as React.CSSProperties
          }
        />
      ) : (
        <span role="img" aria-label={form.name}>
          <Silhouette w={w * scale} h={h * scale} aura={form.aura} />
        </span>
      )}
    </div>
  );
}

/** Dashboard character card: Goku in the current form, level, XP into the level, next form (D58). */
export function Avatar() {
  const { data, error } = useSWR<Stats>("/api/stats", fetcher);
  const [acting, setActing] = useState(false);
  const [seen, setSeen] = useState<number>();
  const [levelUps, setLevelUps] = useState(0);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setActing(true), 10_000);
    return () => clearInterval(id);
  }, []);

  const lv = data && levelFor(data.xp);
  // Stamp "LEVEL UP!" when the level grows in this session (state adjusted during render, like HeaderStats).
  if (lv && lv.level !== seen) {
    if (seen !== undefined && lv.level > seen) setLevelUps((n) => n + 1);
    setSeen(lv.level);
  }

  if (error) return <LoadError error={error} />;
  if (!lv) return <Loading label="Loading avatar" />;
  const { level, into, need, form, nextForm } = lv;

  return (
    <div
      aria-label={`Goku, ${form.name}, level ${level}`}
      role="group"
      className="flex flex-col items-center gap-4 border-ink-800 pb-6 max-lg:border-b lg:border-r lg:pr-8 lg:pb-0"
    >
      <div className="relative flex w-full justify-center pt-6">
        <span className="absolute top-0 left-0 flex items-baseline gap-1 rounded-md border border-gold/40 bg-gold/10 px-2.5 py-1 font-display font-bold text-gold shadow-[0_0_16px_color-mix(in_srgb,var(--gold)_20%,transparent)]">
          <span className="text-[0.65rem] tracking-widest">LV</span>
          <span className="text-xl leading-none tabular-nums">{level}</span>
          <span role="status" className="absolute -top-3 left-full ml-1">
            {levelUps > 0 && (
              <span key={levelUps} className="lvl-stamp block rounded-md bg-gold px-2 py-0.5 text-xs whitespace-nowrap text-void shadow-[0_0_16px_var(--gold)]">
                LEVEL UP!
              </span>
            )}
          </span>
        </span>
        <div className="relative">
          <Sprite form={form} acting={acting} onActEnd={() => setActing(false)} />
          <span aria-hidden className="absolute -bottom-1 left-1/2 h-3 w-3/5 -translate-x-1/2 rounded-[50%] bg-black/60 blur-[3px]" />
        </div>
      </div>

      <div className="w-full space-y-2">
        <p className="text-center font-display text-lg font-bold tracking-[0.15em] uppercase" style={{ color: form.aura }}>
          {form.name}
        </p>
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
        <p className="text-center text-xs text-ink-400">
          {need - into} XP to Lv {level + 1}
        </p>
      </div>

      <p className="flex items-center gap-2 text-sm text-ink-400">
        {nextForm ? (
          <>
            <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: nextForm.aura, boxShadow: `0 0 8px ${nextForm.aura}` }} />
            Next form: <span className="font-semibold text-ink-100">{nextForm.name}</span> at Lv {nextForm.minLevel}
          </>
        ) : (
          <span className="font-semibold text-ink-100">Final form reached</span>
        )}
      </p>
    </div>
  );
}
