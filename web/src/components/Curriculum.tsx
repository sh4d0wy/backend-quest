"use client";

import Link from "next/link";
import useSWR from "swr";
import { type ChapterList, type ChapterSummary, fetcher, type Stats } from "./api";
import { LoadError, Loading, Lock, MustBadge, ProgressBar } from "./ui";

function Row({ ch, upNext }: { ch: ChapterSummary; upNext: boolean }) {
  const locked = ch.locked; // wins over every other state, written or not
  const body = (
    <>
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
          ch.read ? "bg-emerald-500 text-zinc-950" : upNext ? "bg-violet-600 text-white" : "bg-zinc-800 text-zinc-400"
        }`}
        aria-label={ch.read ? "Read" : locked ? "Locked" : undefined}
      >
        {ch.read ? "✓" : locked ? <Lock className="h-3.5 w-3.5" /> : ch.order}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{ch.title}</span>
          {ch.must && <MustBadge />}
          {upNext && (
            <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-xs font-bold text-violet-200">
              {ch.available ? "Up next" : "Up next · coming soon"}
            </span>
          )}
          {!ch.available && !upNext && <span className="text-xs text-zinc-500">Not yet available</span>}
          {locked && <span className="text-xs text-zinc-500">Complete the previous chapter to unlock</span>}
        </div>
        {ch.summary && <p className="mt-0.5 truncate text-sm text-zinc-400">{ch.summary}</p>}
      </div>
      {ch.available && (
        <div className="hidden shrink-0 text-right text-xs text-zinc-500 sm:block">
          <div className="font-semibold text-amber-300">+{ch.xp} XP</div>
          <div>
            {ch.readingMinutes} min
            {ch.exercises.total > 0 && ` · ${ch.exercises.solved}/${ch.exercises.total} solved`}
          </div>
        </div>
      )}
    </>
  );
  const cls = "flex items-center gap-3 rounded-lg px-3 py-2.5";
  const upNextCls = "bg-violet-500/10 ring-1 ring-violet-500/50";
  if (locked)
    return (
      <div className={`${cls} cursor-not-allowed border border-dashed border-zinc-700/70 text-zinc-400`} aria-disabled>
        {body}
      </div>
    );
  return ch.available ? (
    <Link
      href={`/chapters/${ch.slug}`}
      className={`${cls} ${upNext ? `${upNextCls} hover:bg-violet-500/20` : "hover:bg-zinc-800/60"}`}
    >
      {body}
    </Link>
  ) : (
    <div className={`${cls} cursor-not-allowed ${upNext ? upNextCls : "opacity-40"}`} aria-disabled>
      {body}
    </div>
  );
}

export function Curriculum() {
  const { data, error } = useSWR<ChapterList>("/api/chapters", fetcher);
  const { data: stats } = useSWR<Stats>("/api/stats", fetcher); // shared with the header; `next` marks "Up next"
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading />;

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold tracking-tight">Curriculum</h1>
      {data.categories.map((cat) => {
        const read = cat.chapters.filter((c) => c.read).length;
        const pct = Math.round((100 * read) / cat.topicCount);
        return (
          <section key={cat.slug} id={cat.slug} className="scroll-mt-20 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="mb-3 px-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xl font-semibold">
                  <span className="mr-2 text-zinc-500">{cat.order}.</span>
                  {cat.title}
                </h2>
                <span className="text-sm text-zinc-400">
                  {read}/{cat.topicCount} read · {cat.mustCount} MUST
                </span>
              </div>
              <div className="mt-2">
                <ProgressBar percent={pct} />
              </div>
            </div>
            <div className="space-y-0.5">
              {cat.chapters.map((ch) => (
                <Row key={ch.slug} ch={ch} upNext={ch.slug === stats?.next?.slug} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
