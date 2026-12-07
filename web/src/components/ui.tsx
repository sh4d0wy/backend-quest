import type { ApiError } from "./api";

export function ProgressBar({ percent, className = "bg-violet-500" }: { percent: number; className?: string }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full rounded-full transition-all ${className}`} style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

export function MustBadge() {
  return (
    <span title="Frequently asked in interviews" className="rounded-full bg-amber-400/15 px-2 py-0.5 text-xs font-bold tracking-wide text-amber-300">
      ★ MUST
    </span>
  );
}

const DIFF = { easy: "text-emerald-300 bg-emerald-500/15", medium: "text-amber-300 bg-amber-500/15", hard: "text-rose-300 bg-rose-500/15" };
export function DifficultyBadge({ difficulty }: { difficulty: keyof typeof DIFF }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${DIFF[difficulty]}`}>{difficulty}</span>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="h-32 animate-pulse rounded-xl bg-zinc-900" aria-label={label} />;
}

export function LoadError({ error }: { error: ApiError | Error }) {
  return (
    <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4 text-sm text-rose-200">
      {"status" in error && error.status === 404 ? "Not found, or not available yet." : `Could not load: ${error.message}`}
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
