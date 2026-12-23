"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { fetcher, postJson, type Weekend, type WeekendTest } from "./api";
import { Markdown } from "./Markdown";
import { utc } from "./PlanCalendar";
import { Bolt, Check, ConfirmBox, LoadError, Loading, Lock, MustBadge, XpChip } from "./ui";

const WEEKEND = "/api/weekend";
const day = (d: string, o?: Intl.DateTimeFormatOptions) => utc(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...o });
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A collapsible panel. The body renders only while open: 129 tasks add up, and Mermaid can't measure hidden text. */
function Fold({ defaultOpen, summary, children }: { defaultOpen: boolean; summary: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className={`panel rounded-xl ${open ? "panel-ticks" : ""}`}>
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

/** "Mark done" with an inline confirm: self-reported, once, can't be undone (D48). */
function MarkDone({ test }: { test: WeekendTest }) {
  const { mutate } = useSWRConfig();
  const [asking, setAsking] = useState<boolean>(); // undefined until first asked, so Cancel can hand focus back
  const [gained, setGained] = useState<number>();
  const [err, setErr] = useState<string>();
  const box = useRef<HTMLDivElement>(null);

  async function markDone() {
    setErr(undefined);
    try {
      setGained((await postJson<{ xpAwarded: number }>(`${WEEKEND}/${test.saturday}/done`)).xpAwarded);
      box.current?.focus();
      await Promise.all([mutate(WEEKEND), mutate("/api/stats")]);
    } catch (e) {
      setErr((e as Error).message);
      setAsking(false);
    }
  }

  return (
    <div ref={box} tabIndex={-1} className="mt-10 space-y-3 border-t border-ink-800 pt-6 outline-none!">
      {test.done || gained !== undefined ? (
        <div role="status" className={`panel relative flex items-center gap-4 overflow-hidden rounded-xl border-signal/40 p-5 ${gained ? "stamp" : ""}`}>
          {gained ? <span className="ac-rays" aria-hidden /> : null}
          <span className="relative grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-signal text-void">
            <Check className="h-6 w-6" />
          </span>
          <p className="relative flex-1 font-display text-xl font-bold text-signal">Test {test.n} done</p>
          {gained ? (
            <span className="stamp relative flex items-center gap-1 rounded-md bg-gold px-3 py-1.5 font-display text-lg font-bold text-void [animation-delay:200ms]">
              <Bolt /> +{gained} XP
            </span>
          ) : null}
        </div>
      ) : asking ? (
        <ConfirmBox yes="Yes, mark it done" onYes={markDone} onCancel={() => setAsking(false)}>
          Finished this test? You get +{test.xp} XP once, and you can&apos;t undo this.
        </ConfirmBox>
      ) : (
        <button
          type="button"
          autoFocus={asking === false}
          onClick={() => setAsking(true)}
          className="flex w-full items-center justify-between gap-4 rounded-xl bg-signal px-6 py-4 font-display text-lg font-bold text-void shadow-[0_0_24px_color-mix(in_srgb,var(--signal)_30%,transparent)] transition hover:brightness-110 active:scale-[0.99] sm:w-auto"
        >
          Mark done
          <span className="flex items-center gap-1 rounded-md bg-void/90 px-2 py-0.5 text-base text-gold">
            <Bolt /> +{test.xp} XP
          </span>
        </button>
      )}
      {err && (
        <p role="alert" className="text-sm text-danger">
          Could not mark it done: {err}
        </p>
      )}
    </div>
  );
}

function Test({ test, newest }: { test: WeekendTest; newest: boolean }) {
  const must = test.tasks.filter((t) => t.must).length;
  const stretch = test.tasks.length - must;
  const label = "font-display text-2xl font-bold tracking-tight";
  return (
    <Fold
      defaultOpen={newest}
      summary={
        <>
          <span
            className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg border-2 font-display text-lg font-bold ${
              test.done ? "border-signal bg-signal text-void" : "border-ink-700 text-ink-300"
            }`}
          >
            {test.done ? <Check className="h-5 w-5" /> : <span aria-hidden>{test.n}</span>}
          </span>
          <span className="min-w-0 flex-1">
            <h2 className="font-display text-lg leading-tight font-bold group-hover:text-signal sm:text-xl">
              Test {test.n} · Saturday {day(test.saturday, { year: "numeric" })}
            </h2>
            <span className="text-sm text-ink-400">
              {test.tasks.length ? [must && `${must} required`, stretch && count(stretch, "stretch goal")].filter(Boolean).join(" · ") : "Questions only"}
            </span>
          </span>
          {test.done ? <span className="font-display text-sm font-bold text-signal">Done</span> : <XpChip xp={test.xp} className="text-sm" />}
        </>
      }
    >
      <section>
        <h3 className={label}>Build</h3>
        {test.tasks.length === 0 && (
          <p className="mt-2 text-ink-400">No new features this week. Use the time to finish anything left over from earlier tests.</p>
        )}
        {test.tasks.map((t) => (
          <article key={t.slug} className="mt-8 border-l-2 border-ink-700 pl-4 sm:pl-6">
            <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
              <h4 className="font-display text-xl font-bold">{t.title}</h4>
              {t.must && <MustBadge />}
              <span className={`text-sm font-semibold ${t.must ? "text-gold" : "text-ink-400"}`}>{t.must ? "Required" : "Stretch goal"}</span>
            </div>
            <Markdown h3Level={5}>{t.markdown}</Markdown>
          </article>
        ))}
      </section>

      {test.questions.length > 0 && (
        <section className="mt-12">
          <h3 className={label}>System design</h3>
          <p className="mt-1 text-sm text-ink-400">Answer in writing or out loud, as if in an interview. Topics from earlier weeks come back here.</p>
          <ol className="mt-4 space-y-3">
            {test.questions.map((q, i) => (
              <li key={q.slug} className="flex gap-4 rounded-lg border border-ink-800 bg-ink-900/60 p-4">
                <span aria-hidden className="w-3 shrink-0 font-display text-lg font-bold text-signal">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className="leading-relaxed text-ink-100">{q.question}</p>
                  <Link href={`/chapters/${q.slug}`} className="mt-2 inline-block text-sm font-semibold text-signal underline-offset-2 hover:underline">
                    {q.title} →
                  </Link>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      <MarkDone test={test} />
    </Fold>
  );
}

/** /weekend: the next test, the project brief and every open weekend test, newest first (plan 0006). */
export function WeekendTests() {
  const { data, error } = useSWR<Weekend>(WEEKEND, fetcher);
  if (!data) return error ? <LoadError error={error} /> : <Loading label="Loading weekend tests" />;
  const { next, tests, project } = data;
  const nothingRead = !tests.length && !next.topics;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="rise">
        <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Boss fight · every Saturday</p>
        <h1 className="mt-1 font-display text-4xl font-bold tracking-tight sm:text-5xl">Weekend test</h1>
        <p className="mt-3 text-lg text-ink-300">
          One project that grows with every topic you read. Build it on your own machine, then tick the test here.
        </p>
      </header>

      <div className="panel hatch flex items-center gap-4 rounded-xl p-4 sm:px-6">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-ink-700 bg-ink-900 text-ink-400">
          <Lock className="h-5 w-5" />
        </span>
        <div>
          <p className="font-display text-lg font-bold">
            Next test: Saturday {day(next.saturday)}, {count(next.topics, "topic")} so far
          </p>
          {nothingRead ? (
            <p className="text-sm text-ink-300">
              Backend chapters you read by then become your first test: one feature to build for each.{" "}
              <Link href="/chapters" className="font-semibold text-signal underline underline-offset-2">
                Open the skill map
              </Link>
            </p>
          ) : (
            !tests.length && <p className="text-sm text-ink-300">Your first test opens that day. Read the project brief and set up the project before then.</p>
          )}
        </div>
      </div>

      {project && (
        <Fold
          defaultOpen={!tests.length}
          summary={
            <span className="flex-1">
              <h2 className="font-display text-lg font-bold group-hover:text-signal sm:text-xl">Project brief</h2>
              <span className="text-sm text-ink-400">Goal, domain model, setup and ground rules. The same every week.</span>
            </span>
          }
        >
          <Markdown>{project}</Markdown>
        </Fold>
      )}

      {tests.map((t, i) => (
        <Test key={t.saturday} test={t} newest={i === 0} />
      ))}
    </div>
  );
}
