"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { Avatar } from "./Avatar";
import { fetcher, type Plan, type PlanDay, type PlanItem, putJson } from "./api";
import { Check, ExternalLink, LoadError, Loading, Lock } from "./ui";

type PlanResponse = { plan: Plan | null };

const FACE = { sad: "😞", smile: "🙂", starry: "🤩" } as const;
const SUBJECTS: Record<string, string> = { backend: "Backend + System Design", dsa: "DSA" };
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

// Plan dates are plain YYYY-MM-DD in the server's zone; read and format them as UTC so the browser zone never shifts a day.
export const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: string, o: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  utc(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });

/** Mon-first month grids covering start..end; `null` cells pad the first week. */
export function monthGrid(start: string, end: string) {
  const out: { key: string; cells: (string | null)[] }[] = [];
  const s = utc(start);
  for (let m = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1)); m <= utc(end); m.setUTCMonth(m.getUTCMonth() + 1)) {
    const y = m.getUTCFullYear(), mo = m.getUTCMonth();
    const cells: (string | null)[] = Array((m.getUTCDay() + 6) % 7).fill(null);
    for (let d = 1; d <= new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); d++) cells.push(new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10));
    out.push({ key: cells.find(Boolean)!, cells });
  }
  return out;
}

function Face({ day, live }: { day: PlanDay; live: boolean }) {
  if (!day.mood) return null;
  return (
    <span
      role="img"
      aria-label={`${fmt(day.date)}: ${day.done} of ${day.total} done, ${day.mood}`}
      className={`mood mood-${day.mood} ${live ? "mood-live" : ""}`}
    >
      {FACE[day.mood]}
    </span>
  );
}

function ItemRow({ item }: { item: PlanItem }) {
  const open = item.available && !item.locked;
  const external = item.kind === "problem";
  const label = (
    <>
      <span className="truncate">{item.title}</span>
      {open && external && (
        <>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-ink-500 group-hover:text-signal" />
          <span className="sr-only">(opens LeetCode in a new tab)</span>
        </>
      )}
    </>
  );
  const cls = `group flex min-w-0 flex-1 items-center gap-1.5 font-medium ${item.done ? "text-ink-400" : "text-ink-100"}`;
  return (
    <li className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${open ? "border-ink-800 bg-ink-900/60" : "hatch border-ink-800"}`}>
      <span
        className={`grid h-6 w-6 shrink-0 place-items-center rounded-md border ${
          item.done ? "border-signal bg-signal text-void" : item.locked ? "border-ink-700 bg-ink-900 text-ink-500" : "border-ink-500"
        }`}
      >
        {item.done ? <Check /> : item.locked ? <Lock className="h-3.5 w-3.5" /> : null}
        <span className="sr-only">{item.done ? "Done" : item.locked ? "Locked" : "Not done"}</span>
      </span>
      <span className="w-16 shrink-0 font-display text-[0.7rem] font-bold tracking-widest text-ink-500 uppercase">{item.kind}</span>
      {!open ? (
        <span className={`${cls} cursor-not-allowed text-ink-400`}>{label}</span>
      ) : external ? (
        <a href={item.href} target="_blank" rel="noopener noreferrer" className={`${cls} transition-colors hover:text-signal`}>
          {label}
        </a>
      ) : (
        <Link href={item.href} className={`${cls} transition-colors hover:text-signal`}>
          {label}
        </Link>
      )}
      {!item.available ? (
        <span className="shrink-0 text-xs tracking-wide text-ink-500 uppercase">coming soon</span>
      ) : item.locked ? (
        <span className="shrink-0 text-xs tracking-wide text-ink-500 uppercase">locked</span>
      ) : null}
    </li>
  );
}

function DayChecklist({ day, plan }: { day: PlanDay; plan: Plan }) {
  const doneNow = day.items.filter((i) => i.done).length;
  const groups = [...new Set(day.items.map((i) => i.subject))];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-display text-xl font-bold tracking-tight" aria-live="polite">
          Day {day.n} · {fmt(day.date, { weekday: "short", month: "short", day: "numeric" })}
          {day.date === plan.today && <span className="ml-2 text-signal">today</span>}
        </h3>
        <span className="font-display font-bold text-signal">
          {doneNow}/{day.total} done
        </span>
      </div>
      {groups.map((s) => (
        <section key={s} aria-label={SUBJECTS[s] ?? s}>
          <h4 className="mb-2 font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase">{SUBJECTS[s] ?? s}</h4>
          <ul className="space-y-1.5">
            {day.items
              .filter((i) => i.subject === s)
              .map((i) => (
                <ItemRow key={`${i.kind}:${i.slug}`} item={i} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Restart({ onRestart }: { onRestart: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // Focus follows the swap between the link and the confirm group, so keyboard users never land on <body>.
  const [focusBack, setFocusBack] = useState(false);
  const close = () => {
    setAsking(false);
    setFocusBack(true);
  };
  const btn = "rounded-md px-2 py-1 text-sm font-semibold transition-colors";
  if (!asking)
    return (
      <button
        type="button"
        autoFocus={focusBack}
        onClick={() => setAsking(true)}
        className={`${btn} text-ink-400 underline underline-offset-2 hover:text-signal`}
      >
        Restart plan
      </button>
    );
  return (
    <span className="flex max-w-md flex-wrap items-center gap-2 text-sm">
      <span role="alert" className="text-ink-300">
        Restart erases all progress: chapters, code, XP, streak, and unlinks LeetCode. It can&apos;t be undone. Start over at Lv 1?
      </span>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={async () => {
          setBusy(true);
          await onRestart().finally(() => setBusy(false));
          close();
        }}
        className={`${btn} bg-ember text-void hover:brightness-110 disabled:opacity-60`}
      >
        Erase and restart
      </button>
      <button type="button" autoFocus onClick={close} className={`${btn} text-ink-400 hover:text-ink-100`}>
        Cancel
      </button>
    </span>
  );
}

/** Dashboard 90-day plan: start button, month calendar with a mood face per day, and the chosen day's checklist (D32). */
export function PlanCalendar() {
  const { data, error, mutate } = useSWR<PlanResponse>("/api/plan", fetcher);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();

  /** `reset` (Restart only) wipes all progress server-side (D61), so every cached key is revalidated, not only the plan. */
  async function start(reset = false) {
    setBusy(true);
    setErr(undefined);
    try {
      await mutate(await putJson<PlanResponse>("/api/plan", reset ? { reset: true } : {}), { revalidate: false });
      setSelected(null);
      if (reset) await globalMutate(() => true);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading 90-day plan" />;
  const { plan } = data;
  const errLine = err && (
    <p role="alert" className="text-sm text-danger">
      Could not {plan ? "restart" : "start"} the plan: {err}
    </p>
  );

  if (!plan)
    return (
      <section aria-labelledby="plan-title" className="panel panel-ticks rise grid gap-8 rounded-xl p-6 sm:p-8 lg:grid-cols-[minmax(240px,320px)_1fr]">
        <Avatar />
        <div className="flex flex-wrap items-center gap-6">
          <div className="min-w-0 flex-1">
            <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">90-day plan</p>
            <h2 id="plan-title" className="mt-1 font-display text-3xl font-bold tracking-tight">
              Finish Backend + System Design + DSA in 90 days
            </h2>
            <p className="mt-2 max-w-2xl text-ink-400">
              Every day gets a short list of chapters, exercises and LeetCode problems in course order. Each day earns a face: 😞 under half done, 🙂 half or
              more, 🤩 all of it.
            </p>
            {errLine}
          </div>
          <button
            type="button"
            onClick={() => start()}
            disabled={busy}
            aria-busy={busy}
            className="rounded-md bg-signal px-5 py-3 font-display text-lg font-bold text-void shadow-[0_0_24px_color-mix(in_srgb,var(--signal)_35%,transparent)] transition hover:brightness-110 disabled:opacity-60"
          >
            Start 90-day plan
          </button>
        </div>
      </section>
    );

  const byDate = new Map(plan.days.map((d) => [d.date, d]));
  const current = selected ?? Math.min(90, Math.max(1, plan.dayNumber));
  const day = plan.days[current - 1];

  return (
    <section aria-labelledby="plan-title" className="panel panel-ticks rise space-y-6 rounded-xl p-6 sm:p-8">
      <div className="grid gap-8 lg:grid-cols-[minmax(240px,320px)_1fr]">
        <Avatar />
        <div className="min-w-0 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">90-day plan</p>
              <h2 id="plan-title" className="mt-1 font-display text-3xl font-bold tracking-tight">
                {plan.dayNumber > 90 ? "Plan complete" : `Day ${plan.dayNumber} of 90`}
              </h2>
              <p className="mt-1 text-sm text-ink-400">
                {fmt(plan.startDay, { month: "short", day: "numeric", year: "numeric" })} →{" "}
                {fmt(plan.endDay, { month: "short", day: "numeric", year: "numeric" })}
              </p>
            </div>
            <Restart onRestart={() => start(true)} />
          </div>
          {errLine}

          <div className="grid gap-6 sm:grid-cols-2 2xl:grid-cols-4">
            {monthGrid(plan.startDay, plan.endDay).map((m) => (
              <div key={m.key}>
                <h3 className="mb-2 font-display text-sm font-bold tracking-[0.2em] text-ink-300 uppercase">
                  {fmt(m.key, { month: "long", year: "numeric" })}
                </h3>
                <div className="grid grid-cols-7 gap-1 text-center">
                  {WEEKDAYS.map((w) => (
                    <span key={w} aria-hidden className="pb-1 font-display text-[0.65rem] font-bold tracking-widest text-ink-500 uppercase">
                      {w}
                    </span>
                  ))}
                  {m.cells.map((date, i) => {
                    const d = date ? byDate.get(date) : undefined;
                    if (!d)
                      return (
                        <span key={date ?? `pad${i}`} aria-hidden className="grid aspect-square place-items-center text-xs text-ink-700">
                          {date ? utc(date).getUTCDate() : ""}
                        </span>
                      );
                    const today = d.date === plan.today;
                    const sel = d.n === current;
                    return (
                      <button
                        key={date}
                        type="button"
                        aria-pressed={sel}
                        onClick={() => setSelected(d.n)}
                        className={`plan-day relative flex aspect-square flex-col items-center justify-center rounded-md border text-xs transition-colors ${
                          sel
                            ? "border-signal bg-signal/15 text-ink-100"
                            : today
                              ? "border-signal/60 text-ink-100"
                              : "border-ink-800 text-ink-400 hover:border-ink-500"
                        } ${d.mood === "starry" ? "shadow-[inset_0_0_12px_color-mix(in_srgb,var(--gold)_25%,transparent)]" : ""}`}
                      >
                        <span aria-hidden className={`leading-none ${today ? "font-bold text-signal" : ""}`}>
                          {utc(d.date).getUTCDate()}
                        </span>
                        {d.mood ? <Face day={d} live={today} /> : <span className="sr-only">{`${fmt(d.date)}, day ${d.n}`}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {day && <DayChecklist day={day} plan={plan} />}
    </section>
  );
}
