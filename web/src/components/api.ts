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
  solution: string | null; // solution.js once revealed (D38); non-null = submissions are refused, xp is 0 unless already solved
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
/** GET/PUT /api/plan: the 90-day study plan (D32). */
export interface Plan {
  startDay: string; // YYYY-MM-DD, D15 zone
  endDay: string; // startDay + 89 days
  today: string;
  dayNumber: number; // today's day: 1..90; > 90 after the plan ended
  days: PlanDay[]; // exactly 90, day 1 first
}
export interface PlanDay {
  n: number; // 1..90
  date: string; // YYYY-MM-DD
  done: number; // items finished, whenever
  total: number; // items.length
  mood: "sad" | "smile" | "starry" | null; // null for days after today
  items: PlanItem[]; // backend items, then dsa items, course order
}
export interface PlanItem {
  kind: "chapter" | "exercise" | "problem";
  subject: string;
  slug: string;
  title: string;
  href: string; // /chapters/<slug>, /exercises/<slug>, or the LeetCode problem URL
  available: boolean; // false = chapter (or an exercise/problem's chapter) not written yet
  locked: boolean; // its chapter is locked (D20)
  done: boolean; // done now
}
/** GET /api/weekend: the weekend tests (D48), Backend only. Days are YYYY-MM-DD, D15 zone. */
export interface Weekend {
  project: string; // Markdown brief; "" if missing
  next: { saturday: string; topics: number }; // the first Saturday after today; topics = Backend chapters read so far in its week
  tests: WeekendTest[]; // open tests, newest first; [] before the first one opens
}
export interface WeekendTest {
  n: number; // 1 = this user's first test
  saturday: string;
  done: boolean;
  xp: number;
  tasks: { slug: string; title: string; must: boolean; markdown: string }[]; // course order; [] in a week without reading
  questions: { slug: string; title: string; question: string }[];
}
/** GET /api/weekend/dsa: the timed DSA weekend tests on LeetCode (D62). */
export interface DsaWeekend {
  linked: boolean; // a LeetCode username is linked (needed to start and to check)
  next: { saturday: string; topics: number }; // the first Saturday after today; topics = DSA chapters read so far in its week
  running: string | null; // the Saturday of the running test, else null
  tests: DsaTest[]; // open tests, newest first
  now: string; // server time (ISO), to correct the client's countdown
}
export interface DsaTest {
  n: number; // numbered apart from the Backend tests
  saturday: string;
  status: "ready" | "running" | "finished";
  durationMin: number; // 90
  xp: number; // 100, split over the problems
  startedAt: string | null; // null while ready
  endsAt: string | null; // startedAt + 90 min
  finishedAt: string | null;
  checkedAt: string | null; // the last LeetCode check (successful or not)
  lastError: string | null; // the last check's failure; null after a successful check
  xpEarned: number | null; // the test's own XP once finished, null before
  problems: DsaTestProblem[]; // easy, medium, hard order
}
export interface DsaTestProblem {
  slug: string | null; // slug, title and url are null while ready (hidden until Start)
  title: string | null;
  url: string | null;
  difficulty: Difficulty;
  chapter: { slug: string; title: string };
  solvedAt: string | null; // the LeetCode AC time inside the test window
}
/** POST /api/weekend/dsa/<saturday>/start and /check. */
export type DsaTestResult = DsaTest & { xpAwarded: number; now: string };

export const DSA_WEEKEND = "/api/weekend/dsa";
export const startDsaTest = (saturday: string) => postJson<DsaTestResult>(`${DSA_WEEKEND}/${saturday}/start`);
export const checkDsaTest = (saturday: string) => postJson<DsaTestResult>(`${DSA_WEEKEND}/${saturday}/check`);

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
  if (res.status === 401) window.location.replace("/login"); // session expired or signed out elsewhere (D37)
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
