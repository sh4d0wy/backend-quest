// Client for the endpoints in contracts.md "REST API". Types mirror that section; change both together.
import type { JudgeResult } from "./judge-types";

type Difficulty = "easy" | "medium" | "hard";

export interface ChapterSummary {
  slug: string;
  title: string;
  order: number;
  must: boolean;
  available: boolean;
  locked: boolean; // after the frontier (first unread chapter in course order), written or not
  summary: string | null;
  readingMinutes: number | null;
  definition: string | null; // one-line glossary entry; may be absent from older servers, read it with ??
  xp: number;
  read: boolean;
  exercises: { total: number; solved: number };
  problems: { total: number; done: number }; // LeetCode problems of this chapter; 0/0 for Backend
}
export interface ChapterList {
  subjects: { slug: string; title: string; order: number }[];
  categories: { subject: string; slug: string; title: string; order: number; topicCount: number; mustCount: number; chapters: ChapterSummary[] }[];
}
export interface Problem {
  slug: string; // LeetCode titleSlug
  title: string;
  difficulty: Difficulty;
  url: string;
  neetcode150: boolean;
  xp: number;
  done: boolean;
}
export interface ProblemBook {
  category: { slug: string; title: string; subject: string };
  chapters: { slug: string; title: string; available: boolean; locked: boolean; problems: Problem[] }[];
}
export interface LeetCodeAccount {
  username: string | null;
  syncedAt: string | null;
  lastError: string | null;
}
export interface SyncResult {
  matched: string[];
  xpAwarded: number;
  syncedAt: string;
}
export interface ChapterDetail {
  subject: string;
  slug: string;
  title: string;
  category: string;
  order: number;
  must: boolean;
  xp: number;
  summary: string;
  readingMinutes: number;
  markdown: string;
  readAt: string | null;
  exercises: { slug: string; title: string; difficulty: Difficulty; xp: number; solved: boolean }[];
  problems: Problem[]; // [] for Backend
}
export interface ExerciseDetail {
  slug: string;
  title: string;
  chapter: string;
  difficulty: Difficulty;
  xp: number;
  markdown: string;
  starterCode: string;
  entry: string;
  timeLimitMs: number;
  memoryLimitMb: number;
  examples: { index: number; args: unknown[]; expected: unknown }[];
  totalCases: number;
  solved: boolean;
  lastCode: string | null;
}
export interface Stats {
  xp: number;
  streak: { current: number; longest: number; activeToday: boolean; today: string; timeZone: string };
  subjects: SubjectStats[]; // subject order
  categories: { subject: string; slug: string; title: string; topicCount: number; read: number; percent: number }[];
  exercises: { solved: number; available: number };
  problems: { done: number; total: number; neetcode150: { done: number; total: number } };
}
export interface SubjectStats {
  slug: string;
  title: string;
  topicCount: number;
  read: number;
  percent: number;
  must: { total: number; read: number; percent: number };
  next: { slug: string; title: string; available: boolean } | null; // this subject's frontier; may be unwritten; null = subject done
}
export interface SubmitResponse {
  submissionId: number;
  result: JudgeResult;
  xpAwarded: number;
  solved: boolean;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? "internal", body?.error?.message ?? `HTTP ${res.status}`);
  return body as T;
}

/** SWR fetcher: GET a JSON endpoint. */
export const fetcher = <T,>(url: string) => request<T>(url);

export const postJson = <T,>(url: string, data?: unknown, method = "POST") =>
  request<T>(url, {
    method,
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });

export const putJson = <T,>(url: string, data: unknown) => postJson<T>(url, data, "PUT");

/** Skill map URL for a subject (backend is the default tab), optionally scrolled to a category. */
export const skillMapHref = (subject: string, anchor?: string) =>
  `/chapters${subject === "backend" ? "" : `?subject=${subject}`}${anchor ? `#${anchor}` : ""}`;
