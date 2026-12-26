"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { type ChapterDetail, type ChapterList, fetcher, postJson, skillMapHref, type Stats, type SubjectStats } from "./api";
import { Markdown } from "./Markdown";
import { ProblemRow } from "./Problems";
import { Bolt, Check, DifficultyBadge, LoadError, Loading, MustBadge, XpChip } from "./ui";

export function ChapterView({ slug }: { slug: string }) {
  const key = `/api/chapters/${encodeURIComponent(slug)}`;
  const { data, error } = useSWR<ChapterDetail>(key, fetcher);
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  const [gained, setGained] = useState<number | null>(null);
  const { data: list } = useSWR<ChapterList>("/api/chapters", fetcher); // category title for the problem book link
  const [next, setNext] = useState<SubjectStats["next"]>(null);
  const [markError, setMarkError] = useState<string>();

  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading chapter" />;
  const subject = data.subject;

  async function markRead() {
    setBusy(true);
    setMarkError(undefined);
    try {
      const r = await postJson<{ readAt: string; xpAwarded: number }>(`${key}/read`);
      setGained(r.xpAwarded);
      const [, stats] = await Promise.all([mutate(key), mutate<Stats>("/api/stats"), mutate("/api/chapters"), mutate("/api/plan"), mutate("/api/weekend"), mutate("/api/weekend/dsa")]);
      setNext(stats?.subjects.find((s) => s.slug === subject)?.next ?? null);
    } catch (e) {
      setMarkError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const readButton = data.readAt ? (
    <div
      className={`panel relative flex w-full items-center gap-4 overflow-hidden rounded-xl border-signal/40 p-5 ${gained ? "stamp" : ""}`}
      role="status"
    >
      {gained ? <span className="ac-rays" aria-hidden /> : null}
      <span className="relative grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-signal text-void">
        <Check className="h-6 w-6" />
      </span>
      <div className="relative flex-1">
        <p className="font-display text-xl font-bold text-signal">{gained ? "Chapter cleared" : "Completed"}</p>
        <p className="text-sm text-ink-400">
          {gained ? "Progress saved. The next node on the map is open." : `on ${new Date(data.readAt).toLocaleDateString()}`}
        </p>
      </div>
      {gained ? (
        <span className="stamp relative flex items-center gap-1 rounded-md bg-gold px-3 py-1.5 font-display text-lg font-bold text-void [animation-delay:200ms]">
          <Bolt /> +{gained} XP
        </span>
      ) : null}
    </div>
  ) : (
    <button
      onClick={markRead}
      disabled={busy}
      className="group flex w-full items-center justify-between gap-4 rounded-xl bg-signal px-6 py-4 font-display text-lg font-bold text-void shadow-[0_0_24px_color-mix(in_srgb,var(--signal)_30%,transparent)] transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60 sm:w-auto"
    >
      {busy ? "Saving..." : "Mark as read"}
      <span className="flex items-center gap-1 rounded-md bg-void/90 px-2 py-0.5 text-base text-gold">
        <Bolt /> +{data.xp} XP
      </span>
    </button>
  );

  return (
    <article className="mx-auto max-w-[46rem]">
      <div aria-hidden className="reading-progress fixed inset-x-0 top-0 z-30 h-0.5 bg-signal shadow-[0_0_8px_var(--signal)]" />
      <Link href={skillMapHref(data.subject, data.category)} className="text-sm text-ink-400 transition-colors hover:text-signal">
        ← Skill map
      </Link>
      <header className="rise mt-4 mb-10 border-b border-ink-800 pb-8">
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-ink-400">
          <span className="font-display font-bold tracking-[0.2em] text-signal uppercase">Chapter {data.order}</span>
          {data.must && <MustBadge />}
          <span>{data.readingMinutes} min read</span>
          <XpChip xp={data.xp} className="text-sm" />
          {data.readAt && (
            <span className="flex items-center gap-1 text-signal">
              <Check className="h-3.5 w-3.5" /> Cleared
            </span>
          )}
        </div>
        <h1 className="font-display text-4xl leading-tight font-bold tracking-tight text-balance sm:text-5xl">{data.title}</h1>
        <p className="mt-4 text-xl leading-relaxed text-ink-300">{data.summary}</p>
      </header>

      <Markdown>{data.markdown}</Markdown>

      {data.problems.length > 0 && (
        <section className="mt-14" aria-labelledby="practice-problems">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Drills · on LeetCode</p>
          <h2 id="practice-problems" className="mb-1 font-display text-2xl font-bold">
            Practice problems
          </h2>
          <p className="mb-4 text-sm text-ink-400">
            {data.problems.filter((p) => p.done).length} of {data.problems.length} done. Solve each on LeetCode, then tick it here.
          </p>
          <ul className="space-y-2">
            {data.problems.map((p) => (
              <ProblemRow key={p.slug} p={p} />
            ))}
          </ul>
          <Link href={`/problems/${data.category}`} className="mt-4 inline-block text-sm font-semibold text-signal underline-offset-2 hover:underline">
            All {list?.categories.find((c) => c.slug === data.category)?.title ?? "zone"} problems →
          </Link>
        </section>
      )}

      {data.exercises.length > 0 && (
        <section className="mt-14">
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Side quests</p>
          <h2 className="mb-4 font-display text-2xl font-bold">Practice</h2>
          <div className="space-y-2">
            {data.exercises.map((ex) => (
              <Link
                key={ex.slug}
                href={`/exercises/${ex.slug}`}
                className="panel group flex items-center gap-4 rounded-xl px-4 py-3.5 transition-colors hover:border-signal/50"
              >
                <span
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-md border-2 ${ex.solved ? "border-signal bg-signal text-void" : "border-ink-700 text-ink-500"}`}
                >
                  {ex.solved ? <Check /> : "{}"}
                  <span className="sr-only">{ex.solved ? "Solved" : "Not solved"}</span>
                </span>
                <span className="flex-1 font-medium group-hover:text-signal">{ex.title}</span>
                <DifficultyBadge difficulty={ex.difficulty} />
                <XpChip xp={ex.xp} className="text-sm" />
              </Link>
            ))}
          </div>
        </section>
      )}

      <footer className="mt-14 flex flex-col items-start gap-3 border-t border-ink-800 pt-8">
        {readButton}
        {next?.available && (
          <Link
            href={`/chapters/${next.slug}`}
            className="stamp group flex w-full items-center justify-between gap-4 rounded-xl border border-signal/50 bg-signal/10 p-4 transition-colors [animation-delay:450ms] hover:bg-signal/15"
          >
            <span className="min-w-0">
              <span className="block text-xs font-semibold tracking-wide text-signal uppercase">Unlocked · next chapter</span>
              <span className="block truncate font-display text-lg font-bold">{next.title}</span>
            </span>
            <span aria-hidden className="text-2xl text-signal transition-transform group-hover:translate-x-1">
              →
            </span>
          </Link>
        )}
        {next && !next.available && <p className="text-sm text-ink-400">Next chapter coming soon: {next.title}</p>}
        {markError && (
          <p role="alert" className="text-sm text-danger">
            {markError}
          </p>
        )}
      </footer>
    </article>
  );
}
