"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { type ChapterDetail, fetcher, postJson, type Stats } from "./api";
import { Markdown } from "./Markdown";
import { Bolt, DifficultyBadge, LoadError, Loading, MustBadge } from "./ui";

export function ChapterView({ slug }: { slug: string }) {
  const key = `/api/chapters/${encodeURIComponent(slug)}`;
  const { data, error } = useSWR<ChapterDetail>(key, fetcher);
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  const [gained, setGained] = useState<number | null>(null);
  const [next, setNext] = useState<Stats["next"]>(null);
  const [markError, setMarkError] = useState<string>();

  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading chapter" />;

  async function markRead() {
    setBusy(true);
    setMarkError(undefined);
    try {
      const r = await postJson<{ readAt: string; xpAwarded: number }>(`${key}/read`);
      setGained(r.xpAwarded);
      const [, stats] = await Promise.all([mutate(key), mutate<Stats>("/api/stats"), mutate("/api/chapters")]);
      setNext(stats?.next ?? null);
    } catch (e) {
      setMarkError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const readButton =
    data.readAt ? (
      <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-emerald-300">
        <span className="font-semibold">✓ Completed</span>
        {gained ? (
          <span className="flex items-center gap-1 font-bold text-amber-300">
            <Bolt /> +{gained} XP
          </span>
        ) : (
          <span className="text-sm text-emerald-400/70">on {new Date(data.readAt).toLocaleDateString()}</span>
        )}
      </div>
    ) : (
      <button
        onClick={markRead}
        disabled={busy}
        className="flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-3 font-semibold text-white hover:bg-violet-500 disabled:opacity-60"
      >
        {busy ? "Saving..." : "Mark as read"}
        <span className="flex items-center gap-0.5 text-amber-300">
          <Bolt /> +{data.xp} XP
        </span>
      </button>
    );

  return (
    <article className="mx-auto max-w-3xl">
      <Link href={`/chapters#${data.category}`} className="text-sm text-zinc-500 hover:text-zinc-300">
        ← Curriculum
      </Link>
      <header className="mt-3 mb-8">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-zinc-500">
          {data.must && <MustBadge />}
          <span>{data.readingMinutes} min read</span>
          <span>·</span>
          <span className="text-amber-300">+{data.xp} XP</span>
        </div>
        <h1 className="text-4xl font-bold tracking-tight">{data.title}</h1>
        <p className="mt-3 text-lg text-zinc-400">{data.summary}</p>
      </header>

      <Markdown>{data.markdown}</Markdown>

      {data.exercises.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-3 text-xl font-bold">Practice</h2>
          <div className="space-y-2">
            {data.exercises.map((ex) => (
              <Link
                key={ex.slug}
                href={`/exercises/${ex.slug}`}
                className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 hover:border-violet-500/50"
              >
                <span className={ex.solved ? "text-emerald-400" : "text-zinc-600"}>{ex.solved ? "✓" : "○"}</span>
                <span className="flex-1 font-medium">{ex.title}</span>
                <DifficultyBadge difficulty={ex.difficulty} />
                <span className="text-sm font-semibold text-amber-300">+{ex.xp} XP</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <footer className="mt-12 flex flex-col items-start gap-2 border-t border-zinc-800 pt-6">
        {readButton}
        {next?.available && (
          <Link
            href={`/chapters/${next.slug}`}
            className="mt-2 rounded-xl bg-violet-600 px-5 py-3 font-semibold text-white hover:bg-violet-500"
          >
            Next chapter: {next.title} →
          </Link>
        )}
        {next && !next.available && <p className="mt-2 text-sm text-zinc-400">Next chapter coming soon: {next.title}</p>}
        {markError && <p role="alert" className="text-sm text-rose-300">{markError}</p>}
      </footer>
    </article>
  );
}
