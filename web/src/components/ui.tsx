"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { ApiError } from "./api";

/** SVG progress ring; fills from empty on mount (CSS `.ring-fill`). */
export function Ring({
  percent,
  size = 56,
  stroke = 6,
  color = "var(--signal)",
  label,
  children,
}: {
  percent: number;
  size?: number;
  stroke?: number;
  color?: string;
  label: string;
  children?: React.ReactNode;
}) {
  const p = Math.max(0, Math.min(100, percent));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(p)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ink-800)" strokeWidth={stroke} />
        <circle
          className="ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap={p > 0 ? "round" : "butt"}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - p / 100)}
          style={{ "--ring-c": c, filter: p > 0 ? `drop-shadow(0 0 4px ${color})` : undefined } as React.CSSProperties}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">{children}</div>
    </div>
  );
}

/** Animated number: eases from the previously shown value (or `from`) to `value`. Screen readers get the final value. */
export function CountUp({ value, from = value, className }: { value: number; from?: number; className?: string }) {
  const [shown, setShown] = useState(from);
  const shownRef = useRef(from);
  useEffect(() => {
    const start = shownRef.current;
    const dur = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : Math.min(1200, 400 + Math.abs(value - start) * 8);
    const t0 = performance.now();
    let raf = requestAnimationFrame(function tick(t) {
      const p = dur ? Math.min(1, (t - t0) / dur) : 1;
      shownRef.current = Math.round(start + (value - start) * (1 - (1 - p) ** 3));
      setShown(shownRef.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span className={`tabular-nums ${className ?? ""}`}>
      <span aria-hidden>{shown}</span>
      <span className="sr-only">{value}</span>
    </span>
  );
}

export function MustBadge() {
  return (
    <span
      title="Frequently asked in interviews"
      className="inline-flex items-center gap-1 rounded-sm border border-gold/40 bg-gold/10 px-1.5 py-px font-display text-[0.7rem] font-bold tracking-widest text-gold uppercase"
    >
      ★ Must
    </span>
  );
}

const DIFF = {
  easy: "text-signal border-signal/40 bg-signal/10",
  medium: "text-gold border-gold/40 bg-gold/10",
  hard: "text-danger border-danger/40 bg-danger/10",
};
export function DifficultyBadge({ difficulty }: { difficulty: keyof typeof DIFF }) {
  return (
    <span className={`rounded-sm border px-1.5 py-px font-display text-[0.7rem] font-bold tracking-widest uppercase ${DIFF[difficulty]}`}>
      {difficulty}
    </span>
  );
}

export function XpChip({ xp, className = "" }: { xp: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-0.5 font-display font-bold text-gold ${className}`}>
      <Bolt className="h-3.5 w-3.5" />+{xp} XP
    </span>
  );
}

/** Inline confirm for an action that can't be undone (D40). `onYes` handles its own errors. */
export function ConfirmBox({ yes, onYes, onCancel, children }: { yes: string; onYes: () => Promise<void>; onCancel: () => void; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const id = useId();
  const btn = "rounded-md px-2 py-1 text-sm font-semibold transition-colors";
  return (
    <div role="group" aria-labelledby={id} className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-ember/40 bg-ember/5 px-3 py-2 text-sm">
      <span id={id} className="mr-auto text-ink-200">
        {children}
      </span>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={() => {
          setBusy(true);
          onYes().finally(() => setBusy(false));
        }}
        className={`${btn} bg-ember text-void hover:brightness-110 disabled:opacity-60`}
      >
        {yes}
      </button>
      {/* Focus lands on the safe choice: the trigger button is gone, so focus must move into the confirm. */}
      <button type="button" autoFocus onClick={onCancel} className={`${btn} text-ink-400 hover:text-ink-100`}>
        Cancel
      </button>
    </div>
  );
}

/** A collapsible panel. The body renders only while open: 129 tasks add up, and Mermaid can't measure hidden text (D50).
 * `id` makes it a jump target below the sticky header. */
export function Fold({ id, defaultOpen, summary, children }: { id?: string; defaultOpen: boolean; summary: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      id={id}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className={`panel scroll-mt-[calc(var(--header-h)+1rem)] rounded-xl ${open ? "panel-ticks" : ""}`}
    >
      <summary className="group flex cursor-pointer list-none items-center gap-4 rounded-xl p-4 sm:px-6 [&::-webkit-details-marker]:hidden">
        {summary}
        <span aria-hidden className={`text-xl text-ink-500 transition group-hover:text-signal ${open ? "rotate-90" : ""}`}>
          ›
        </span>
      </summary>
      {open && <div className="border-t border-ink-800 p-4 sm:p-6">{children}</div>}
    </details>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="panel relative h-32 overflow-hidden rounded-xl" role="status" aria-label={label}>
      <div className="scan absolute inset-x-0 top-0 h-0.5 overflow-hidden" />
    </div>
  );
}

export function LoadError({ error }: { error: ApiError | Error }) {
  const locked = "status" in error && error.code === "locked";
  return (
    <div
      role="alert"
      className={`panel hatch flex items-center gap-4 rounded-xl p-5 text-sm ${locked ? "text-ink-300" : "border-danger/40 text-danger"}`}
    >
      {locked && (
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-ink-700 bg-ink-900 text-ink-400">
          <Lock className="h-5 w-5" />
        </span>
      )}
      <div>
        {"status" in error && error.status === 404 ? (
          "Not found, or not available yet."
        ) : locked ? (
          <>
            <p className="font-display text-base font-semibold text-ink-100">Locked</p>
            <p>
              {error.message}.{" "}
              <Link href="/chapters" className="font-semibold text-signal underline underline-offset-2">
                Back to the skill map
              </Link>
            </p>
          </>
        ) : (
          `Could not load: ${error.message}`
        )}
      </div>
    </div>
  );
}

export function Flame({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 2c1 3.5-1.5 5.5-3 7.5C7.5 11.5 6 13.5 6 16a6 6 0 0 0 12 0c0-3-1.5-5-3-6.5.2 2-.8 3.5-2 4 .5-3.5-.5-8-1-11.5Z" />
    </svg>
  );
}

export function Bolt({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
    </svg>
  );
}

export function Lock({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 0 1 6 0v3H9Z" />
    </svg>
  );
}

export function Check({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

export function ExternalLink({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}
