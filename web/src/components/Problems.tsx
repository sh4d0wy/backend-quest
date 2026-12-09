"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { type ApiError, fetcher, type Problem, type ProblemBook, putJson, skillMapHref } from "./api";
import { refreshProgress, useLeetCodeAutoSync } from "./leetcode";
import { Check, DifficultyBadge, ExternalLink, LoadError, Loading, Lock, Ring, XpChip } from "./ui";

export function Nc150Badge() {
  return (
    <span
      title="Part of the NeetCode 150 list"
      className="rounded-sm border border-signal/40 bg-signal/10 px-1.5 py-px font-display text-[0.7rem] font-bold tracking-widest text-signal uppercase"
    >
      NC150
    </span>
  );
}

/** One LeetCode problem: done checkbox (optimistic PUT), external title link, difficulty, NC150, XP. */
export function ProblemRow({ p, locked = false }: { p: Problem; locked?: boolean }) {
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const [gained, setGained] = useState(0);
  const [msg, setMsg] = useState<string>();
  const done = optimistic ?? p.done;

  async function toggle(next: boolean) {
    if (optimistic !== null) return; // a save is in flight; not `disabled`, which would drop keyboard focus
    setOptimistic(next);
    setMsg(undefined);
    try {
      const r = await putJson<{ done: boolean; xpAwarded: number }>(`/api/problems/${encodeURIComponent(p.slug)}/done`, { done: next });
      if (r.xpAwarded > 0) setGained(r.xpAwarded);
      await refreshProgress();
    } catch (e) {
      setMsg((e as ApiError).code === "locked" ? "Locked: finish the previous chapter first, then tick this one." : `Could not save: ${(e as Error).message}`);
    } finally {
      setOptimistic(null); // fresh server data (or the old value on error) takes over
    }
  }

  return (
    <li className={`panel flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-4 py-3 ${locked ? "hatch opacity-70" : ""}`}>
      <label className={`grid shrink-0 place-items-center ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <input
          type="checkbox"
          className="peer sr-only"
          checked={done}
          disabled={locked}
          aria-busy={optimistic !== null}
          onChange={(e) => toggle(e.target.checked)}
        />
        <span className="sr-only">
          Mark {p.title} done{locked ? " (locked)" : ""}
        </span>
        <span
          aria-hidden
          className={`grid h-8 w-8 place-items-center rounded-md border-2 transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal ${
            done ? "border-signal bg-signal text-void" : locked ? "border-ink-700 bg-ink-900 text-ink-500" : "border-ink-500 text-transparent hover:border-signal"
          }`}
        >
          {done ? <Check /> : locked ? <Lock className="h-3.5 w-3.5" /> : null}
        </span>
      </label>
      <a
        href={p.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`group flex min-w-0 flex-1 items-center gap-1.5 font-medium transition-colors hover:text-signal ${done ? "text-ink-300" : "text-ink-100"}`}
      >
        <span className="truncate">{p.title}</span>
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-ink-500 group-hover:text-signal" />
        <span className="sr-only">(opens LeetCode in a new tab)</span>
      </a>
      <span className="flex items-center gap-2">
        {p.neetcode150 && <Nc150Badge />}
        <DifficultyBadge difficulty={p.difficulty} />
        {gained ? (
          <span className="stamp rounded-md bg-gold px-1.5 py-px font-display text-sm font-bold text-void">+{gained} XP</span>
        ) : (
          <XpChip xp={p.xp} className={`text-sm ${done ? "opacity-50" : ""}`} />
        )}
      </span>
      {msg && (
        <p role="alert" className="basis-full pl-12 text-sm text-warn">
          {msg}
        </p>
      )}
    </li>
  );
}

/** `/problems/<category-slug>`: every problem of a category, grouped by chapter. */
export function ProblemBookView({ slug }: { slug: string }) {
  const { data, error } = useSWR<ProblemBook>(`/api/categories/${encodeURIComponent(slug)}/problems`, fetcher);
  useLeetCodeAutoSync();
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading problem book" />;

  const all = data.chapters.flatMap((c) => c.problems);
  const done = all.filter((p) => p.done).length;

  return (
    <div className="mx-auto max-w-[52rem] space-y-8">
      <Link href={skillMapHref(data.category.subject, data.category.slug)} className="text-sm text-ink-400 transition-colors hover:text-signal">
        ← Skill map
      </Link>
      <header className="rise flex flex-wrap items-center gap-5">
        <Ring percent={all.length ? (100 * done) / all.length : 0} size={84} stroke={8} label={`${done} of ${all.length} problems done`}>
          <span className="font-display text-lg font-bold">
            {done}
            <span className="text-ink-400">/{all.length}</span>
          </span>
        </Ring>
        <div className="min-w-0 flex-1">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Problem book</p>
          <h1 className="mt-1 font-display text-4xl font-bold tracking-tight">{data.category.title}</h1>
          <p className="mt-1 text-ink-400">
            {done} of {all.length} solved. Problems open on LeetCode; tick them here when accepted.
          </p>
        </div>
      </header>

      {data.chapters.map((ch, i) => (
        <section key={ch.slug} aria-labelledby={`pb-${ch.slug}`} className="rise" style={{ "--i": i + 1 } as React.CSSProperties}>
          <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id={`pb-${ch.slug}`} className="font-display text-xl font-bold tracking-tight">
              {ch.available && !ch.locked ? (
                <Link href={`/chapters/${ch.slug}`} className="hover:text-signal">
                  {ch.title}
                </Link>
              ) : (
                <span className={ch.locked ? "text-ink-400" : undefined}>{ch.title}</span>
              )}
            </h2>
            <span className="text-sm text-ink-400">
              {ch.problems.filter((p) => p.done).length}/{ch.problems.length}
            </span>
            {ch.locked ? (
              <span className="flex items-center gap-1 text-sm text-ink-400">
                <Lock className="h-3.5 w-3.5" /> Unlocks when you reach {ch.title} on the skill map
              </span>
            ) : (
              !ch.available && <span className="text-sm text-ink-400">Chapter coming soon</span>
            )}
          </div>
          <ul className="space-y-2">
            {ch.problems.map((p) => (
              <ProblemRow key={p.slug} p={p} locked={ch.locked} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
