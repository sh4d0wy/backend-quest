"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { type ChapterList, type ChapterSummary, fetcher } from "./api";
import { Check, LoadError, Loading, Lock, MustBadge } from "./ui";

type Category = ChapterList["categories"][number];
type Entry = { ch: ChapterSummary; category: Category };

const CHAPTER_HREF = /^\/chapters\/([a-z0-9-]+)\/?(?:[?#].*)?$/;
/** Topic slug of an in-app chapter link, or undefined. */
export const chapterSlug = (href: string) => CHAPTER_HREF.exec(href)?.[1];

// `definition` may be missing at runtime until backend ships it, so `??` treats undefined like null.
const definition = (ch: ChapterSummary) => ch.definition ?? ch.summary ?? "Definition coming soon.";

const STATUS = {
  read: { label: "Read", line: "Cleared. You have read this chapter.", cls: "border-signal/40 bg-signal/10 text-signal" },
  next: { label: "Up next", line: "Up next. This is your current quest.", cls: "border-signal bg-signal text-void" },
  locked: { label: "Locked", line: "Locked. Unlocks in course order.", cls: "hatch border-ink-700 text-ink-400" },
  soon: { label: "Coming soon", line: "Coming soon. This chapter is not written yet.", cls: "border-ink-700 text-ink-400" },
};
// Same precedence as the skill map (D21): read, then locked, then the open frontier (written or not).
const statusOf = (ch: ChapterSummary) => STATUS[ch.read ? "read" : ch.locked ? "locked" : ch.available ? "next" : "soon"];

function StatusChip({ ch }: { ch: ChapterSummary }) {
  const s = statusOf(ch);
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-sm border px-1.5 py-px font-display text-[0.7rem] font-bold tracking-widest uppercase ${s.cls}`}>
      {ch.read && <Check className="h-3 w-3" />}
      {s === STATUS.locked && <Lock className="h-3 w-3" />}
      {s.label}
    </span>
  );
}

const Ctx = createContext<{ find: (slug: string) => Entry | undefined; open: (slug: string, from: HTMLElement) => void } | null>(null);

/** Mounted once in the (site) layout: owns the drawer so chapter Markdown, problem Markdown and /glossary share it. */
export function GlossaryProvider({ children }: { children: React.ReactNode }) {
  const { data } = useSWR<ChapterList>("/api/chapters", fetcher);
  const index = useMemo(
    () => new Map(data?.categories.flatMap((category) => category.chapters.map((ch) => [ch.slug, { ch, category }] as const))),
    [data],
  );
  const [shown, setShown] = useState<{ slug: string; from: HTMLElement } | null>(null);
  const value = useMemo(() => ({ find: (slug: string) => index.get(slug), open: (slug: string, from: HTMLElement) => setShown({ slug, from }) }), [index]);
  const onClose = useCallback(() => setShown(null), []);
  const entry = shown && index.get(shown.slug);
  return (
    <Ctx value={value}>
      {children}
      {shown && entry && <Drawer entry={entry} from={shown.from} onClose={onClose} />}
    </Ctx>
  );
}

/**
 * A `/chapters/<slug>` link. A plain left click opens the glossary drawer; modified/middle clicks, no-JS
 * and unknown slugs (or chapters not loaded yet) follow the href as a normal link.
 */
export function TermLink({ slug, href = `/chapters/${slug}`, className, children }: { slug: string; href?: string; className?: string; children: React.ReactNode }) {
  const g = useContext(Ctx);
  return (
    <Link
      href={href}
      data-term=""
      aria-haspopup="dialog"
      className={className}
      onClick={(e) => {
        if (!g || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !g.find(slug)) return;
        e.preventDefault(); // next/link skips navigation when the click was default-prevented
        g.open(slug, e.currentTarget);
      }}
    >
      {children}
    </Link>
  );
}

/**
 * Non-modal on purpose: the page stays interactive so clicking another term swaps the content.
 * The dim layer ignores pointer events; a document click outside the drawer (not on a term) closes it.
 */
function Drawer({ entry: { ch, category }, from, onClose }: { entry: Entry; from: HTMLElement; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const close = useCallback(() => {
    const a = document.activeElement;
    // Give focus back to the term unless the closing click already put it somewhere else.
    if ((!a || a === document.body || ref.current?.contains(a)) && from.isConnected) from.focus();
    onClose();
  }, [from, onClose]);

  useEffect(() => ref.current?.focus(), [ch.slug]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest("[data-term]")) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [close]);

  const canRead = ch.available && !ch.locked;
  return (
    <>
      <div aria-hidden className="drawer-dim pointer-events-none fixed inset-0 z-40 bg-void/50" />
      <div
        ref={ref}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="drawer panel fixed inset-y-0 right-0 z-50 flex w-full flex-col overflow-y-auto border-y-0 border-r-0 bg-ink-900 outline-none sm:max-w-md"
      >
        <div className="flex items-center justify-between gap-3 border-b border-ink-800 px-5 py-3">
          <p className="truncate font-display text-xs font-bold tracking-[0.25em] text-ink-400 uppercase">
            <span className="text-signal">Codex</span> · Zone {category.order} · {category.title}
          </p>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-xl text-ink-400 transition-colors hover:bg-ink-850 hover:text-ink-100"
          >
            ×
          </button>
        </div>

        <div key={ch.slug} className="rise flex flex-1 flex-col gap-6 px-5 py-6 sm:px-7">
          <div>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <StatusChip ch={ch} />
              {ch.must && <MustBadge />}
            </div>
            <h2 id={titleId} className="font-display text-3xl leading-tight font-bold tracking-tight text-balance">
              {ch.title}
            </h2>
          </div>

          <p className="border-l-2 border-gold/60 pl-4 text-lg leading-relaxed text-ink-100">{definition(ch)}</p>

          <p className={`flex items-center gap-2 text-sm ${ch.read || canRead ? "text-signal" : "text-ink-400"}`}>
            {ch.locked ? <Lock className="h-3.5 w-3.5" /> : ch.read ? <Check className="h-3.5 w-3.5" /> : <span className="h-2 w-2 rotate-45 bg-current" />}
            {statusOf(ch).line}
          </p>

          <div className="mt-auto flex flex-col gap-3 pt-4">
            {canRead && (
              <Link
                href={`/chapters/${ch.slug}`}
                onClick={onClose}
                className="flex items-center justify-between rounded-lg bg-signal px-5 py-3 font-display text-base font-bold text-void shadow-[0_0_20px_color-mix(in_srgb,var(--signal)_30%,transparent)] transition hover:brightness-110"
              >
                Read chapter <span aria-hidden>→</span>
              </Link>
            )}
            <Link href="/glossary" onClick={onClose} className="text-sm text-ink-400 transition-colors hover:text-signal">
              Browse the full glossary
            </Link>
          </div>
        </div>
      </div>
    </>
  );
}

/** /glossary: every topic A–Z with a filter over title and definition. */
export function GlossaryIndex() {
  const { data, error } = useSWR<ChapterList>("/api/chapters", fetcher);
  const [q, setQ] = useState("");
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading glossary" />;

  const all = data.categories.flatMap((c) => c.chapters);
  const needle = q.trim().toLowerCase();
  const groups = new Map<string, ChapterSummary[]>();
  all
    .filter((ch) => !needle || `${ch.title}\n${ch.definition ?? ch.summary ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => a.title.localeCompare(b.title))
    .forEach((ch) => {
      const letter = /[a-z]/i.test(ch.title[0]) ? ch.title[0].toUpperCase() : "#";
      groups.set(letter, [...(groups.get(letter) ?? []), ch]);
    });
  const shown = [...groups.values()].reduce((n, g) => n + g.length, 0);

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <header className="rise">
        <p className="font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Glossary</p>
        <h1 className="mt-1 font-display text-4xl font-bold tracking-tight">The codex</h1>
        <p className="mt-2 max-w-xl text-ink-400">Every topic on the map in one line. Open a term to see where it sits on your path.</p>
      </header>

      <div className="rise sticky top-[53px] z-10 -mx-1 bg-void/85 px-1 py-2 backdrop-blur-md" style={{ "--i": 1 } as React.CSSProperties}>
        <label htmlFor="glossary-filter" className="sr-only">
          Filter terms
        </label>
        <div className="flex items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 px-3 transition-colors focus-within:border-signal">
          <span aria-hidden className="font-mono text-signal">
            /
          </span>
          <input
            id="glossary-filter"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter by term or definition"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent py-2.5 text-ink-100 outline-none placeholder:text-ink-500"
          />
          <span aria-live="polite" className="shrink-0 font-display text-xs font-bold tracking-widest text-ink-400 tabular-nums uppercase">
            {shown}/{all.length}
          </span>
        </div>
      </div>

      {shown === 0 && <p className="panel hatch rounded-xl p-5 text-ink-400">No term matches “{q.trim()}”.</p>}

      {[...groups].map(([letter, terms], gi) => (
        <section key={letter} aria-labelledby={`letter-${letter}`} className="rise" style={{ "--i": gi + 2 } as React.CSSProperties}>
          <h2 id={`letter-${letter}`} className="mb-2 flex items-center gap-3 font-display text-2xl font-bold text-signal">
            <span className="grid h-10 w-10 place-items-center rounded-md border border-signal/40 bg-signal/10">{letter}</span>
            <span aria-hidden className="h-px flex-1 bg-linear-to-r from-ink-700 to-transparent" />
          </h2>
          <ul>
            {terms.map((ch) => (
              <li key={ch.slug} className="relative flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-ink-850">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {/* stretched link: the whole row opens the drawer */}
                    <TermLink slug={ch.slug} className="font-medium text-ink-100 after:absolute after:inset-0 after:rounded-lg">
                      {ch.title}
                    </TermLink>
                    {ch.must && <MustBadge />}
                  </div>
                  <p className="mt-0.5 text-sm text-ink-400">{definition(ch)}</p>
                </div>
                <StatusChip ch={ch} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
