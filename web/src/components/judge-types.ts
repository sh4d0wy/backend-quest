// Mirrors "Judge interface" in .claude/context/contracts.md (type-only copy: the judge package is server-only).
export type Verdict = "AC" | "WA" | "TLE" | "MLE" | "RE" | "CE";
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

export const VERDICT_LABEL: Record<Verdict, string> = {
  AC: "Accepted",
  WA: "Wrong Answer",
  TLE: "Time Limit Exceeded",
  MLE: "Memory Limit Exceeded",
  RE: "Runtime Error",
  CE: "Compile Error",
};
