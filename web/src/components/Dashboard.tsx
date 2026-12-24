"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher, skillMapHref, type Stats, type SubjectStats } from "./api";
import { LeetCodePanel } from "./leetcode";
import { PlanCalendar } from "./PlanCalendar";
import { Bolt, CountUp, Flame, LoadError, Loading, Lock, Ring } from "./ui";

const pct = (n: number, of: number) => (of ? (100 * n) / of : 0);

function Stat({ i, label, children, sub }: { i: number; label: string; children: React.ReactNode; sub?: string }) {
  return (
    <div className="panel rise rounded-xl p-5" style={{ "--i": i } as React.CSSProperties}>
      <div className="font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase">{label}</div>
      <div className="mt-2 flex items-center gap-3">{children}</div>
      {sub && <div className="mt-1 text-sm text-ink-400">{sub}</div>}
    </div>
  );
}

function Continue({ next }: { next: SubjectStats["next"] }) {
  return next?.available ? (
    <Link
      href={`/chapters/${next.slug}`}
      className="group flex items-center justify-between gap-4 rounded-lg border border-signal/50 bg-signal/10 p-4 transition-colors hover:bg-signal/15"
    >
      <span className="min-w-0">
        <span className="block text-xs font-semibold tracking-wide text-signal uppercase">Continue learning</span>
        <span className="block truncate font-display text-xl font-bold text-ink-100">{next.title}</span>
      </span>
      <span
        aria-hidden
        className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-signal text-xl font-bold text-void transition-transform group-hover:translate-x-1"
      >
        →
      </span>
    </Link>
  ) : (
    <div className="hatch flex items-center gap-4 rounded-lg border border-ink-700 p-4">
      <span role="link" aria-disabled="true" className="flex min-w-0 flex-1 cursor-not-allowed flex-col">
        <span className="text-xs font-semibold tracking-wide text-ink-400 uppercase">Continue learning</span>
        <span className="font-display text-lg font-bold text-ink-300">
          {next ? `Next chapter coming soon: ${next.title}` : "All chapters done. Nice work."}
        </span>
      </span>
      {next && <Lock className="h-5 w-5 shrink-0 text-ink-500" />}
    </div>
  );
}

function SubjectBlock({ s, data, i }: { s: SubjectStats; data: Stats; i: number }) {
  const cats = data.categories.filter((c) => c.subject === s.slug);
  const { problems } = data;
  return (
    <section
      aria-labelledby={`subj-${s.slug}`}
      className={`panel rise space-y-6 rounded-xl p-6 sm:p-8 ${s.percent === 100 ? "panel-ticks" : ""}`}
      style={{ "--i": i } as React.CSSProperties}
    >
      <div className="flex flex-wrap items-center gap-6">
        <Ring percent={s.percent} size={96} stroke={9} label={`${s.title}: ${s.read} of ${s.topicCount} chapters read`}>
          <span className="font-display text-xl font-bold text-signal">{s.percent}%</span>
        </Ring>
        {/* min-w-40: a long title ("AI Engineering") wraps below the ring on phones instead of overflowing */}
        <div className="min-w-40 flex-1">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Subject</p>
          <h2 id={`subj-${s.slug}`} className="scroll-mt-24 font-display text-3xl font-bold tracking-tight">
            {s.title}
          </h2>
          <p className="mt-1 text-sm text-ink-400">
            {s.read} of {s.topicCount} chapters cleared ·{" "}
            <Link href={skillMapHref(s.slug)} className="text-signal underline underline-offset-2">
              open the skill map
            </Link>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Ring percent={s.must.percent} size={64} stroke={6} color="var(--gold)" label={`${s.title} MUST topics: ${s.must.read} of ${s.must.total} read`}>
            <span className="font-display text-sm font-bold text-gold">{s.must.percent}%</span>
          </Ring>
          <div className="text-sm">
            <div className="font-display text-xs font-bold tracking-[0.2em] text-gold uppercase">★ Must</div>
            <div className="text-ink-400">
              {s.must.read}/{s.must.total} read
            </div>
          </div>
        </div>
      </div>

      <Continue next={s.next} />

      {s.slug === "dsa" && (
        <div className="grid gap-4 lg:grid-cols-[auto_auto_1fr]">
          <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-4">
            <div className="font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase">Problems</div>
            <div className="mt-1 font-display text-2xl font-bold text-signal">
              {problems.done}
              <span className="text-ink-400">/{problems.total}</span>
            </div>
          </div>
          <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-4">
            <div className="font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase" title="NeetCode 150">
              NC150
            </div>
            <div className="mt-1 font-display text-2xl font-bold text-gold">
              {problems.neetcode150.done}
              <span className="text-ink-400">/{problems.neetcode150.total}</span>
            </div>
          </div>
          <LeetCodePanel />
        </div>
      )}

      <div>
        <h3 className="mb-3 font-display text-lg font-bold tracking-tight">Zones</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {cats.map((c) => (
            <Link
              key={c.slug}
              href={skillMapHref(s.slug, c.slug)}
              className={`group flex items-center gap-4 rounded-xl border border-ink-800 bg-ink-900/60 p-4 transition-colors hover:border-ink-500 ${c.percent === 100 ? "border-signal/40" : ""}`}
            >
              <Ring percent={c.percent} size={52} stroke={5} label={`${c.title}: ${c.read} of ${c.topicCount} read`}>
                <span className="font-display text-xs font-bold text-ink-300">{c.percent}%</span>
              </Ring>
              <span className="min-w-0">
                <span className="block font-medium text-ink-100 group-hover:text-signal">{c.title}</span>
                <span className="text-sm text-ink-400">
                  {c.read}/{c.topicCount} cleared
                </span>
              </span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Dashboard() {
  const { data, error } = useSWR<Stats>("/api/stats", fetcher);
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading />;
  const { streak } = data;
  const allRead = data.subjects.reduce((n, s) => n + s.read, 0);
  const allTopics = data.subjects.reduce((n, s) => n + s.topicCount, 0);
  const done = data.subjects.every((s) => !s.next);

  return (
    <div className="space-y-8">
      <PlanCalendar />
      <section className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="panel panel-ticks rise relative overflow-hidden rounded-xl p-6 sm:p-8">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Quest log</p>
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">{done ? "Every quest cleared" : "Current quests"}</h1>
          <p className="mt-2 text-ink-400">
            {streak.activeToday
              ? "Streak secured for today. Keep the momentum going."
              : streak.current > 0
                ? `Earn XP today to keep your ${streak.current}-day streak alive.`
                : "Read a chapter, solve an exercise or tick a problem to start a streak."}
          </p>
          <ul className="mt-6 space-y-2">
            {data.subjects.map((s) => (
              <li key={s.slug}>
                <a href={`#subj-${s.slug}`} className="flex items-center gap-3 text-sm text-ink-300 hover:text-signal">
                  <span className="w-20 font-display font-bold text-ink-100">{s.title}</span>
                  <span className="truncate">{s.next ? s.next.title : "All chapters done"}</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-ink-400">
            {allRead} of {allTopics} chapters cleared across all subjects
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <Stat i={1} label="Total XP">
            <Bolt className="h-7 w-7 text-gold" />
            <CountUp value={data.xp} from={0} className="font-display text-3xl font-bold text-gold" />
          </Stat>
          <Stat i={2} label="Streak" sub={`day${streak.current === 1 ? "" : "s"} · ${streak.timeZone}`}>
            <span className={streak.activeToday ? "flame-live text-ember" : "text-ink-500"}>
              <Flame className="h-7 w-7" />
            </span>
            <span className={`font-display text-3xl font-bold ${streak.activeToday ? "text-ember" : "text-ink-300"}`}>{streak.current}</span>
          </Stat>
          <Stat i={3} label="Best streak" sub={`day${streak.longest === 1 ? "" : "s"}`}>
            <span className="font-display text-3xl font-bold">{streak.longest}</span>
          </Stat>
          <Stat i={4} label="Solved" sub={`of ${data.exercises.available} exercises`}>
            <Ring percent={pct(data.exercises.solved, data.exercises.available)} size={40} stroke={5} label="Exercises solved">
              <span className="sr-only">{data.exercises.solved}</span>
            </Ring>
            <span className="font-display text-3xl font-bold text-signal">{data.exercises.solved}</span>
          </Stat>
        </div>
      </section>

      {data.subjects.map((s, i) => (
        <SubjectBlock key={s.slug} s={s} data={data} i={5 + i} />
      ))}
    </div>
  );
}
