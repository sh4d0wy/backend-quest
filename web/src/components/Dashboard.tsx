"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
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

export function Dashboard() {
  const { data, error } = useSWR<Stats>("/api/stats", fetcher);
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading />;
  const { streak, must, next } = data;
  const allRead = data.categories.reduce((n, c) => n + c.read, 0);
  const allTopics = data.categories.reduce((n, c) => n + c.topicCount, 0);

  return (
    <div className="space-y-8">
      <section className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="panel panel-ticks rise relative overflow-hidden rounded-xl p-6 sm:p-8">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Quest log</p>
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {next ? "Current quest" : "Every quest cleared"}
          </h1>
          <p className="mt-2 text-ink-400">
            {streak.activeToday
              ? "Streak secured for today. Keep the momentum going."
              : streak.current > 0
                ? `Earn XP today to keep your ${streak.current}-day streak alive.`
                : "Read a chapter or solve an exercise to start a streak."}
          </p>
          <div className="mt-6">
            {next?.available ? (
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
            )}
          </div>
          <p className="mt-4 text-sm text-ink-400">
            {allRead} of {allTopics} chapters cleared ·{" "}
            <Link href="/chapters" className="text-signal underline underline-offset-2">
              open the skill map
            </Link>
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

      <section
        className="panel rise flex flex-wrap items-center gap-6 rounded-xl border-gold/30 p-6"
        style={{ "--i": 5 } as React.CSSProperties}
      >
        <Ring percent={must.percent} size={108} stroke={10} color="var(--gold)" label={`MUST topics: ${must.read} of ${must.total} read`}>
          <span className="font-display text-2xl font-bold text-gold">{must.percent}%</span>
        </Ring>
        <div className="min-w-0 flex-1">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-gold uppercase">★ Interview essentials</p>
          <h2 className="mt-1 font-display text-2xl font-bold">MUST topics</h2>
          <p className="mt-1 text-ink-400">
            {must.read} of {must.total} read. These come up most often in backend interviews.
          </p>
        </div>
      </section>

      <section>
        <h2 className="mb-4 font-display text-xl font-bold tracking-tight">Zones</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.categories.map((c, i) => (
            <Link
              key={c.slug}
              href={`/chapters#${c.slug}`}
              className={`panel rise group flex items-center gap-4 rounded-xl p-4 transition-colors hover:border-ink-500 ${c.percent === 100 ? "panel-ticks" : ""}`}
              style={{ "--i": 6 + i } as React.CSSProperties}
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
      </section>
    </div>
  );
}
