import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { HARNESS } from "./harness";

// Shapes are the contract in .claude/context/contracts.md (Exercise & test-case format, Judge interface).
export type Verdict = "AC" | "WA" | "TLE" | "MLE" | "RE" | "CE";

export interface TestCase {
  args: unknown[];
  expected: unknown;
  hidden?: boolean;
}

export interface Exercise {
  entry: string;
  timeLimitMs?: number;
  memoryLimitMb?: number;
  cases: TestCase[];
}

export interface CaseResult {
  index: number;
  hidden: boolean;
  verdict: Verdict;
  timeMs: number | null;
  args?: unknown[];
  expected?: unknown;
  actual?: unknown;
  logs?: string;
  error?: string;
}

export interface JudgeResult {
  verdict: Verdict;
  passed: number;
  total: number;
  timeMs: number;
  memoryKb: number | null;
  compileError?: string;
  cases: CaseResult[];
}

export const IMAGE = "node:24-alpine";
export const CONTAINER_LABEL = "backendcourse-judge";
const MAX_CODE_BYTES = 64 * 1024;
const MAX_STDOUT = 1024 * 1024;
const MAX_STDERR = 64 * 1024;
const NODE_OVERHEAD_MB = 128;

export async function loadExercise(dir: string): Promise<Exercise> {
  return validateExercise(JSON.parse(await readFile(join(dir, "tests.json"), "utf8")));
}

export function validateExercise(ex: Exercise): Exercise {
  const fail = (msg: string) => {
    throw new Error(`Invalid tests.json: ${msg}`);
  };
  if (!ex || typeof ex.entry !== "string" || !/^[A-Za-z_$][\w$]*$/.test(ex.entry)) fail("entry must be a JS identifier");
  if (!Array.isArray(ex.cases) || ex.cases.length < 1 || ex.cases.length > 100) fail("cases must have 1..100 items");
  ex.cases.forEach((c, i) => {
    if (!Array.isArray(c?.args)) fail(`cases[${i}].args must be an array`);
    if (!("expected" in c)) fail(`cases[${i}].expected is missing`);
  });
  const intIn = (v: unknown, lo: number, hi: number) => v === undefined || (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi);
  if (!intIn(ex.timeLimitMs, 1, 10_000)) fail("timeLimitMs must be an integer in 1..10000");
  if (!intIn(ex.memoryLimitMb, 16, 512)) fail("memoryLimitMb must be an integer in 16..512");
  return ex;
}

type Line =
  | { started: true }
  | { ce: string }
  | { maxRssKb: number }
  | { i: number; v: "OK" | "TLE" | "MLE" | "RE"; timeMs?: number; json?: string; error?: string; logs: string };

// shortcut: synchronous, one container per submission, no queue; add a job queue if concurrent submissions pile up.
export async function runSubmission(exercise: string | Exercise, code: string): Promise<JudgeResult> {
  const ex = typeof exercise === "string" ? await loadExercise(exercise) : validateExercise(exercise);
  if (typeof code !== "string" || Buffer.byteLength(code) > MAX_CODE_BYTES) throw new Error("code must be a string of at most 64 KB");

  const timeLimitMs = ex.timeLimitMs ?? 1000;
  const memoryLimitMb = ex.memoryLimitMb ?? 128;
  const nonce = randomUUID();
  const name = `judge-${nonce}`;
  const mem = `${memoryLimitMb + NODE_OVERHEAD_MB}m`;

  const child = spawn("docker", [
    "run", "--rm", "-i", "--init", "--name", name, "--label", CONTAINER_LABEL, "--pull", "never",
    "--network", "none",
    "--memory", mem, "--memory-swap", mem, "--cpus", "1", "--pids-limit", "64",
    "--read-only", "--tmpfs", "/work:rw,nosuid,nodev,noexec,size=16m,mode=1777", "--workdir", "/work",
    "--user", "node", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    // Attached stdio still works; this stops the daemon from persisting a flood of output to disk.
    "--log-driver", "none",
    IMAGE, "node", "-e", HARNESS,
  ]);

  let stdout = "";
  let stderr = "";
  let killed: "time" | "output" | null = null;
  const kill = (why: "time" | "output") => {
    if (killed) return;
    killed = why;
    // Killing the docker client does not stop the container; remove it by name.
    spawn("docker", ["rm", "-f", name], { stdio: "ignore" }).on("error", () => {});
  };
  // shortcut: if the container is not created yet when this fires, rm -f misses it and it runs to completion; add a harness-side deadline if that is ever seen.
  const timer = setTimeout(() => kill("time"), 5000 + ex.cases.length * (timeLimitMs + 1500));

  child.stdout.setEncoding("utf8").on("data", (d: string) => {
    if (stdout.length + d.length > MAX_STDOUT) return kill("output");
    stdout += d;
  });
  child.stderr.setEncoding("utf8").on("data", (d: string) => {
    if (stderr.length + d.length > MAX_STDERR) return kill("output");
    stderr += d;
  });
  child.stdin.on("error", () => {}); // container may die before reading all input
  child.stdin.end(JSON.stringify({ nonce, code, entry: ex.entry, args: ex.cases.map((c) => c.args), timeLimitMs, memoryLimitMb }));

  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  }).finally(() => clearTimeout(timer));

  const lines: Line[] = stdout
    .split("\n")
    .filter((l) => l.startsWith(nonce))
    .flatMap((l) => {
      try {
        return [JSON.parse(l.slice(nonce.length))];
      } catch {
        return []; // line interleaved with raw fd writes from the solution
      }
    });

  // No "started" line means the harness never ran (daemon unreachable, image missing, docker too slow to start):
  // infrastructure, not a verdict. Exit codes alone can't tell this apart (CLI exits 1 or 125; a learner OOM is 137).
  if (!lines.some((l) => "started" in l)) {
    throw new Error(`Judge sandbox did not start (docker exit ${exitCode}${killed ? `, killed: ${killed}` : ""}): ${stderr.trim().slice(0, 1000)}`);
  }

  const ce = lines.find((l): l is { ce: string } => "ce" in l);
  if (ce) return { verdict: "CE", passed: 0, total: ex.cases.length, timeMs: 0, memoryKb: null, compileError: ce.ce, cases: [] };

  const done = lines.find((l): l is { maxRssKb: number } => "maxRssKb" in l);
  const byIndex = new Map(lines.filter((l) => "i" in l).map((l) => [(l as { i: number }).i, l as Extract<Line, { i: number }>]));
  // A case with no line means the whole sandbox died while it (or an earlier case) ran.
  const missing: [Verdict, string] =
    killed === "time" ? ["TLE", "Killed: sandbox wall-clock limit exceeded"]
    : killed === "output" ? ["RE", "Killed: output limit exceeded (1 MB)"]
    : exitCode === 137 ? ["MLE", `Killed: sandbox memory limit exceeded (${mem})`]
    : ["RE", `Sandbox exited with code ${exitCode}: ${stderr.slice(-1000)}`];

  const cases = ex.cases.map((tc, index): CaseResult => {
    const l = byIndex.get(index);
    let verdict: Verdict;
    let actual: unknown;
    let error: string | undefined;
    if (!l) [verdict, error] = missing;
    else if (l.v === "OK") {
      actual = JSON.parse(l.json!);
      verdict = isDeepStrictEqual(actual, tc.expected) ? "AC" : "WA";
    } else [verdict, error] = [l.v, l.error];
    const r: CaseResult = { index, hidden: !!tc.hidden, verdict, timeMs: l?.timeMs === undefined ? null : Math.round(l.timeMs) };
    if (!tc.hidden) Object.assign(r, { args: tc.args, expected: tc.expected, actual, logs: l?.logs, error });
    return r;
  });

  const firstBad = cases.find((c) => c.verdict !== "AC");
  return {
    verdict: firstBad?.verdict ?? "AC",
    passed: cases.length - cases.filter((c) => c.verdict !== "AC").length,
    total: cases.length,
    timeMs: Math.max(0, ...cases.map((c) => c.timeMs ?? 0)),
    memoryKb: done?.maxRssKb ?? null,
    cases,
  };
}
