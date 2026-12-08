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
}
export interface ChapterList {
  categories: { slug: string; title: string; order: number; topicCount: number; mustCount: number; chapters: ChapterSummary[] }[];
}
export interface ChapterDetail {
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
  categories: { slug: string; title: string; topicCount: number; read: number; percent: number }[];
  must: { total: number; read: number; percent: number };
  exercises: { solved: number; available: number };
  next: { slug: string; title: string; available: boolean } | null; // the frontier; may be unwritten; null = course done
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

export const postJson = <T,>(url: string, data?: unknown) =>
  request<T>(url, {
    method: "POST",
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
