"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { type ExerciseDetail, fetcher, postJson, type SubmitResponse } from "./api";
import { Markdown } from "./Markdown";
import { Bolt, DifficultyBadge, LoadError, Loading } from "./ui";
import { VerdictPanel } from "./VerdictPanel";

// shortcut: @monaco-editor/react loads Monaco from its default CDN (jsdelivr); bundle monaco-editor locally if offline use matters.
const Editor = dynamic(() => import("@monaco-editor/react"), { ssr: false, loading: () => <Loading label="Loading editor" /> });

function Workspace({ ex, apiKey }: { ex: ExerciseDetail; apiKey: string }) {
  const [code, setCode] = useState(ex.lastCode ?? ex.starterCode);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<SubmitResponse>();
  const [err, setErr] = useState<string>();
  const { mutate } = useSWRConfig();

  async function submit() {
    setBusy(true);
    setErr(undefined);
    try {
      setRes(await postJson<SubmitResponse>(`${apiKey}/submissions`, { code }));
      await Promise.all([mutate(apiKey), mutate("/api/stats"), mutate("/api/chapters"), mutate(`/api/chapters/${ex.chapter}`)]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="overflow-hidden rounded-xl border border-zinc-800">
        <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-400">
          <span className="font-mono">solution.js · exports {ex.entry}</span>
          <button
            onClick={() => confirm("Replace your code with the starter code?") && setCode(ex.starterCode)}
            className="rounded px-2 py-1 hover:bg-zinc-800 hover:text-zinc-200"
          >
            Reset
          </button>
        </div>
        <Editor
          height="55vh"
          language="javascript"
          theme="vs-dark"
          value={code}
          onChange={(v) => setCode(v ?? "")}
          options={{ minimap: { enabled: false }, fontSize: 14, tabSize: 2, scrollBeyondLastLine: false }}
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          onClick={submit}
          disabled={busy || !code.trim()}
          className="rounded-xl bg-emerald-600 px-6 py-2.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
        >
          {busy ? "Judging..." : "Submit"}
        </button>
        <span className="text-xs text-zinc-500">
          {ex.totalCases} test cases · {ex.timeLimitMs} ms · {ex.memoryLimitMb} MB per case
        </span>
        {res && res.xpAwarded > 0 && (
          <span className="ml-auto flex items-center gap-1 rounded-full bg-amber-400/15 px-3 py-1 font-bold text-amber-300">
            <Bolt /> +{res.xpAwarded} XP
          </span>
        )}
      </div>
      {err && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-3 text-sm text-rose-200">
          {err}
        </p>
      )}
      {res && <VerdictPanel result={res.result} />}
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
        <Link href={`/chapters/${data.chapter}`} className="text-sm text-zinc-500 hover:text-zinc-300">
          ← Back to chapter
        </Link>
        <div className="mt-3 mb-4 flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-2xl font-bold">{data.title}</h1>
          <DifficultyBadge difficulty={data.difficulty} />
          <span className="text-sm font-semibold text-amber-300">+{data.xp} XP</span>
          {data.solved && <span className="text-sm font-semibold text-emerald-400">✓ Solved</span>}
        </div>
        <Markdown>{data.markdown}</Markdown>
        {data.examples.length > 0 && (
          <section className="mt-8 space-y-3">
            <h2 className="text-lg font-semibold">Examples</h2>
            {data.examples.map((e) => (
              <div key={e.index} className="rounded-lg border border-zinc-800 bg-zinc-900 p-3 font-mono text-sm">
                <div className="text-zinc-500">Case {e.index + 1}</div>
                <div className="break-all">
                  <span className="text-zinc-500">Input: </span>
                  {e.args.map((a) => JSON.stringify(a)).join(", ")}
                </div>
                <div className="break-all">
                  <span className="text-zinc-500">Expected: </span>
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
