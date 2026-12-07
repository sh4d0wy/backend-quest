"use client";

import Link from "next/link";
import { useEffect } from "react";
import useSWR from "swr";
import { type ChapterList, type ChapterSummary, fetcher, type Stats } from "./api";
import { Check, LoadError, Loading, Lock, MustBadge, Ring, XpChip } from "./ui";

// Frontier slug seen on the previous visit to the map (survives client navigation): a change means "just unlocked".
let seenNext: string | null | undefined;

function Node({ ch, upNext, fresh }: { ch: ChapterSummary; upNext: boolean; fresh: boolean }) {
  const base = "relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-lg border-2 font-display text-sm font-bold transition-transform";
  if (ch.read)
    return (
      <span className={`${base} border-signal bg-signal text-void shadow-[0_0_12px_color-mix(in_srgb,var(--signal)_45%,transparent)]`}>
        <Check className="h-5 w-5" />
        <span className="sr-only">Read. </span>
      </span>
    );
  if (ch.locked)
    return (
      <span className={`${base} hatch border-ink-700 bg-ink-900 text-ink-500`}>
        <Lock className="h-4 w-4" />
        <span className="sr-only">Locked. </span>
      </span>
    );
  if (upNext)
    return (
      <span className={`${base} border-signal bg-ink-900 text-signal ${fresh ? "unlock-node" : "beacon"}`}>
        {ch.order}
        <span className="sr-only">Up next. </span>
      </span>
    );
  return <span className={`${base} border-ink-700 bg-ink-900 text-ink-400`}>{ch.order}</span>;
}

function Row({ ch, upNext, fresh }: { ch: ChapterSummary; upNext: boolean; fresh: boolean }) {
  const locked = ch.locked; // wins over every other state, written or not
  const body = (
    <>
      <Node ch={ch} upNext={upNext} fresh={fresh} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={`font-medium ${locked ? "text-ink-400" : "text-ink-100"}`}>{ch.title}</span>
          {ch.must && <MustBadge />}
          {upNext && (
            <span className="rounded-sm bg-signal px-1.5 py-px font-display text-[0.7rem] font-bold tracking-widest text-void uppercase">
              {ch.available ? "Up next" : "Up next · coming soon"}
            </span>
          )}
          {!ch.available && !upNext && <span className="text-xs text-ink-400">Not yet available</span>}
        </div>
        {ch.summary && !locked && <p className="mt-0.5 truncate text-sm text-ink-400">{ch.summary}</p>}
      </div>
      {ch.available && !locked && (
        <div className="hidden shrink-0 flex-col items-end gap-1 text-xs text-ink-400 sm:flex">
          <XpChip xp={ch.xp} className={ch.read ? "opacity-60" : ""} />
          <div className="flex items-center gap-2">
            {ch.readingMinutes} min
            {ch.exercises.total > 0 && (
              <span className="flex items-center gap-0.5" title={`${ch.exercises.solved}/${ch.exercises.total} exercises solved`}>
                {Array.from({ length: ch.exercises.total }, (_, i) => (
                  <span key={i} className={`h-2 w-2 rotate-45 ${i < ch.exercises.solved ? "bg-signal" : "border border-ink-500"}`} />
                ))}
                <span className="sr-only">
                  {ch.exercises.solved} of {ch.exercises.total} exercises solved
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </>
  );
  const cls = "flex items-center gap-4 rounded-lg py-2 pr-3 pl-0 transition-colors";
  if (locked)
    return (
      <div role="link" aria-disabled="true" title="Complete the previous chapter to unlock" className={`${cls} cursor-not-allowed`}>
        {body}
      </div>
    );
  if (!ch.available)
    return (
      <div role="link" aria-disabled="true" className={`${cls} cursor-not-allowed ${upNext ? "bg-signal/5" : "opacity-50"}`}>
        {body}
      </div>
    );
  return (
    <Link
      href={`/chapters/${ch.slug}`}
      className={`${cls} group ${upNext ? `bg-signal/5 hover:bg-signal/10 ${fresh ? "unlock-card" : ""}` : "hover:bg-ink-850"}`}
    >
      {body}
    </Link>
  );
}

export function Curriculum() {
  const { data, error } = useSWR<ChapterList>("/api/chapters", fetcher);
  const { data: stats } = useSWR<Stats>("/api/stats", fetcher); // shared with the header; `next` marks "Up next"
  const nextSlug = stats ? (stats.next?.slug ?? null) : undefined;
  const fresh = nextSlug && seenNext !== undefined && seenNext !== nextSlug ? nextSlug : undefined;
  useEffect(() => {
    if (nextSlug !== undefined && data) seenNext = nextSlug;
  }, [nextSlug, data]);

  if (error) return <LoadError error={error} />;
  if (!data) return <Loading />;

  const all = data.categories.flatMap((c) => c.chapters);
  const readCount = all.filter((c) => c.read).length;

  return (
    <div className="space-y-10">
      <header className="rise flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Skill map</p>
          <h1 className="mt-1 font-display text-4xl font-bold tracking-tight">The backend path</h1>
          <p className="mt-2 max-w-xl text-ink-400">
            {readCount} of {all.length} nodes cleared. Each chapter unlocks the next, in order.
          </p>
        </div>
        {stats?.next && (
          <a
            href="#up-next"
            className="rounded-md border border-signal/40 px-4 py-2 font-display text-sm font-semibold text-signal transition-colors hover:bg-signal/10"
          >
            Jump to current quest ↓
          </a>
        )}
      </header>

      {data.categories.map((cat, ci) => {
        const read = cat.chapters.filter((c) => c.read).length;
        const pct = (100 * read) / cat.topicCount;
        const sealed = cat.chapters.every((c) => c.locked);
        return (
          <section
            key={cat.slug}
            id={cat.slug}
            aria-labelledby={`${cat.slug}-title`}
            className={`panel rise scroll-mt-20 rounded-xl p-4 sm:p-6 ${pct === 100 ? "panel-ticks" : ""}`}
            style={{ "--i": ci } as React.CSSProperties}
          >
            <div className="mb-4 flex items-center gap-4">
              <Ring percent={pct} size={60} label={`${cat.title}: ${read} of ${cat.topicCount} read`}>
                <span className="font-display text-sm font-bold text-ink-100">{String(cat.order).padStart(2, "0")}</span>
              </Ring>
              <div className="min-w-0 flex-1">
                <p className="font-display text-xs font-bold tracking-[0.25em] text-ink-400 uppercase">
                  Zone {cat.order}
                  {sealed && " · sealed"}
                </p>
                <h2 id={`${cat.slug}-title`} className="font-display text-xl font-bold tracking-tight sm:text-2xl">
                  {cat.title}
                </h2>
              </div>
              <div className="shrink-0 text-right text-sm text-ink-400">
                <div className="font-display text-lg font-bold text-ink-100">
                  {read}
                  <span className="text-ink-400">/{cat.topicCount}</span>
                </div>
                <div className="text-gold">★ {cat.mustCount} must</div>
              </div>
            </div>
            <ol className="relative">
              {cat.chapters.map((ch, i) => {
                const upNext = ch.slug === stats?.next?.slug;
                const last = i === cat.chapters.length - 1;
                return (
                  <li key={ch.slug} id={upNext ? "up-next" : undefined} className="relative scroll-mt-32">
                    {/* trail segment from this node to the next one; lit once this node is cleared */}
                    {!last && (
                      <span
                        aria-hidden
                        className={`absolute top-1/2 left-5 h-full -translate-x-1/2 ${ch.read ? "w-0.5 bg-signal" : "border-l-2 border-dashed border-ink-700"}`}
                      />
                    )}
                    <Row ch={ch} upNext={upNext} fresh={ch.slug === fresh} />
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
