"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import {
  checkDsaTest,
  DSA_WEEKEND,
  type DsaTest,
  type DsaTestProblem,
  type DsaTestResult,
  type DsaWeekend,
  fetcher,
  skillMapHref,
  startDsaTest,
} from "./api";
import { LeetCodePanel, refreshProgress } from "./leetcode";
import { Bolt, Check, ConfirmBox, DifficultyBadge, Fold, LoadError, Loading, Lock, XpChip } from "./ui";

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (DsaWeekendTest.test.ts). Times are epoch ms; "at" is the server's clock: Date.now() + skew.

export const POLL_MS = 15_000;
const CHECK_FLOOR_MS = 5_000; // the server calls LeetCode at most once per 5 s per test (contracts.md)

/** The cached GET plus the client's offset from the server clock, measured when the response arrived. */
export type DsaView = DsaWeekend & { skew: number };

/** serverNow - clientNow: add it to Date.now() to get the server's time. */
export const skewOf = (serverNow: string, clientNow: number) => Date.parse(serverNow) - clientNow;

const pad = (n: number) => String(n).padStart(2, "0");

/** Countdown text, rounded up so it reads 0:00 exactly when the time is up: "1:30:00", "4:05", "0:00". */
export function clock(ms: number) {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Time since the start as mm:ss (minutes are not wrapped into hours): "07:05", "90:00". */
export function mmss(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/** Milliseconds left on the clock at server time `at` (never negative). */
export const remainingMs = (endsAt: string, at: number) => Math.max(0, Date.parse(endsAt) - at);

/** When an AC was made, counted from the test's start. */
export const solvedAfter = (p: DsaTestProblem, startedAt: string) => (p.solvedAt ? mmss(Date.parse(p.solvedAt) - Date.parse(startedAt)) : null);

export function checkedAgo(checkedAt: string | null, at: number) {
  if (!checkedAt) return "Not checked yet";
  const s = Math.max(0, Math.round((at - Date.parse(checkedAt)) / 1000));
  if (s < 60) return `Checked ${s} s ago`;
  return `Checked ${Math.round(s / 60)} min ago`;
}

/** "collecting" = running with the clock at 0: the server is still waiting out its grace window. */
export type Phase = "ready" | "running" | "collecting" | "finished";
export function phaseOf(test: DsaTest, at: number): Phase {
  if (test.status !== "running") return test.status;
  return test.endsAt && Date.parse(test.endsAt) <= at ? "collecting" : "running";
}

export const solvedCount = (t: DsaTest) => t.problems.filter((p) => p.solvedAt).length;

/** "3/4 solved · +75 XP", from status data (xpEarned), never from one response's xpAwarded. */
export const resultLabel = (t: DsaTest) => `${solvedCount(t)}/${t.problems.length} solved · +${t.xpEarned ?? 0} XP`;

/** The text of a test's polite live region: changes only when a problem is solved or the test finishes. */
export function announcement(t: DsaTest) {
  const of = `${solvedCount(t)} of ${t.problems.length} solved`;
  if (t.status === "running") return `Test ${t.n}: ${of}`;
  if (t.status === "finished") return `Test ${t.n} finished: ${of}, +${t.xpEarned ?? 0} XP`;
  return "";
}

/** How the test's XP splits (contracts.md: floor(xp / total) per solve, the remainder only when all are solved). */
export function xpSplitLabel(total: number, xp: number) {
  if (total <= 0) return "";
  if (total === 1) return `+${xp} XP if you solve it`;
  const per = Math.floor(xp / total);
  return per * total === xp ? `+${per} XP per problem solved` : `+${per} XP per problem solved, +${xp} XP for all ${total}`;
}

/** Why Start is unavailable, or null when it can be pressed. "empty": every test problem of the chapters read by then is solved (D68). */
export type StartBlock = "empty" | "running" | "unlinked" | null;
export function startBlock(view: DsaWeekend, test: DsaTest): StartBlock {
  if (!test.problems.length) return "empty";
  if (view.running && view.running !== test.saturday) return "running";
  if (!view.linked) return "unlinked";
  return null;
}

/** Poll only a running test, and only while a username is linked (checks without one are 400). */
export const shouldPoll = (view: DsaWeekend, test: DsaTest) => view.linked && test.status === "running";

/**
 * Fold a start/check response into the cached GET. A finished test never goes back to running: a check that
 * raced a finishing GET can answer with the pre-finish row.
 */
export function applyResult(view: DsaView, r: DsaTestResult, skew: number): DsaView {
  const cur = view.tests.find((t) => t.saturday === r.saturday);
  if (cur?.status === "finished" && r.status !== "finished") return view;
  const test: DsaTest = { ...r };
  delete (test as Partial<DsaTestResult>).xpAwarded;
  delete (test as Partial<DsaTestResult>).now;
  const running = r.status === "running" ? r.saturday : view.running === r.saturday ? null : view.running;
  return { ...view, now: r.now, skew, running, tests: view.tests.map((t) => (t.saturday === r.saturday ? test : t)) };
}

/** How long a "Submitted" press must wait so its check falls outside the server's 5 s floor and really asks LeetCode. */
export const floorWait = (checkedAt: string | null, at: number) => (checkedAt ? Math.max(0, Date.parse(checkedAt) + CHECK_FLOOR_MS + 250 - at) : 0);

/** True if some test finished at or after `since` (server ms): the GET itself finished it, so XP changed. */
export const finishedSince = (view: DsaWeekend, since: number) => view.tests.some((t) => t.finishedAt && Date.parse(t.finishedAt) >= since);

// ---------------------------------------------------------------------------------------------------------------

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const anchor = (saturday: string) => `dsa-test-${saturday}`;

async function fetchView(url: string): Promise<DsaView> {
  const sent = Date.now();
  const data = await fetcher<DsaWeekend>(url);
  const skew = skewOf(data.now, Date.now());
  // A GET finishes an overdue test (one LeetCode check): the header's XP, fetched in parallel, may predate it.
  if (finishedSince(data, sent + skew - 2000)) refreshProgress();
  return { ...data, skew };
}

/** Re-renders every second while `active`; returns the server's time (client clock + skew). */
function useServerNow(active: boolean, skew: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    // Catch up at once: while inactive `now` stayed at its mount time, and the first tick is 1 s away.
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [active]);
  return now + skew;
}

/** The check loop of one running test: a 15 s interval and a check when the tab becomes visible, never two in flight. */
function useCheck(test: DsaTest, active: boolean, skew: number) {
  const { mutate } = useSWRConfig();
  const { saturday } = test;
  const [err, setErr] = useState<string>();
  const [manual, setManual] = useState(false);
  const inflight = useRef<Promise<void> | null>(null);
  const last = useRef({ checkedAt: test.checkedAt, skew });
  useEffect(() => {
    last.current = { checkedAt: test.checkedAt, skew };
  }, [test.checkedAt, skew]);

  const run = useCallback((): Promise<void> => {
    if (inflight.current) return inflight.current;
    const p = checkDsaTest(saturday)
      .then(
        (r) => {
          const s = skewOf(r.now, Date.now());
          last.current = { checkedAt: r.checkedAt, skew: s };
          setErr(undefined);
          mutate<DsaView>(DSA_WEEKEND, (v) => v && applyResult(v, r, s), { revalidate: false });
          refreshProgress(); // a check is also a LeetCode sync: stats, XP, problem marks
        },
        (e: Error) => {
          setErr(e.message);
          mutate(DSA_WEEKEND); // 502 stored lastError; 400 unlinked; 404 deleted by a plan reset
        },
      )
      .finally(() => {
        inflight.current = null;
      });
    inflight.current = p;
    return p;
  }, [saturday, mutate]);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(run, POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && run();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active, run]);

  /** "Submitted": let a poll in flight land, wait out the 5 s floor, then check for real. */
  const submitted = useCallback(async () => {
    setManual(true);
    try {
      await inflight.current;
      const wait = floorWait(last.current.checkedAt, Date.now() + last.current.skew);
      if (wait) await new Promise((r) => setTimeout(r, wait));
      await run();
    } finally {
      setManual(false);
    }
  }, [run]);

  return { err, manual, submitted };
}

const primaryBtn =
  "flex w-full items-center justify-between gap-4 rounded-xl bg-signal px-6 py-4 font-display text-lg font-bold text-void shadow-[0_0_24px_color-mix(in_srgb,var(--signal)_30%,transparent)] transition enabled:hover:brightness-110 enabled:active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none sm:w-auto";

function ProblemCard({ p, i, test, phase, fresh }: { p: DsaTestProblem; i: number; test: DsaTest; phase: Phase; fresh: boolean }) {
  const after = test.startedAt ? solvedAfter(p, test.startedAt) : null;
  const ready = phase === "ready";
  return (
    <li
      className={`flex gap-3 rounded-lg border p-3 sm:gap-4 sm:p-4 ${
        after ? "border-signal/50 bg-signal/5" : ready ? "border-dashed border-ink-700 bg-ink-900/40" : "border-ink-800 bg-ink-900/60"
      }`}
    >
      <span
        className={`grid h-8 w-8 shrink-0 place-items-center rounded-md font-display text-sm font-bold ${
          after ? `bg-signal text-void ${fresh ? "stamp" : ""}` : "border border-ink-700 text-ink-400"
        }`}
      >
        {after ? <Check className="h-4 w-4" /> : <span aria-hidden>{i + 1}</span>}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <DifficultyBadge difficulty={p.difficulty} />
          <span className="text-ink-400">
            from{" "}
            {phase === "running" || phase === "collecting" ? (
              p.chapter.title
            ) : (
              <Link href={`/chapters/${p.chapter.slug}`} className="text-ink-300 underline-offset-2 hover:text-signal hover:underline">
                {p.chapter.title}
              </Link>
            )}
          </span>
        </div>
        {ready || !p.title ? (
          <p className="mt-2 flex items-center gap-2">
            <span aria-hidden className="hatch h-3.5 w-full max-w-48 rounded-sm border border-ink-700" />
            <span className="sr-only">Problem {i + 1}: title hidden until you start.</span>
          </p>
        ) : (
          <>
            <p className="mt-1 font-display text-lg leading-snug font-bold break-words">
              <span className="sr-only">Problem {i + 1}: </span>
              {p.title}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              {p.url && (
                <a
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-signal underline-offset-2 hover:underline"
                >
                  Open on LeetCode <span aria-hidden>↗</span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              )}
              <span className={after ? "font-semibold text-signal" : "text-ink-400"}>
                {after ? (
                  <>
                    Solved at <span className="font-mono tabular-nums">{after}</span>
                  </>
                ) : phase === "finished" ? (
                  "Not solved"
                ) : (
                  "Not solved yet"
                )}
              </span>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

function ReadyBody({ view, test, onStarted }: { view: DsaView; test: DsaTest; onStarted: () => void }) {
  const { mutate } = useSWRConfig();
  const [asking, setAsking] = useState<boolean>(); // undefined until first asked, so Cancel can hand focus back
  const [err, setErr] = useState<string>();
  const reasonId = useId();
  const block = startBlock(view, test);
  const runningTest = view.running ? view.tests.find((t) => t.saturday === view.running) : undefined;

  async function start() {
    setErr(undefined);
    try {
      const r = await startDsaTest(test.saturday);
      onStarted();
      await mutate<DsaView>(DSA_WEEKEND, (v) => v && applyResult(v, r, skewOf(r.now, Date.now())), { revalidate: false });
    } catch (e) {
      setErr((e as Error).message);
      setAsking(false);
      mutate(DSA_WEEKEND); // 409: another test started elsewhere; 400: the link was removed
    }
  }

  if (block === "empty")
    return (
      <div className="flex items-start gap-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-signal/40 bg-signal/10 text-signal">
          <Check className="h-5 w-5" />
        </span>
        <p className="text-ink-300">
          You&apos;ve solved every test problem of the DSA chapters read by this Saturday, so there is nothing left to test. Read the next chapter to unlock a
          new test.{" "}
          <Link href={skillMapHref("dsa")} className="font-semibold text-signal underline underline-offset-2">
            Open the DSA skill map
          </Link>
        </p>
      </div>
    );

  return (
    <>
      <p className="text-ink-300">
        {count(test.problems.length, "problem")} · {test.durationMin} minutes · {xpSplitLabel(test.problems.length, test.xp)}. {test.problems.length === 1 ? "The title appears" : "Titles appear"} when you start.
        Solve {test.problems.length === 1 ? "it" : "them"} on LeetCode in any language; accepted submissions inside the window count.
      </p>
      <ol className="mt-4 space-y-2">
        {test.problems.map((p, i) => (
          <ProblemCard key={i} p={p} i={i} test={test} phase="ready" fresh={false} />
        ))}
      </ol>

      <div className="mt-8 space-y-3 border-t border-ink-800 pt-6">
        {block === null && asking ? (
          <ConfirmBox yes="Start the clock" onYes={start} onCancel={() => setAsking(false)}>
            Start test {test.n}? The {test.durationMin}-minute clock starts now and can&apos;t be paused.
          </ConfirmBox>
        ) : (
          <button
            type="button"
            autoFocus={asking === false}
            disabled={block !== null}
            aria-describedby={block ? reasonId : undefined}
            onClick={() => setAsking(true)}
            className={primaryBtn}
          >
            Start test
            <span className="flex items-center gap-1 rounded-md bg-void/90 px-2 py-0.5 font-mono text-base text-signal">{clock(test.durationMin * 60_000)}</span>
          </button>
        )}
        {block === "running" && (
          <p id={reasonId} className="text-sm text-ink-300">
            {runningTest ? `Test ${runningTest.n}` : "Another test"} is still running. One test at a time.{" "}
            <a href={`#${anchor(view.running!)}`} className="font-semibold text-signal underline underline-offset-2">
              Go to the running test
            </a>
          </p>
        )}
        {block === "unlinked" && (
          <>
            <p id={reasonId} className="text-sm text-ink-300">
              Link your LeetCode username to start: the test reads your accepted submissions from it.
            </p>
            <LeetCodePanel />
          </>
        )}
        {err && (
          <p role="alert" className="text-sm text-danger">
            Could not start the test: {err}
          </p>
        )}
      </div>
    </>
  );
}

function RunningBody({ view, test, at, check, focusOnMount }: { view: DsaView; test: DsaTest; at: number; check: ReturnType<typeof useCheck>; focusOnMount: boolean }) {
  const clockRef = useRef<HTMLElement>(null);
  const [solvedAtMount] = useState(() => new Set(test.problems.filter((p) => p.solvedAt).map((p) => p.slug)));
  useEffect(() => {
    if (focusOnMount) clockRef.current?.focus();
  }, [focusOnMount]);

  const phase = phaseOf(test, at);
  const left = test.endsAt ? remainingMs(test.endsAt, at) : 0;
  const frac = left / (test.durationMin * 60_000);
  const tone = left > 15 * 60_000 ? "text-signal" : left > 5 * 60_000 ? "text-warn" : "text-danger";
  const bar = left > 15 * 60_000 ? "bg-signal" : left > 5 * 60_000 ? "bg-warn" : "bg-danger";
  const error = check.err ?? test.lastError;

  return (
    <>
      <section ref={clockRef} tabIndex={-1} aria-labelledby={`${anchor(test.saturday)}-clock`} className="rounded-lg border border-ink-800 bg-void/60 p-4 outline-none! sm:p-5">
        {phase === "collecting" ? (
          <>
            <h3 id={`${anchor(test.saturday)}-clock`} className="font-display text-xl font-bold">
              Collecting final submissions…
            </h3>
            <div aria-hidden className="scan relative mt-3 h-1 overflow-hidden rounded-full bg-ink-800" />
            <p className="mt-3 text-sm text-ink-400">
              Time&apos;s up. LeetCode&apos;s list can lag behind, so the result comes in up to 2 minutes after the clock ends. Closing this tab is fine: it
              finishes when you come back.
            </p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
              <div>
                <h3 id={`${anchor(test.saturday)}-clock`} className="font-display text-xs font-bold tracking-[0.3em] text-ink-400 uppercase">
                  Time left
                </h3>
                {/* Not a live region: a ticking clock would flood screen readers. The end time below is the stable fact. */}
                <p aria-hidden className={`font-mono text-5xl leading-none font-bold tracking-tight tabular-nums sm:text-6xl ${tone}`}>
                  {clock(left)}
                </p>
              </div>
              <p className="text-sm text-ink-400">
                {test.startedAt && <>Started {time(test.startedAt)} · </>}
                {test.endsAt && <>ends {time(test.endsAt)}</>}
              </p>
            </div>
            <div aria-hidden className="mt-4 h-1.5 overflow-hidden rounded-full bg-ink-800">
              <div className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${bar}`} style={{ width: `${Math.max(0, Math.min(1, frac)) * 100}%` }} />
            </div>
          </>
        )}
      </section>

      <ol className="mt-4 space-y-2">
        {test.problems.map((p, i) => (
          <ProblemCard key={p.slug ?? i} p={p} i={i} test={test} phase={phase} fresh={!!p.solvedAt && !solvedAtMount.has(p.slug)} />
        ))}
      </ol>

      <div className="mt-6 space-y-3 border-t border-ink-800 pt-6">
        {view.linked ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button"
              onClick={check.submitted}
              disabled={check.manual}
              aria-busy={check.manual}
              className="rounded-lg border border-signal/50 bg-signal/10 px-5 py-2.5 font-display font-bold text-signal transition-colors enabled:hover:bg-signal/20 disabled:opacity-60"
            >
              {check.manual ? "Checking…" : "Submitted"}
            </button>
            <p className="text-sm text-ink-400">
              <span className="tabular-nums">{checkedAgo(test.checkedAt, at)}</span>. Got an Accepted on LeetCode? Press Submitted to check now;
              otherwise this checks every 15 s.
            </p>
          </div>
        ) : (
          <>
            <p role="alert" className="text-sm text-warn">
              No LeetCode username is linked, so this test can&apos;t be checked. Link it again to pick up your solves.
            </p>
            <LeetCodePanel />
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            Last check failed: {error}. It tries again automatically.
          </p>
        )}
      </div>
    </>
  );
}

function FinishedBody({ test, celebrate }: { test: DsaTest; celebrate: boolean }) {
  const solved = solvedCount(test);
  const won = celebrate && solved > 0;
  return (
    <>
      <div className={`panel relative flex flex-wrap items-center gap-x-4 gap-y-2 overflow-hidden rounded-xl p-5 ${solved ? "border-signal/40" : ""} ${won ? "stamp" : ""}`}>
        {won && <span className="ac-rays" aria-hidden />}
        <p className="relative flex-1 font-display text-3xl font-bold tracking-tight">
          <span className={solved ? "text-signal" : "text-ink-300"}>
            {solved}/{test.problems.length}
          </span>{" "}
          solved
        </p>
        <span
          className={`relative flex items-center gap-1 rounded-md px-3 py-1.5 font-display text-lg font-bold ${solved ? "bg-gold text-void" : "border border-ink-700 text-ink-400"} ${won ? "stamp [animation-delay:200ms]" : ""}`}
        >
          <Bolt /> +{test.xpEarned ?? 0} XP
        </span>
      </div>
      {!solved && <p className="mt-3 text-sm text-ink-400">No accepted submission inside the window this time. Unsolved test problems can come back in a later test.</p>}
      <ol className="mt-4 space-y-2">
        {test.problems.map((p, i) => (
          <ProblemCard key={p.slug ?? i} p={p} i={i} test={test} phase="finished" fresh={false} />
        ))}
      </ol>
      {test.startedAt && (
        <p className="mt-4 text-sm text-ink-500">
          Started {new Date(test.startedAt).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} ·{" "}
          {test.durationMin} minutes
        </p>
      )}
    </>
  );
}

function TestRow({ view, test, open }: { view: DsaView; test: DsaTest; open: boolean }) {
  const running = test.status === "running";
  const at = useServerNow(running, view.skew);
  const check = useCheck(test, shouldPoll(view, test), view.skew);
  const [statusAtMount] = useState(test.status);
  const [startedHere, setStartedHere] = useState(false);
  const phase = phaseOf(test, at);
  const solved = solvedCount(test);

  const sub =
    phase === "ready" ? (
      test.problems.length ? (
        `${count(test.problems.length, "problem")} · ${test.durationMin} min · not started`
      ) : (
        "Every test problem solved"
      )
    ) : phase === "running" ? (
      <>
        <span className="font-semibold text-danger">Running</span>
        <span aria-hidden>
          {" "}
          · <span className="font-mono tabular-nums">{clock(remainingMs(test.endsAt!, at))}</span> left
        </span>{" "}
        · {solved}/{test.problems.length} solved
      </>
    ) : phase === "collecting" ? (
      <span className="font-semibold text-warn">Time&apos;s up · collecting results</span>
    ) : (
      `${solved}/${test.problems.length} solved`
    );

  return (
    <>
      <Fold
        id={anchor(test.saturday)}
        defaultOpen={open}
        summary={
          <>
            <span
              className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border-2 font-display text-lg font-bold ${
                phase === "finished" && solved
                  ? "border-signal bg-signal text-void"
                  : running
                    ? "border-danger/70 text-danger shadow-[0_0_16px_color-mix(in_srgb,var(--danger)_35%,transparent)]"
                    : "border-ink-700 text-ink-300"
              }`}
            >
              {phase === "finished" && solved ? <Check className="h-5 w-5" /> : <span aria-hidden>{test.n}</span>}
            </span>
            <span className="min-w-0 flex-1">
              <h2 className="font-display text-lg leading-tight font-bold group-hover:text-signal sm:text-xl">
                Test {test.n} · Saturday {day(test.saturday)}
              </h2>
              <span className="text-sm text-ink-400">{sub}</span>
            </span>
            {test.status === "finished" ? (
              <span className="shrink-0 font-display text-sm font-bold text-gold">+{test.xpEarned ?? 0} XP</span>
            ) : (
              test.problems.length > 0 && <XpChip xp={test.xp} className="shrink-0 text-sm" />
            )}
          </>
        }
      >
        {test.status === "ready" ? (
          <ReadyBody view={view} test={test} onStarted={() => setStartedHere(true)} />
        ) : test.status === "running" ? (
          <RunningBody view={view} test={test} at={at} check={check} focusOnMount={startedHere} />
        ) : (
          <FinishedBody test={test} celebrate={statusAtMount !== "finished"} />
        )}
      </Fold>
      <p role="status" className="sr-only">
        {announcement(test)}
      </p>
    </>
  );
}

/** /weekend?tab=dsa: the timed DSA tests on LeetCode, newest first (plan 0007, D62). */
export function DsaWeekendTests() {
  const { data, error } = useSWR<DsaView>(DSA_WEEKEND, fetchView);
  if (!data) return error ? <LoadError error={error} /> : <Loading label="Loading DSA weekend tests" />;
  const { next, tests, running } = data;
  const nothingRead = !tests.length && !next.topics;
  const openOne = running ?? tests[0]?.saturday;

  return (
    <div className="space-y-6">
      <header className="rise">
        <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Boss fight · against the clock</p>
        <h1 className="mt-1 font-display text-4xl font-bold tracking-tight sm:text-5xl">DSA weekend test</h1>
        <p className="mt-3 text-lg text-ink-300">
          Up to four LeetCode problems you haven&apos;t solved, from a test set kept apart from the chapters&apos; practice problems, for the DSA chapters
          you&apos;ve read. 90 minutes: start the clock, solve them on LeetCode, and your accepted submissions tick here.
        </p>
      </header>

      <div className="panel hatch flex items-center gap-4 rounded-xl p-4 sm:px-6">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-ink-700 bg-ink-900 text-ink-400">
          <Lock className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="font-display text-lg font-bold">
            Next test: Saturday {day(next.saturday)}, {count(next.topics, "topic")} so far
          </p>
          {nothingRead ? (
            <p className="text-sm text-ink-300">
              DSA chapters you read by then become your first test: unsolved LeetCode problems on their topics, against the clock.{" "}
              <Link href={skillMapHref("dsa")} className="font-semibold text-signal underline underline-offset-2">
                Open the DSA skill map
              </Link>
            </p>
          ) : (
            !tests.length && (
              <p className="text-sm text-ink-300">
                Your first test opens that day.{!data.linked && " Link your LeetCode username before then: the test reads your accepted submissions."}
              </p>
            )
          )}
        </div>
      </div>

      {tests.map((t) => (
        <TestRow key={t.saturday} view={data} test={t} open={t.saturday === openOne} />
      ))}
    </div>
  );
}
