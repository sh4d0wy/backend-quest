"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { Bolt, Flame, LoadError, Loading, ProgressBar } from "./ui";

function Tile({ label, value, sub, accent }: { label: string; value: React.ReactNode; sub?: string; accent: string }) {
  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</div>
      <div className={`mt-2 flex items-center gap-2 text-3xl font-bold ${accent}`}>{value}</div>
      {sub && <div className="mt-1 text-sm text-zinc-500">{sub}</div>}
    </div>
  );
}

export function Dashboard() {
  const { data, error } = useSWR<Stats>("/api/stats", fetcher);
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading />;
  const { streak, must } = data;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Your progress</h1>
          <p className="mt-1 text-zinc-400">
            {streak.activeToday
              ? "Streak secured for today. Keep the momentum going."
              : streak.current > 0
                ? `Earn XP today to keep your ${streak.current}-day streak alive.`
                : "Read a chapter or solve an exercise to start a streak."}
          </p>
        </div>
        {data.next?.available ? (
          <Link
            href={`/chapters/${data.next.slug}`}
            className="rounded-lg bg-violet-600 px-4 py-2 font-semibold text-white hover:bg-violet-500"
            title={data.next.title}
          >
            Continue learning: {data.next.title} →
          </Link>
        ) : (
          <div className="text-right">
            <span className="inline-block cursor-not-allowed rounded-lg bg-zinc-800 px-4 py-2 font-semibold text-zinc-500" aria-disabled>
              Continue learning
            </span>
            <p className="mt-1 text-sm text-zinc-500">
              {data.next ? `Next chapter coming soon: ${data.next.title}` : "All chapters done. Nice work."}
            </p>
          </div>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Total XP" value={<><Bolt className="h-7 w-7" />{data.xp}</>} accent="text-amber-300" />
        <Tile
          label="Current streak"
          value={<><Flame className="h-7 w-7" />{streak.current}</>}
          sub={`day${streak.current === 1 ? "" : "s"} (${streak.timeZone})`}
          accent={streak.activeToday ? "text-orange-400" : "text-zinc-400"}
        />
        <Tile label="Longest streak" value={streak.longest} sub={`day${streak.longest === 1 ? "" : "s"}`} accent="text-zinc-100" />
        <Tile label="Exercises solved" value={data.exercises.solved} sub={`of ${data.exercises.available} available`} accent="text-emerald-400" />
      </div>

      <section className="rounded-2xl border border-amber-400/30 bg-amber-400/5 p-5">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="font-semibold text-amber-200">★ MUST topics (interview essentials)</h2>
          <span className="text-sm text-zinc-400">
            {must.read} / {must.total} · {must.percent}%
          </span>
        </div>
        <ProgressBar percent={must.percent} className="bg-amber-400" />
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">By category</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {data.categories.map((c) => (
            <Link key={c.slug} href={`/chapters#${c.slug}`} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 hover:border-zinc-700">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <span className="font-medium">{c.title}</span>
                <span className="shrink-0 text-sm text-zinc-400">
                  {c.read}/{c.topicCount} · {c.percent}%
                </span>
              </div>
              <ProgressBar percent={c.percent} className={c.percent === 100 ? "bg-emerald-500" : "bg-violet-500"} />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
