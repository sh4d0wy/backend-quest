import { type CaseResult, type JudgeResult, type Verdict, VERDICT_LABEL } from "./judge-types";

const tone = (v: Verdict) => (v === "AC" ? "text-emerald-400" : v === "CE" ? "text-amber-400" : "text-rose-400");
const chip = (v: Verdict) =>
  v === "AC" ? "bg-emerald-500/15 text-emerald-300" : v === "CE" ? "bg-amber-500/15 text-amber-300" : "bg-rose-500/15 text-rose-300";

const show = (v: unknown) => (v === undefined ? "(no return value)" : JSON.stringify(v));

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-200">
        {children}
      </pre>
    </div>
  );
}

function CaseRow({ c, open }: { c: CaseResult; open: boolean }) {
  return (
    <details open={open} className="group rounded-lg border border-zinc-800 bg-zinc-900/60">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-2.5 text-sm">
        <span className={`inline-block h-2.5 w-2.5 rounded-full ${c.verdict === "AC" ? "bg-emerald-400" : "bg-rose-400"}`} />
        <span className="font-medium text-zinc-200">Case {c.index + 1}</span>
        {c.hidden && <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">hidden</span>}
        <span className={`rounded px-2 py-0.5 text-xs font-semibold ${chip(c.verdict)}`}>{VERDICT_LABEL[c.verdict]}</span>
        <span className="ml-auto font-mono text-xs text-zinc-500">{c.timeMs === null ? "killed" : `${c.timeMs} ms`}</span>
      </summary>
      <div className="space-y-3 border-t border-zinc-800 px-4 py-3">
        {c.hidden ? (
          <p className="text-sm text-zinc-500">Hidden test case: input and output are not shown.</p>
        ) : (
          <>
            <Field label="Input">{(c.args ?? []).map((a) => JSON.stringify(a)).join("\n")}</Field>
            <Field label="Expected">{show(c.expected)}</Field>
            {"actual" in c && <Field label="Output">{show(c.actual)}</Field>}
            {c.error && <Field label="Error">{c.error}</Field>}
            {c.logs && <Field label="Stdout">{c.logs}</Field>}
          </>
        )}
      </div>
    </details>
  );
}

/** LeetCode-style results for a JudgeResult (contracts.md "Judge interface"). */
export function VerdictPanel({ result }: { result: JudgeResult }) {
  const firstFail = result.cases.find((c) => c.verdict !== "AC" && !c.hidden)?.index;
  return (
    <section aria-live="polite" className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className={`text-2xl font-bold ${tone(result.verdict)}`}>{VERDICT_LABEL[result.verdict]}</h2>
        {result.verdict !== "CE" && (
          <span className="text-sm text-zinc-400">
            {result.passed} / {result.total} test cases passed
          </span>
        )}
      </div>
      {result.verdict !== "CE" && (
        <div className="flex gap-3 text-sm">
          <div className="rounded-lg bg-zinc-900 px-4 py-2">
            <div className="text-xs text-zinc-500">Runtime</div>
            <div className="font-mono text-zinc-100">{result.timeMs} ms</div>
          </div>
          <div className="rounded-lg bg-zinc-900 px-4 py-2">
            <div className="text-xs text-zinc-500">Memory</div>
            <div className="font-mono text-zinc-100">
              {result.memoryKb === null ? "n/a" : `${(result.memoryKb / 1024).toFixed(1)} MB`}
            </div>
          </div>
        </div>
      )}
      {result.compileError && (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 font-mono text-sm text-amber-200">
          {result.compileError}
        </pre>
      )}
      <div className="space-y-2">
        {result.cases.map((c) => (
          <CaseRow key={c.index} c={c} open={c.index === firstFail} />
        ))}
      </div>
    </section>
  );
}
