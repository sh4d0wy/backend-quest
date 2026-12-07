"use client";

import { useState } from "react";
import { type CaseResult, type JudgeResult, type Verdict, VERDICT_LABEL } from "./judge-types";
import { Check } from "./ui";

const tone = (v: Verdict) => (v === "AC" ? "text-signal" : v === "CE" ? "text-warn" : "text-danger");
const chip = (v: Verdict) =>
  v === "AC" ? "border-signal/40 bg-signal/10 text-signal" : v === "CE" ? "border-warn/40 bg-warn/10 text-warn" : "border-danger/40 bg-danger/10 text-danger";

const show = (v: unknown) => (v === undefined ? "(no return value)" : JSON.stringify(v));
const caseId = (c: CaseResult) => `case-${c.index + 1}`;

function Field({ label, children, accent = "border-ink-700" }: { label: string; children: React.ReactNode; accent?: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 font-display text-xs font-bold tracking-widest text-ink-400 uppercase">{label}</div>
      <pre className={`overflow-x-auto rounded-md border-l-2 bg-void px-3 py-2 font-mono text-sm break-all whitespace-pre-wrap text-ink-100 ${accent}`}>
        {children}
      </pre>
    </div>
  );
}

function CaseRow({ c, open }: { c: CaseResult; open: boolean }) {
  const ok = c.verdict === "AC";
  return (
    <details id={caseId(c)} open={open} className={`group panel scroll-mt-24 rounded-lg border-l-2 ${ok ? "border-l-signal/60" : "border-l-danger"}`}>
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2.5 text-sm hover:bg-ink-850">
        <span className={`grid h-5 w-5 place-items-center rounded-sm text-xs font-bold ${ok ? "bg-signal text-void" : "bg-danger text-void"}`} aria-hidden>
          {ok ? <Check className="h-3.5 w-3.5" /> : "✕"}
        </span>
        <span className="font-medium text-ink-100">Case {c.index + 1}</span>
        {c.hidden && <span className="rounded-sm border border-ink-700 px-1.5 py-px text-xs text-ink-400">hidden</span>}
        <span className={`rounded-sm border px-1.5 py-px text-xs font-semibold ${chip(c.verdict)}`}>{VERDICT_LABEL[c.verdict]}</span>
        <span className="ml-auto font-mono text-xs text-ink-400">{c.timeMs === null ? "killed" : `${c.timeMs} ms`}</span>
        <span aria-hidden className="text-ink-500 transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="space-y-3 border-t border-ink-800 px-4 py-3">
        {c.hidden ? (
          <p className="text-sm text-ink-400">Hidden test case: input and output are not shown.</p>
        ) : (
          <>
            <Field label="Input">{(c.args ?? []).map((a) => JSON.stringify(a)).join("\n")}</Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Expected" accent="border-signal/60">
                {show(c.expected)}
              </Field>
              {"actual" in c && (
                <Field label="Output" accent={ok ? "border-signal/60" : "border-danger"}>
                  {show(c.actual)}
                </Field>
              )}
            </div>
            {c.error && (
              <Field label="Error" accent="border-danger">
                {c.error}
              </Field>
            )}
            {c.logs && <Field label="Stdout">{c.logs}</Field>}
          </>
        )}
      </div>
    </details>
  );
}

/** Jump to a case: open its <details> and move focus to it. */
function openCase(c: CaseResult) {
  const el = document.getElementById(caseId(c)) as HTMLDetailsElement | null;
  if (!el) return;
  el.open = true;
  el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  el.querySelector("summary")?.focus({ preventScroll: true });
}

/** LeetCode-style results for a JudgeResult (contracts.md "Judge interface"). */
export function VerdictPanel({ result }: { result: JudgeResult }) {
  const [failedOnly, setFailedOnly] = useState(false);
  const firstFail = result.cases.find((c) => c.verdict !== "AC" && !c.hidden)?.index;
  const ac = result.verdict === "AC";
  const failed = result.cases.filter((c) => c.verdict !== "AC").length;
  const cases = failedOnly ? result.cases.filter((c) => c.verdict !== "AC") : result.cases;

  return (
    <section aria-live="polite" aria-label="Submission result" className="space-y-4">
      <div
        className={`panel stamp relative overflow-hidden rounded-xl p-5 ${ac ? "panel-ticks border-signal/50" : result.verdict === "CE" ? "border-warn/40" : "border-danger/40"}`}
      >
        {ac && <span className="ac-rays" aria-hidden />}
        <div className="relative flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1">
            <h2 className={`font-display text-3xl font-bold tracking-tight ${tone(result.verdict)}`}>{VERDICT_LABEL[result.verdict]}</h2>
            {result.verdict !== "CE" && (
              <p className="mt-1 text-sm text-ink-300">
                {ac ? `All ${result.total} test cases passed.` : `${result.passed} / ${result.total} test cases passed`}
              </p>
            )}
          </div>
          {result.verdict !== "CE" && (
            <div className="flex gap-3 text-sm">
              <div className="rounded-lg border border-ink-700 bg-void/60 px-4 py-2">
                <div className="text-xs text-ink-400">Runtime</div>
                <div className="font-mono text-ink-100">{result.timeMs} ms</div>
              </div>
              <div className="rounded-lg border border-ink-700 bg-void/60 px-4 py-2">
                <div className="text-xs text-ink-400">Memory</div>
                <div className="font-mono text-ink-100">{result.memoryKb === null ? "n/a" : `${(result.memoryKb / 1024).toFixed(1)} MB`}</div>
              </div>
            </div>
          )}
        </div>
        {result.cases.length > 0 && (
          <div className="relative mt-4 flex flex-wrap gap-1.5" aria-label="Jump to a test case" role="group">
            {result.cases.map((c, i) => (
              <button
                key={c.index}
                type="button"
                onClick={() => {
                  if (failedOnly && c.verdict === "AC") setFailedOnly(false); // the case row is filtered out; show it first
                  requestAnimationFrame(() => openCase(c));
                }}
                title={`Case ${c.index + 1}: ${VERDICT_LABEL[c.verdict]}${c.hidden ? " (hidden)" : ""}`}
                aria-label={`Case ${c.index + 1}: ${VERDICT_LABEL[c.verdict]}${c.hidden ? ", hidden" : ""}`}
                className={`rise h-5 w-5 rounded-sm transition-transform hover:scale-125 ${
                  c.verdict === "AC" ? "bg-signal" : "bg-danger"
                } ${c.hidden ? "opacity-70" : ""}`}
                style={{ "--i": i } as React.CSSProperties}
              />
            ))}
          </div>
        )}
      </div>
      {result.compileError && (
        <pre className="overflow-x-auto rounded-lg border border-warn/40 bg-warn/5 p-4 font-mono text-sm whitespace-pre-wrap text-warn">
          {result.compileError}
        </pre>
      )}
      {failed > 0 && failed < result.cases.length && (
        <div className="flex justify-end">
          <button
            type="button"
            aria-pressed={failedOnly}
            onClick={() => setFailedOnly((f) => !f)}
            className={`rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
              failedOnly ? "border-danger/50 bg-danger/10 text-danger" : "border-ink-700 text-ink-300 hover:bg-ink-850"
            }`}
          >
            Failed only ({failed})
          </button>
        </div>
      )}
      <div className="space-y-2">
        {cases.map((c) => (
          <CaseRow key={c.index} c={c} open={c.index === firstFail} />
        ))}
      </div>
    </section>
  );
}
