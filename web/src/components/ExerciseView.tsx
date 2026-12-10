"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import type { BeforeMount } from "@monaco-editor/react";
import { type ExerciseDetail, fetcher, postJson, type SubmitResponse } from "./api";
import { mono } from "./fonts";
import { Markdown } from "./Markdown";
import { Bolt, Check, DifficultyBadge, LoadError, Loading, XpChip } from "./ui";
import { VerdictPanel } from "./VerdictPanel";

// shortcut: @monaco-editor/react loads Monaco from its default CDN (jsdelivr); bundle monaco-editor locally if offline use matters.
const Editor = dynamic(() => import("@monaco-editor/react"), { ssr: false, loading: () => <Loading label="Loading editor" /> });

// Monaco theme matching the palette in globals.css (Monaco needs hex without "#").
const defineQuestTheme: BeforeMount = (monaco) =>
  monaco.editor.defineTheme("quest", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "7a879d", fontStyle: "italic" },
      { token: "keyword", foreground: "c6f432" },
      { token: "string", foreground: "ffc53d" },
      { token: "string.escape", foreground: "ff7a3d" },
      { token: "regexp", foreground: "ff7a3d" },
      { token: "number", foreground: "ff9f6e" },
      { token: "type", foreground: "6cc4ff" },
      { token: "identifier", foreground: "e7ecf3" },
      { token: "delimiter", foreground: "8a97ad" },
    ],
    colors: {
      "editor.background": "#0c1017",
      "editor.foreground": "#e7ecf3",
      "editorLineNumber.foreground": "#3d485c",
      "editorLineNumber.activeForeground": "#c6f432",
      "editor.lineHighlightBackground": "#121721",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#c6f43233",
      "editor.inactiveSelectionBackground": "#c6f4321a",
      "editorCursor.foreground": "#c6f432",
      "editorIndentGuide.background1": "#1a2130",
      "editorIndentGuide.activeBackground1": "#3d485c",
      "editorBracketMatch.background": "#c6f4321a",
      "editorBracketMatch.border": "#c6f43288",
      "editorWidget.background": "#121721",
      "editorWidget.border": "#263044",
      "editorSuggestWidget.selectedBackground": "#1a2130",
      "scrollbarSlider.background": "#26304488",
      "scrollbarSlider.hoverBackground": "#263044",
    },
  });

const editorOptions = {
  minimap: { enabled: false },
  fontSize: 14,
  fontFamily: mono.style.fontFamily,
  fontLigatures: true,
  tabSize: 2,
  scrollBeyondLastLine: false,
  padding: { top: 12 },
  cursorBlinking: "smooth",
  smoothScrolling: true,
} as const;

/** "Show solution" with an inline confirm (D38): revealing forfeits the XP and closes submissions. */
function ShowSolution({ solved, xp, onReveal }: { solved: boolean; xp: number; onReveal: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const btn = "rounded-md px-2 py-1 text-sm font-semibold transition-colors";
  if (!asking)
    return (
      <button type="button" onClick={() => setAsking(true)} className={`${btn} ml-auto text-ink-400 underline underline-offset-2 hover:text-ember`}>
        Show solution
      </button>
    );
  return (
    <div role="group" aria-labelledby="reveal-warning" className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-ember/40 bg-ember/5 px-3 py-2 text-sm">
      <span id="reveal-warning" className="mr-auto text-ink-200">
        {solved
          ? "Show the solution? You keep the XP you already earned, but you can't submit this side quest again."
          : `Show the solution? You forfeit this side quest's +${xp} XP and can't submit it afterwards.`}
      </span>
      <button
        type="button"
        disabled={busy}
        aria-busy={busy}
        onClick={async () => {
          setBusy(true);
          await onReveal().finally(() => setBusy(false));
          setAsking(false);
        }}
        className={`${btn} bg-ember text-void hover:brightness-110 disabled:opacity-60`}
      >
        Yes, show it
      </button>
      {/* Focus lands on the safe choice: the trigger button is gone, so focus must move into the confirm. */}
      <button type="button" autoFocus onClick={() => setAsking(false)} className={`${btn} text-ink-400 hover:text-ink-100`}>
        Cancel
      </button>
    </div>
  );
}

function Workspace({ ex, apiKey }: { ex: ExerciseDetail; apiKey: string }) {
  const [code, setCode] = useState(ex.lastCode ?? ex.starterCode);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<SubmitResponse>();
  const [err, setErr] = useState<string>();
  const { mutate } = useSWRConfig();
  const revealed = ex.solution !== null;
  const refresh = () =>
    Promise.all([mutate(apiKey), mutate("/api/stats"), mutate("/api/chapters"), mutate(`/api/chapters/${ex.chapter}`), mutate("/api/plan")]);

  async function reveal() {
    setErr(undefined);
    try {
      await postJson<{ solution: string }>(`${apiKey}/solution`);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function submit() {
    setBusy(true);
    setErr(undefined);
    try {
      setRes(await postJson<SubmitResponse>(`${apiKey}/submissions`, { code }));
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="panel overflow-hidden rounded-xl">
        <div className="flex items-center justify-between border-b border-ink-700 bg-ink-850 px-3 py-2 text-xs text-ink-400">
          <span className="flex items-center gap-2 font-mono">
            <span aria-hidden className="flex gap-1">
              <span className="h-2 w-2 rounded-full bg-danger/70" />
              <span className="h-2 w-2 rounded-full bg-gold/70" />
              <span className="h-2 w-2 rounded-full bg-signal/70" />
            </span>
            solution.js <span className="text-ink-500">·</span> exports <span className="text-signal">{ex.entry}</span>
          </span>
          <button
            onClick={() => confirm("Replace your code with the starter code?") && setCode(ex.starterCode)}
            className="rounded px-2 py-1 transition-colors hover:bg-ink-800 hover:text-ink-100"
          >
            Reset
          </button>
        </div>
        <Editor
          height="55vh"
          language="javascript"
          theme="quest"
          beforeMount={defineQuestTheme}
          value={code}
          onChange={(v) => setCode(v ?? "")}
          options={editorOptions}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={submit}
          disabled={busy || revealed || !code.trim()}
          className="relative overflow-hidden rounded-lg bg-signal px-7 py-2.5 font-display font-bold tracking-wide text-void shadow-[0_0_20px_color-mix(in_srgb,var(--signal)_30%,transparent)] transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
        >
          {busy ? "Judging..." : "Submit"}
        </button>
        <span className="text-xs text-ink-400">
          {ex.totalCases} test cases · {ex.timeLimitMs} ms · {ex.memoryLimitMb} MB per case
        </span>
        {res && res.xpAwarded > 0 && (
          <span className="stamp flex items-center gap-1 rounded-md bg-gold px-3 py-1 font-display font-bold text-void shadow-[0_0_16px_var(--gold)] [animation-delay:500ms]">
            <Bolt /> +{res.xpAwarded} XP
          </span>
        )}
        {!revealed && <ShowSolution solved={ex.solved} xp={ex.xp} onReveal={reveal} />}
      </div>
      <p aria-live="polite" className="text-sm text-ember empty:hidden">
        {revealed && "Submissions are closed: you viewed the solution, so this side quest can't be submitted."}
      </p>
      {ex.solution !== null && (
        <div className="panel rise overflow-hidden rounded-xl border-ember/40">
          <div className="border-b border-ink-700 bg-ink-850 px-3 py-2 font-mono text-xs text-ink-400">
            reference solution <span className="text-ink-500">·</span> <span className="text-ember">read-only</span>
          </div>
          <Editor
            height="40vh"
            language="javascript"
            theme="quest"
            beforeMount={defineQuestTheme}
            value={ex.solution}
            options={{ ...editorOptions, readOnly: true, domReadOnly: true }}
          />
        </div>
      )}
      {busy && (
        <div className="panel relative flex items-center gap-3 overflow-hidden rounded-xl px-4 py-3 text-sm text-ink-300" role="status">
          <div className="scan absolute inset-x-0 top-0 h-0.5 overflow-hidden" />
          Running {ex.totalCases} test cases in the sandbox...
        </div>
      )}
      {err && (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 p-3 text-sm text-danger">
          {err}
        </p>
      )}
      {res && <VerdictPanel key={res.submissionId} result={res.result} />}
    </div>
  );
}

export function ExerciseView({ slug }: { slug: string }) {
  const key = `/api/exercises/${encodeURIComponent(slug)}`;
  const { data, error } = useSWR<ExerciseDetail>(key, fetcher);
  if (error) return <LoadError error={error} />;
  if (!data) return <Loading label="Loading exercise" />;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0">
        <Link href={`/chapters/${data.chapter}`} className="text-sm text-ink-400 transition-colors hover:text-signal">
          ← Back to chapter
        </Link>
        <p className="mt-4 font-display text-xs font-bold tracking-[0.3em] text-signal uppercase">Side quest</p>
        <h1 className="mt-1 font-display text-3xl font-bold tracking-tight">{data.title}</h1>
        <div className="mt-3 mb-6 flex flex-wrap items-center gap-3 text-sm">
          <DifficultyBadge difficulty={data.difficulty} />
          <XpChip xp={data.xp} />
          {data.solution !== null && (
            <span className="rounded border border-ember/40 px-1.5 py-0.5 font-display text-xs font-bold tracking-wider text-ember uppercase">Solution viewed</span>
          )}
          {data.solved && (
            <span className="flex items-center gap-1 font-semibold text-signal">
              <Check className="h-3.5 w-3.5" /> Solved
            </span>
          )}
        </div>
        <Markdown>{data.markdown}</Markdown>
        {data.examples.length > 0 && (
          <section className="mt-8 space-y-3">
            <h2 className="font-display text-lg font-bold">Examples</h2>
            {data.examples.map((e) => (
              <div key={e.index} className="panel rounded-lg p-3 font-mono text-sm">
                <div className="mb-1 font-display text-xs font-bold tracking-widest text-ink-400 uppercase">Case {e.index + 1}</div>
                <div className="break-all">
                  <span className="text-ink-400">Input: </span>
                  {e.args.map((a) => JSON.stringify(a)).join(", ")}
                </div>
                <div className="break-all">
                  <span className="text-ink-400">Expected: </span>
                  {JSON.stringify(e.expected)}
                </div>
              </div>
            ))}
          </section>
        )}
      </div>
      <Workspace key={data.slug} ex={data} apiKey={key} />
    </div>
  );
}
