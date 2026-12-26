# Contracts

The source of truth for every interface between agents. Whoever owns the interface keeps its section current in the same task that changes the code.

## REST API (owner: backend)
Next.js route handlers under `web/src/app/api/**`, same origin, JSON in and out. **Auth** (D35): every endpoint below needs a Better Auth session cookie, else 401 `unauthorized`; all progress (read, solved, done, XP, streak, plan, LeetCode link) is the signed-in user's own. Slugs are the content slugs. Timestamps are ISO 8601 strings. Days are `YYYY-MM-DD` in the streak timezone (see D15).

**Errors**: any non-2xx response has the body `{ "error": { "code": string, "message": string } }`. Codes: `bad_request` (400, invalid JSON/body), `unauthorized` (401, no valid session cookie: sign in first), `not_found` (404, unknown slug, or a topic whose chapter file is not written yet), `locked` (403, message "Finish the previous chapter first": the chapter, or the exercise's chapter, is locked, see **Unlocking** below; a locked submission is not stored and never reaches the judge), `solution_revealed` (403, message "You viewed the solution, so this side quest can't be submitted": a submission after the user revealed the exercise's solution, not stored and never judged), `judge_unavailable` (503, the judge threw: Docker down, image missing; the submission is kept with `verdict: null`), `leetcode_unavailable` (502, LeetCode's GraphQL failed, timed out, or answered in an unexpected shape; the message is stored as `lastError`), `test_running` (409, another DSA weekend test of this user is still running, D62), `internal` (500).

| Method | Path | Request body | 200 response |
|--------|------|--------------|--------------|
| GET | `/api/chapters` | none | `ChapterList` |
| GET | `/api/chapters/<slug>` | none | `ChapterDetail` (404 if unknown or not available, 403 `locked`) |
| POST | `/api/chapters/<slug>/read` | none | `{ "readAt": string, "xpAwarded": number }`; idempotent, `xpAwarded` is 0 after the first call; 403 `locked` |
| GET | `/api/exercises/<slug>` | none | `ExerciseDetail`; 403 `locked` if its chapter is locked |
| POST | `/api/exercises/<slug>/submissions` | `{ "code": string }` (1 byte .. 64 KB UTF-8) | `{ "submissionId": number, "result": JudgeResult, "xpAwarded": number, "solved": boolean }`; 403 `locked` if its chapter is locked; 403 `solution_revealed` if this user revealed its solution (D38); if a plan reset (D61) deleted the submission while it was judged, the result is returned with `xpAwarded: 0`, `solved: false` and nothing is stored |
| POST | `/api/exercises/<slug>/solution` | none | `{ "solution": string }` (the exercise's `solution.js`); records the reveal for this user (idempotent). From then on the exercise's `xp` is 0 unless it was already solved, and submissions get 403 `solution_revealed`; 403 `locked` if its chapter is locked (D38) |
| GET | `/api/stats` | none | `Stats` |
| GET | `/api/categories/<slug>/problems` | none | `ProblemBook` (404 if the category is unknown; locked chapters are listed too) |
| PUT | `/api/problems/<slug>/done` | `{ "done": boolean }` | `{ "done": boolean, "xpAwarded": number }`; idempotent; `done: false` removes the mark but keeps any XP; 404 unknown problem, and 404 for a test-only problem (D65: either value of `done`); 403 `locked` if its chapter is locked |
| GET | `/api/leetcode` | none | `LeetCodeAccount` |
| PUT | `/api/leetcode` | `{ "username": string \| null }` (`^[A-Za-z0-9_-]{1,40}$`; `null` unlinks) | `LeetCodeAccount` after saving; when a username is set it then syncs (a sync failure is recorded in `lastError`, the PUT still returns 200) |
| POST | `/api/leetcode/sync` | none | `{ "matched": string[], "xpAwarded": number, "syncedAt": string }`; `matched` = problem slugs newly marked done (test-only ones included, D65); 400 `bad_request` if no username is linked (also when the link was removed or changed while LeetCode was fetched, e.g. by a plan reset, D61: then nothing is written); within 60 s of the last successful sync it returns `matched: []` without calling LeetCode; 502 `leetcode_unavailable` |
| GET | `/api/weekend` | none | `Weekend` |
| POST | `/api/weekend/<saturday>/done` | none | `{ "xpAwarded": number }` (100, or 0 when already done); idempotent, can't be undone; 404 if `<saturday>` (`YYYY-MM-DD`) isn't one of this user's open tests |
| GET | `/api/weekend/dsa` | none | `DsaWeekend`; if the running test is overdue (2 min or more past `endsAt`) it first runs one check (as in `.../check`) to finish it; if that check fails or is inside the 5 s floor, the test stays `running` (with `lastError` on failure) and the GET is still 200 |
| POST | `/api/weekend/dsa/<saturday>/start` | none | `DsaTestResult` with `xpAwarded: 0`: freezes the test's problems and starts the 90-minute clock. Starting a started test again returns it unchanged (also when finished). 404 if `<saturday>` isn't one of this user's open DSA tests; 400 `bad_request` if no LeetCode username is linked, or the test has no unsolved test-only problem to pick (D65, D68; message "You've solved every test problem of the DSA chapters read by this Saturday: read the next chapter to unlock a new test"); 409 `test_running` if another DSA test of this user is running (not finished) |
| POST | `/api/weekend/dsa/<saturday>/check` | none | `DsaTestResult`. Fetches the linked user's recent accepted submissions and, in one transaction, records them exactly like `POST /api/leetcode/sync` (marks problems done with XP, sets the account's `syncedAt`, clears its `lastError`), sets `solvedAt` of the test problems solved in the window, and finishes the test and awards its XP when due. A finished test, or a check within 5 s of the test's `checkedAt`, returns the stored state without calling LeetCode (`xpAwarded: 0`). 404 if the test was never started (also when a plan reset deleted it while LeetCode was fetched: then nothing is written); 400 `bad_request` if no username is linked (also when the link was removed or changed while LeetCode was fetched: nothing is written); 502 `leetcode_unavailable` (the message is stored in the test's `lastError` and the account's `lastError`) |
| GET | `/api/plan` | none | `{ plan: Plan \| null }` (`null` before the plan is started) |
| PUT | `/api/plan` | optional `{ "reset": boolean }` (empty body or `{}` = no reset) | `{ plan: Plan }`; starts the 90-day plan, or moves day 1, to today (D15 zone). Without `reset: true` progress is kept (so a first or double "Start" never wipes anything). With `reset: true` (D61), in one transaction it first deletes all of the user's `leetcode_account` (unlinks LeetCode), `dsa_test_attempts`, `submissions`, `problem_progress`, `chapter_progress`, `solution_reveals`, `xp_events` and `activity_days` rows: XP 0, streak 0, chapters re-lock, weekend tests empty; the login (`user`, `session`, `account`) is kept. A judge result or LeetCode sync still in flight writes nothing afterwards. 400 `bad_request` for malformed JSON, a non-object body or a non-boolean `reset` |

**Accounts: `/api/auth/*`** is Better Auth's own handler (better-auth 1.7, `web/src/server/auth.ts`); its bodies and errors are Better Auth's, not the shape above. The client is `createAuthClient()` from `better-auth/react` (same origin, no baseURL needed). POSTs must send an `Origin` that matches `BETTER_AUTH_URL` (browsers do this). Session = an httpOnly cookie (`better-auth.session_token`, 7 days, refreshed on use).

| Method | Path | Body | Notes |
|--------|------|------|-------|
| POST | `/api/auth/sign-up/email` | `{ name, email, password }` (password 8..128 chars) | creates the user and signs in (sets the cookie); `authClient.signUp.email` |
| POST | `/api/auth/sign-in/email` | `{ email, password }` | `authClient.signIn.email` |
| POST | `/api/auth/sign-in/social` | `{ provider: "google" \| "github", callbackURL }` | returns the provider redirect URL; `authClient.signIn.social`. Only works when that provider's env vars are set (see below) |
| POST | `/api/auth/sign-out` | none | clears the session; `authClient.signOut` |
| GET | `/api/auth/get-session` | none | `{ session, user: { id, name, email, image, ... } }` or `null`; `authClient.useSession()` |

OAuth providers are enabled only when both env vars are set: `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET`; callback URL `{BETTER_AUTH_URL}/api/auth/callback/{google|github}`. `BETTER_AUTH_SECRET` is required, `BETTER_AUTH_URL` defaults to `http://localhost:3000`.

```ts
// GET /api/chapters: every curriculum topic (written or not), grouped by category, both in course order.
interface ChapterList {
  subjects: { slug: string; title: string; order: number }[];  // from content/subjects.json, in order
  categories: CategoryWithChapters[];          // all subjects; order is within the subject, so group by `subject`
}
interface CategoryWithChapters {
  subject: string;                             // subject slug ("backend" | "dsa")
  slug: string; title: string; order: number;
  topicCount: number; mustCount: number;      // curriculum totals, from categories.json
  chapters: ChapterSummary[];                  // sorted by order
}
interface ChapterSummary {
  slug: string; title: string; order: number; must: boolean;
  available: boolean;                          // chapter file exists; false = "not yet available", the rest below is null/0
  locked: boolean;                             // !unlocked (see Unlocking), for written and unwritten chapters alike
  summary: string | null; readingMinutes: number | null;
  definition: string | null;                   // one-line glossary definition from content/glossary.json, set for written and unwritten topics alike
  xp: number;                                  // XP for marking it read
  read: boolean;
  exercises: { total: number; solved: number };
  problems: { total: number; done: number };   // LeetCode practice problems of this chapter (DSA; test-only ones excluded, D65); 0/0 for Backend
}

// A LeetCode practice problem (DSA). Listed in content/problems.json. Test-only problems (content/test-problems.json, D65) are never a `Problem`.
interface Problem {
  slug: string;                                // the LeetCode titleSlug
  title: string; difficulty: "easy" | "medium" | "hard";
  url: string;                                 // https://leetcode.com/problems/<slug>/
  neetcode150: boolean;
  xp: number;                                  // easy 10, medium 20, hard 30; awarded on the first mark done
  done: boolean;
}

// GET /api/categories/<slug>/problems: the category's "Problem book", every problem of its chapters.
interface ProblemBook {
  category: { slug: string; title: string; subject: string };
  chapters: { slug: string; title: string; available: boolean; locked: boolean; problems: Problem[] }[];  // course order; chapters without problems omitted
}

// GET/PUT /api/leetcode
interface LeetCodeAccount {
  username: string | null;                     // null = not linked
  syncedAt: string | null;                     // last successful sync
  lastError: string | null;                    // last failed sync's message; cleared by a successful sync
}

// GET /api/chapters/<slug>
interface ChapterDetail {
  subject: string;
  slug: string; title: string; category: string; order: number; must: boolean;
  xp: number; summary: string; readingMinutes: number;
  markdown: string;                            // body after the frontmatter (starts at ## headings)
  readAt: string | null;                       // null = not read yet
  exercises: { slug: string; title: string; difficulty: "easy" | "medium" | "hard"; xp: number; solved: boolean }[];  // xp = 0 once the solution was revealed before solving (D38)
  problems: Problem[];                         // in order; [] for Backend chapters
}

// GET /api/exercises/<slug>. Hidden cases are never sent; solution.js is sent only after this user revealed it (D12, D38).
interface ExerciseDetail {
  slug: string; title: string; chapter: string;  // chapter slug
  difficulty: "easy" | "medium" | "hard";
  xp: number;                                  // 0 once the solution was revealed before solving (D38)
  markdown: string;                            // problem.md body after the frontmatter
  starterCode: string;                         // starter.js
  entry: string; timeLimitMs: number; memoryLimitMb: number;
  examples: { index: number; args: unknown[]; expected: unknown }[];  // visible cases only, index = position in tests.json
  totalCases: number;
  solved: boolean;
  lastCode: string | null;                     // code of the latest submission, to restore the editor
  solution: string | null;                     // solution.js once revealed (POST .../solution), else null; non-null = submissions are refused
}

// POST /api/exercises/<slug>/submissions: JudgeResult is the judge's type, unchanged (see "Judge interface").
// A learner-caused failure (WA, CE, ...) is still 200. xpAwarded > 0 only on the first AC.

// GET/PUT /api/plan: the 90-day study plan (D32). Computed per request from the course order; only the start day is stored.
interface Plan {
  startDay: string; endDay: string; today: string;   // YYYY-MM-DD, D15 zone; endDay = startDay + 89 days
  dayNumber: number;                                  // today's day: 1..90; > 90 after the plan ended
  days: PlanDay[];                                    // exactly 90, day 1 first
}
interface PlanDay {
  n: number; date: string;                            // 1..90, YYYY-MM-DD
  done: number; total: number;                        // done = items finished, whenever (late completions count, D46); total = items.length
  mood: "sad" | "smile" | "starry" | null;            // null for days after today; else done/total < 50% sad, < 100% smile, 100% starry
  items: PlanItem[];                                  // backend items, then dsa items, course order
}
interface PlanItem {
  kind: "chapter" | "exercise" | "problem"; subject: string;
  slug: string; title: string;
  href: string;                                       // /chapters/<slug>, /exercises/<slug>, or the LeetCode problem URL
  available: boolean;                                 // false = chapter (or an exercise/problem's chapter) not written yet
  locked: boolean;                                    // its chapter is locked (D20)
  done: boolean;                                      // done now: read / solved (AC) / marked done
}

// GET /api/weekend: the weekend tests (D48), Backend subject only. Computed per request; only "done" is stored.
interface Weekend {
  project: string;                                    // Markdown of content/weekend-project.md ("" if the file is missing)
  next: { saturday: string; topics: number };         // the first Saturday after today; topics = Backend chapters read so far in its week
  tests: WeekendTest[];                               // open tests (saturday <= today), newest first; [] before the first one opens
}
interface WeekendTest {
  n: number; saturday: string;                        // 1 = this user's first test
  done: boolean; xp: number;                          // xp = 100
  tasks: { slug: string; title: string; must: boolean; markdown: string }[];  // topics read that week, course order; [] in a week without reading
  questions: { slug: string; title: string; question: string }[];  // up to 5, from every topic covered up to that Saturday
}

// GET /api/weekend/dsa: the timed DSA weekend tests on LeetCode (D62). Ready tests are computed per request; a started test is stored.
interface DsaWeekend {
  linked: boolean;                                    // a LeetCode username is linked (needed to start and to check)
  next: { saturday: string; topics: number };         // the first Saturday after today; topics = DSA chapters read so far in its week
  running: string | null;                             // the Saturday of the running test (at most one), else null
  tests: DsaTest[];                                   // open tests (saturday <= today), newest first; [] before the first one opens
  now: string;                                        // server time (ISO), to correct the client's countdown
}
interface DsaTest {
  n: number; saturday: string;                        // 1 = first Saturday with a read DSA chapter; numbered apart from the Backend tests
  status: "ready" | "running" | "finished";
  durationMin: number;                                // 90
  xp: number;                                         // 100, split over the problems (see rules)
  startedAt: string | null; endsAt: string | null;    // null while ready; endsAt = startedAt + 90 min
  finishedAt: string | null;
  checkedAt: string | null;                           // the last LeetCode check of this test (successful or not), null before the first
  lastError: string | null;                           // the last check's failure; null after a successful check
  xpEarned: number | null;                            // the test's own XP once finished (0 for 0 solved), null before
  problems: DsaTestProblem[];                         // min(4, unsolved test-only pool), may be [] (D65, D68); ready = live pick, started = frozen at Start; easy, medium, hard order
}
interface DsaTestProblem {
  slug: string | null; title: string | null; url: string | null;  // null while ready (hidden until Start); url = https://leetcode.com/problems/<slug>/
  difficulty: "easy" | "medium" | "hard";
  chapter: { slug: string; title: string };           // the DSA chapter it comes from
  solvedAt: string | null;                            // the LeetCode AC time inside the test window; null = not solved (yet)
}
// POST /api/weekend/dsa/<saturday>/start and /check
type DsaTestResult = DsaTest & {
  xpAwarded: number;                                  // XP earned by this call: problems newly marked done + the test's own XP when it finished now
  now: string;                                        // server time (ISO)
};

// GET /api/stats
interface Stats {
  xp: number;                                  // total XP, all subjects
  streak: { current: number; longest: number; activeToday: boolean; today: string; timeZone: string };  // global
  subjects: {
    slug: string; title: string;
    topicCount: number; read: number; percent: number;
    must: { total: number; read: number; percent: number };  // MUST topics of this subject
    next: { slug: string; title: string; available: boolean } | null;  // this subject's frontier ("Continue learning"); available false = not written yet; null when every chapter of the subject is read
  }[];                                         // subject order
  categories: { subject: string; slug: string; title: string; topicCount: number; read: number; percent: number }[];  // subject order, then course order
  exercises: { solved: number; available: number };
  problems: { done: number; total: number; neetcode150: { done: number; total: number } };  // practice problems only (test-only excluded, D65)
}
```
- **Unlocking** (computed, not stored, D20, per subject D26): each subject has its own sequence and its own frontier; progress in one subject never locks or unlocks the other. Within a subject the sequence is ALL its chapters (every curriculum topic, written or not) in course order = `categories.position`, then `chapters.position`; unwritten topics are not skipped. A chapter is unlocked iff it is read, or it is the first unread chapter in that order (the **frontier**). `locked = !unlocked`. So exactly one unread chapter is open; read chapters always stay open. If the frontier is unwritten (`available: false, locked: false`) the learner waits there and every later chapter stays locked. Completing = marking read; exercises are not required. Unwritten chapters still return 404 (checked before `locked`).
- **Done** = a chapter marked read; `percent = round(100 * read / topicCount)` (unwritten topics count as not done). MUST `total` = sum of `mustCount` over the subject's categories. Problems do not affect unlocking or chapter `percent`.
- **XP**: chapter read = the chapter's frontmatter `xp`; first AC of an exercise = its `problem.md` `xp`; first time a LeetCode problem is marked done (by hand, by sync or by a DSA test check; test-only problems only by sync or check) = its `xp`; a weekend test = 100; a finished DSA weekend test = its share of 100 (see **DSA weekend tests**). Each awarded once (D9): unmarking keeps the XP, re-marking awards 0. A plan reset (D61) deletes the user's `xp_events`, so after it everything can be earned again.
- **LeetCode sync** (D29): fetches the linked user's recent accepted submissions (LeetCode's public GraphQL `recentAcSubmissionList`, at most ~20, no credentials) and marks every one whose `titleSlug` is a known problem as done, ignoring chapter locks. A problem unmarked by hand is marked again if it is still in that recent list.
- **90-day plan** (D32): per subject the units in course order are, for Backend, every chapter (written or not; its exercises are listed on the chapter's day) and, for DSA, each chapter followed by its practice problems (problem `position` order; test-only problems are left out, D65). Unit `i` (0-based) of `n` goes to day `floor(i * 90 / n) + 1`. An item's done time is `chapter_progress.read_at`, the first AC `submissions.created_at`, or `problem_progress.done_at`; it counts toward day D when `dayOf(doneAt) <= D`.
- **Weekend tests** (D48): a chapter read on day D (D15 zone) belongs to the test of the first Saturday on or after D. Tests are numbered from the first Saturday with a read Backend chapter and there is one for every Saturday since, read chapters or not. A test opens on its Saturday (and can still grow until that day ends). Questions for test `n`: let `pool` be the topics read up to that Saturday that have a weekend file, ordered by `read_at` then course order; take `min(5, pool.length)` consecutive topics from index `5 * (n - 1) % pool.length`, wrapping around. Topics without a weekend file are left out of `tasks` and `pool` (so adding a missing file can change the questions of past tests), but `next.topics` counts them. XP: 100 per test, once, reason `weekend_done`.
- **DSA weekend tests** (D62, D63): a second kind of weekend test, timed, on LeetCode; same week rule and zone as above, but with DSA chapters. Tests are numbered from the first Saturday with a read DSA chapter, one for every Saturday since (read chapters or not); a test opens on its Saturday and a past test can be started any time. At most one test per user runs at a time (a partial unique index enforces it).
  - **Pool** (D65, D68): the test-only problems (`content/test-problems.json`) of the DSA chapters read on or before that Saturday (`readDay <= saturday`), minus every one the user has solved (has a `problem_progress` row now). Practice problems (`problems.json`) are never picked, solved or not: they belong to the curriculum. There is no fallback.
  - **Pick** (`pickProblems`, `web/src/server/dsa-test.ts`): `min(4, pool)` problems, aiming for 1 easy, 2 medium, 1 hard. Four steps, each stopping once 4 are picked: (1) problems whose difficulty still has room in the mix, first from that week's chapters, then from earlier chapters; (2) problems of any difficulty, same order. Fewer than 4 in the pool = a shorter test (XP still 100 split over them); none = `problems: []` while ready, and Start answers 400.
  - **Order within a step**: chapters take turns (round-robin): each turn goes to the chapter with the fewest picks so far among those with a fitting problem, ties in course order rotated to start at chapter `week % chapterCount` of the step's chapters (week = whole weeks from 1970-01-01 to the Saturday, so the start moves weekly), and takes that chapter's first remaining fitting problem in problem order. Listed easy, medium, hard (pick order within a difficulty). Deterministic; computed live while `ready` (so marking problems done can change it), frozen into the attempt at Start.
  - **Clock**: `startedAt` = Start time truncated to whole seconds (LeetCode timestamps are seconds), `endsAt = startedAt + 90 min`. A problem counts as solved iff LeetCode's `recentAcSubmissionList` has an AC of its slug with `startedAt <= timestamp <= endsAt` (the AC's time counts, not the check's); `solvedAt` = the earliest such AC and never changes once set.
  - **Ending**: a test finishes at the first successful check that finds every problem solved, or that runs 2 minutes or more after `endsAt` (grace for LeetCode's list to catch up). `GET /api/weekend/dsa` runs that check for an overdue running test, so closing the tab is fine. **Caveat**: the recent list holds only the ~20 latest ACs of the account, so a test left unchecked while more than ~20 newer ACs are made can miss a solve that dropped out of the list.
  - **XP**: on finishing, `floor(100 / total) * solved`, plus the remainder `100 - floor(100 / total) * total` when every problem is solved (4 problems: 25 each; 3: 33, 33, 34), reason `dsa_test_done`, `weekend` = the Saturday, once. 0 solved awards nothing (no `xp_events` row, no streak day). Every AC a check sees is also recorded exactly like the LeetCode sync (problem marked done, its XP dated at the submission).
  - **Rate**: the client polls `check` every 15 s, on its Submitted button and when the tab becomes visible; the server calls LeetCode at most once per 5 s per test (`checked_at` is claimed with a conditional update before the call, so concurrent requests can't both call). Checks use the currently linked username. Honour system: the learner could change the link, as with the Backend "done".
- **Streak**: a day counts when XP is earned on it (first read of a chapter, first AC of an exercise, first mark of a problem, first mark of a weekend test, a finished DSA test with at least 1 solve). For a problem marked by sync, the day is the LeetCode submission's day, not the sync's. `current` = run of consecutive days ending today, or ending yesterday if nothing yet today (it is still alive until the day ends); otherwise 0. Day boundary: D15.

## Database schema summary (owner: backend)
Tables, key columns, and relations only; details in `web/src/db/schema.ts`, migrations in `web/drizzle/`. Multi-user (D35; migration 0005 deleted the earlier single-user progress). Postgres columns are snake_case, TS fields camelCase. All timestamps are `timestamptz`. Progress FKs to content tables are ON DELETE NO ACTION, so a re-seed can't silently delete progress. Every progress table has `user_id` text NOT NULL -> `user.id` ON DELETE CASCADE (D35): deleting a user deletes their history.

**Seed** (`pnpm -F web db:seed`, re-runnable): upserts by slug from `content/subjects.json`, `content/categories.json`, `content/problems.json` (fails unless exactly 150 entries have `neetcode150: true`), `content/test-problems.json` (optional: a missing file only warns), the topic tables in `.claude/context/curriculum.md` (rows `| # | ★ | Topic | ... | slug |` under `## NN Title (\`category-slug\`, ...)`), chapter frontmatter, `content/glossary.json` and exercise `problem.md` + `tests.json` (validated with the judge's `loadExercise`). `content/weekend/*.md` is only validated, not stored: the API reads those files directly. It fails without writing anything if a file is invalid or curriculum counts disagree with `categories.json`. Stale rows are deleted only when nothing references them (D16).

| Table | Key columns | Notes |
|-------|-------------|-------|
| `subjects` | `slug` text PK, `title`, `position` | Synced from `content/subjects.json`. |
| `categories` | `slug` text PK, `subject` (= subjects.slug, no FK, default `backend`), `title`, `position` (course order within the subject), `topic_count`, `must_count` | Synced from `content/categories.json`. |
| `chapters` | `id` serial PK, `slug` unique, `title`, `category` (= categories.slug, no FK), `is_must`, `position` (order within category), `available`, `xp`, `summary` (null), `reading_minutes` (null), `definition` (null), `created_at`, `updated_at` | One row per curriculum topic (D16). `available` = the chapter file exists; `summary`/`reading_minutes` are null until then, `xp` defaults to 20 MUST / 10 other. `definition` comes from `content/glossary.json` (any topic, written or not). The body stays in the file. |
| `exercises` | `id` serial PK, `slug` unique, `chapter_id` -> chapters, `title`, `position` (index in the chapter's `exercises` list, 1000 if unlisted), `difficulty`, `xp`, `created_at`, `updated_at` | Synced from `content/exercises/<slug>/problem.md` (dirs without `problem.md` are skipped). |
| `chapter_progress` | PK (`user_id`, `chapter_id`), `chapter_id` -> chapters, `read_at` | One row per (user, chapter marked read). |
| `submissions` | `id` serial PK, `user_id`, `exercise_id` -> exercises, `code`, `verdict` (overall AC/WA/TLE/MLE/RE/CE, null = pending), `results` jsonb (the whole JudgeResult, null = pending), `created_at`, `judged_at` | Index (`user_id`, `exercise_id`, `created_at`). Inserted before judging, updated with the verdict after. An exercise is solved for a user iff they have a submission with verdict AC. |
| `problems` | `id` serial PK, `slug` unique (LeetCode titleSlug), `chapter_id` -> chapters, `title`, `difficulty`, `position` (order within the chapter = file order), `neetcode150`, `test_only` (bool, default false), `xp`, `created_at`, `updated_at` | Synced from `content/problems.json` (`test_only` false) and `content/test-problems.json` (`test_only` true, `neetcode150` false, `position` after the chapter's practice problems, migration `0009_test_only_problems`, D65); `xp` from difficulty (10/20/30). A slug that moves between the two files flips `test_only` on the next seed (progress kept). Test-only rows appear only in DSA weekend tests and in the LeetCode sync/test check (which mark them done with XP), never in chapter detail/list problem counts, problem books, `Stats.problems`, the 90-day plan or `PUT /api/problems/<slug>/done` (404). |
| `problem_progress` | PK (`user_id`, `problem_id`), `problem_id` -> problems, `done_at` | One row per (user, problem currently marked done); unmarking deletes the row. |
| `leetcode_account` | `user_id` PK, `username`, `synced_at`, `last_error` | The user's linked LeetCode username and sync status. No credentials. |
| `study_plan` | `user_id` PK, `start_day` date | The user's 90-day plan day 1 (D32); no row = not started. |
| `activity_days` | PK (`user_id`, `day` date), `created_at` | One row per calendar day with activity; streak = run of consecutive days. A day is recorded when XP is earned; day boundary/timezone: D15. |
| `solution_reveals` | (`user_id` -> user cascade, `exercise_id` -> exercises) PK, `revealed_at` | One row per exercise whose solution the user revealed (D38). |
| `xp_events` | `id` serial PK, `user_id`, `amount`, `reason` (`chapter_read`, `exercise_solved`, `problem_done`, `weekend_done`, `dsa_test_done`), `chapter_id` -> chapters (nullable), `exercise_id` -> exercises (nullable), `problem_id` -> problems (nullable), `weekend` date (nullable, the test's Saturday: for `weekend_done` this row is also the test's "done" record; `dsa_test_done` uses it too), `created_at` | Total XP = sum(amount) per user. UNIQUE NULLS NOT DISTINCT (user_id, reason, chapter_id, exercise_id, problem_id, weekend): each award happens at most once per user. |
| `dsa_test_attempts` | PK (`user_id`, `saturday` date), `started_at`, `ends_at`, `problems` jsonb, `checked_at` (null), `last_error` (null), `finished_at` (null = running) | One row per started DSA weekend test (D62), migration `0008_dsa_tests`. `problems` = `{ problemId, slug, title, difficulty, chapterSlug, solvedAt: string \| null }[]`, frozen at Start (no FK to `problems`). Partial UNIQUE index `dsa_test_attempts_one_running` on (`user_id`) WHERE `finished_at IS NULL`: one running test per user. Deleted by a plan reset (D61). |
| `user` | `id` text PK, `name`, `email` unique, `email_verified`, `image`, `created_at`, `updated_at` | Better Auth. |
| `session` | `id` text PK, `token` unique, `user_id` -> user (cascade, indexed), `expires_at`, `ip_address`, `user_agent`, timestamps | Better Auth. |
| `account` | `id` text PK, `user_id` -> user (cascade, indexed), `account_id`, `provider_id` (`credential` = email+password, `google`, `github`), `password` (hash), OAuth tokens, `scope`, timestamps | Better Auth. |
| `verification` | `id` text PK, `identifier` (indexed), `value`, `expires_at`, timestamps | Better Auth (OAuth state etc.). |

## Exercise & test-case format (owner: judge; content writes files in this format)

One directory per exercise: `content/exercises/<slug>/`, slug = kebab-case, unique.

| File | Contents |
|------|----------|
| `problem.md` | Statement shown to the learner (Markdown). Frontmatter/metadata fields are content's call (see Chapter content format); the judge never reads this file. |
| `starter.js` | Code pre-filled in the editor. CommonJS. Must define the entry function and end with `module.exports = { <entry> };`. |
| `tests.json` | Entry name, limits and test cases (below). The only file the judge reads. |

**How a solution is called.** The submission is one CommonJS file. The judge `require`s it, takes `module.exports[entry]`, and for each case calls `await entry(...args)` (so `async` functions and returned Promises work). The return value is serialized with `JSON.stringify` inside the sandbox and compared outside it. Each case runs in a fresh worker thread, so module-level state does not leak between cases. `console.log`/`console.error` output is captured (8 KB per case) and shown for visible cases.

**`tests.json`:**
```json
{
  "entry": "sumPositive",
  "timeLimitMs": 1000,
  "memoryLimitMb": 128,
  "cases": [
    { "args": [[1, -2, 3]], "expected": 4 },
    { "args": [[]], "expected": 0 },
    { "args": [[-1, -5]], "expected": 0, "hidden": true }
  ]
}
```
- `entry` (required): name of the exported function, a valid JS identifier.
- `timeLimitMs` (optional, default 1000, max 10000): per-case limit, measured from the call to the settled result.
- `memoryLimitMb` (optional, default 128, max 512): per-case V8 heap limit. The container gets this + 128 MB for Node itself.
- `cases` (required, 1..100): `args` is a JSON array spread as the arguments; `expected` is any JSON value; `hidden` (default `false`) hides args/expected/actual/logs/error from the learner (verdict and time are still shown). Put 1–3 visible examples first, then hidden cases covering edge cases.

**Comparison.** `util.isDeepStrictEqual(JSON.parse(JSON.stringify(actual)), expected)`: exact deep equality on JSON values; object key order does not matter, array order does. Consequences authors must know: `undefined`, `NaN`, `Infinity` all become `null`; `Map`/`Set`/class instances serialize as `{}`, so return plain objects/arrays; floats compare exactly (round in the problem spec, e.g. "rounded to 2 decimals"); if order is not part of the answer, ask for sorted output. A return value that cannot be serialized (BigInt, circular) is a Runtime Error.

**Stateful exercises** (rate limiter, LRU cache, idempotency store...): have the entry take a list of operations and return the list of results, e.g. `run([["set","a",1],["get","a"]]) -> [null, 1]`, and implement the class inside the solution file.

## Judge interface (owner: judge)

Package `judge` (pnpm workspace, TS source, `judge/src/index.ts`). The web submit route calls it; submitted code runs only in a throwaway Docker container (D3, D7), never in the Next.js process.

```ts
import { runSubmission, type JudgeResult } from "judge";
const result = await runSubmission("/abs/path/content/exercises/<slug>", code);
// or: runSubmission(parsedTestsJson, code)
```
- `runSubmission(exercise: string | Exercise, code: string): Promise<JudgeResult>`. A string is the exercise directory; `tests.json` is read from it. `Exercise` is the parsed `tests.json` shape above.
- Rejects (throws) only on infrastructure problems: invalid `tests.json`, code over 64 KB, Docker not reachable, image `node:24-alpine` missing (`docker pull node:24-alpine`), or any other failure before the sandbox harness started (message starts `Judge sandbox did not start`). Every learner-caused failure is a verdict, never a throw.
- Synchronous per request; one container per submission, ~1 s overhead plus case run time.
- Also exported: `loadExercise(dir)`, `validateExercise(obj)` (same checks `runSubmission` does; throw `Invalid tests.json: ...`), handy for the seed script to reject bad exercises early.
- Consuming from Next.js: `transpilePackages: ["judge"]`, Node.js runtime only.

```ts
type Verdict = "AC" | "WA" | "TLE" | "MLE" | "RE" | "CE";
interface CaseResult {
  index: number;            // position in tests.json cases
  hidden: boolean;
  verdict: Verdict;
  timeMs: number | null;    // null if the case never finished (killed)
  // only when hidden === false:
  args?: unknown[];
  expected?: unknown;
  actual?: unknown;         // present when the function returned
  logs?: string;            // captured console output, truncated to 8 KB
  error?: string;           // RE/TLE/MLE detail, e.g. the thrown error's stack
}
interface JudgeResult {
  verdict: Verdict;         // "AC" iff every case is AC; else CE, or the first non-AC case's verdict
  passed: number;           // count of AC cases
  total: number;
  timeMs: number;           // max case time
  memoryKb: number | null;  // peak RSS of the sandbox Node process (includes ~40 MB Node baseline); null if killed
  compileError?: string;    // set when verdict === "CE" (then cases is [])
  cases: CaseResult[];
}
```
Verdict meanings: **CE** the file does not parse; **RE** it threw, rejected, called `process.exit`, the entry is not an exported function, the return value is not serializable, or output exceeded the 1 MB sandbox cap; **TLE** over `timeLimitMs`; **MLE** over `memoryLimitMb` heap or the container memory limit; **WA** returned a different value; **AC** equal.

## Chapter content format (owner: content)
Human-readable topic list: `.claude/context/curriculum.md` (all 129 Backend topics, slugs, MUST flags).

**Layout**
```
content/
  subjects.json                                # the subjects (backend, dsa), see below
  categories.json                              # every category of every subject, see below
  problems.json                                # DSA LeetCode problems, see below
  test-problems.json                           # DSA LeetCode problems for weekend tests only, see below
  glossary.json                                # one-line definition per topic slug, see below
  chapters/<category-slug>/<topic-slug>.md     # one file per chapter
  weekend-project.md                           # weekend tests: the project brief, see below
  weekend/<topic-slug>.md                      # weekend tests: one task + question per Backend topic, see below
  assets/<topic-slug>/<file>.(svg|png|webp)    # images, only when Mermaid can't express it
  exercises/...                                # layout defined by judge in "Exercise & test-case format"
```
A chapter file exists only once it is written; topics without a file are "not yet available".

**`content/subjects.json`**: array, in display order.
```json
[{ "slug": "backend", "title": "Backend + System Design", "order": 1 }, { "slug": "dsa", "title": "DSA", "order": 2 }]
```

**`content/categories.json`**: array, grouped by subject, each subject in course order. `order` restarts at 1 in each subject; `subject` must be a slug from `subjects.json`.
```json
[{ "subject": "backend", "slug": "backend-architecture", "title": "Backend Architecture", "order": 1, "topicCount": 12, "mustCount": 4 }]
```
The curriculum topic tables for every subject live in `.claude/context/curriculum.md` (DSA under a `# DSA` part, same table shape). Category and topic slugs are unique across all subjects.
`topicCount`/`mustCount` are the totals from the curriculum (including unwritten chapters), so "% done per category" can use them as the denominator.

**`content/glossary.json`**: an object mapping topic slug to a one-line definition, in course order.
```json
{ "saga-pattern": "A sequence of local transactions across services, where each step has a compensating action that undoes it if a later step fails." }
```
Plain text (no Markdown), one sentence, at most 200 characters, says what the term *is* (not "In this chapter..."). Every curriculum topic should have an entry; the seed fails on a key that is not a curriculum slug, on an empty or over-long value, and warns (does not fail) on a missing topic. The reader shows it in a side panel when a `/chapters/<slug>` link is clicked, and on the `/glossary` page.

**`content/problems.json`**: array of DSA LeetCode problems, in course order (a problem's position in its chapter = its order in this file).
```json
[{ "slug": "two-sum", "title": "Two Sum", "difficulty": "easy", "chapter": "hash-maps", "neetcode150": true }]
```
- `slug`: the exact LeetCode titleSlug (the URL is `https://leetcode.com/problems/<slug>/`; LeetCode sync matches on it), unique.
- `chapter`: a topic slug of a `dsa` category in the curriculum (written or not). Each problem belongs to exactly one chapter, the one that teaches its pattern.
- `difficulty`: LeetCode's `easy` | `medium` | `hard`. XP is derived (10/20/30), not written here.
- `neetcode150`: true for the NeetCode 150 list; exactly 150 entries are true (the seed checks). The others are extra entry-level classics.

**`content/test-problems.json`** (D65): array of DSA LeetCode problems used only in DSA weekend tests, in course order (order within a chapter = file order, after the chapter's practice problems). Optional: a missing file means no test-only problems (the seed warns).
```json
[{ "slug": "contains-duplicate-ii", "title": "Contains Duplicate II", "difficulty": "easy", "chapter": "hash-maps" }]
```
- Same fields and rules as `problems.json` minus `neetcode150` (`slug` exact LeetCode titleSlug, unique in the file; `title` required; `chapter` a topic slug of a `dsa` category; `difficulty` `easy` | `medium` | `hard`, XP derived). Free problems only (no premium), at least 8 per DSA chapter.
- The seed fails on a bad or duplicate slug, a missing title, an unknown or non-DSA chapter, a bad difficulty, or a slug that is also in `problems.json`.
- Never shown in chapter practice, problem books, stats or the 90-day plan, and can't be marked by hand; a LeetCode sync or DSA test check still marks them done (with XP), which takes them out of later tests.

**Chapter file**: UTF-8 Markdown with YAML frontmatter between `---` lines. All fields required unless marked optional.

| Field | Type | Meaning |
|-------|------|---------|
| `title` | string | Display title, e.g. `Idempotency` |
| `slug` | string | kebab-case, unique across the course, equals the filename without `.md`. Stable: progress is keyed on it |
| `category` | string | a `slug` from `categories.json`; equals the parent directory name |
| `order` | integer | topic number within the category (from the screenshots), 1-based |
| `must` | boolean | ★ MUST (asked in interviews) |
| `xp` | integer | XP for marking the chapter read: 20 if `must`, else 10 |
| `summary` | string | one sentence for cards and lists |
| `readingMinutes` | integer | estimated reading time |
| `exercises` | string[] | exercise slugs (judge format), in suggested order; `[]` if none |

Example:
```yaml
---
title: Idempotency
slug: idempotency
category: api-design
order: 4
must: true
xp: 20
summary: Make retries safe so a request applied twice has the same effect as once.
readingMinutes: 25
exercises: []   # e.g. [idempotency-key-store] once that exercise exists
---
```

**Body**: CommonMark + GitHub-flavored Markdown (tables, task lists, strikethrough). No raw HTML. The frontmatter `title` is the page title, so the body starts at `##` (H2) headings. Standard sections, in this order (extra H2/H3 sections allowed in between): `## TL;DR`, the core explanation, `## Real-world examples`, `## Trade-offs`, `## Common pitfalls`, `## Interview questions`, `## Further reading`.
- **Backend chapters** end with `## Hands-on practice` (D42), after `## Further reading`, as the last H2: one practical task the learner does on their own machine (Node.js 24, and Postgres/Redis/Docker only when the topic needs them). It is not judged and earns no XP. Shape: a one-paragraph goal, `### Setup`, `### Steps` (numbered), `### Done when` (a GFM task list of checks the learner can verify themselves), optional `### Stretch`. Never include the solution.
- **DSA chapters** (D28): `exercises: []` (no judged exercises), and these standard sections instead: `## TL;DR`, the core explanation (diagrams plus a JavaScript template of the technique), `## Complexity`, `## Recognizing the pattern`, `## Common pitfalls`, `## Interview talking points` (how to explain the approach and its trade-offs out loud, as bullets, not Q&A), `## Further reading`. Do not list the practice problems in the body: the reader renders them from `problems.json` after the text. Scope is entry-level interview readiness, not competitive programming.
- **Diagrams**: fenced code blocks with language `mermaid`; the reader renders them client-side with Mermaid. Every diagram is followed by a one-line plain-text caption in italics (`*Figure: ...*`) so it still reads if rendering fails.
- **Code**: fenced blocks with a language tag (`js`, `ts`, `sql`, `http`, `bash`, `json`, `yaml`).
- **Images**: `![alt text](/content-assets/<topic-slug>/<file>.svg)`. The web app serves `content/assets/**` at `/content-assets/**`. Alt text is required.
- **Interview questions**: each is a `### Q: <question>` heading followed by the model answer as normal paragraphs/lists.
- **Links to other chapters**: `[text](/chapters/<topic-slug>)`; clicking one opens a glossary side panel for that topic (definition, status, and a link to the chapter when it is unlocked), so linking to unwritten or locked topics is fine.

**Exercise `problem.md` metadata** (the judge's section defines the directory and the other files): YAML frontmatter, then the statement in the same Markdown dialect as chapters (starts at `##`).

| Field | Type | Meaning |
|-------|------|---------|
| `title` | string | Display title |
| `slug` | string | equals the exercise directory name |
| `chapter` | string | slug of the chapter it belongs to (that chapter lists it in `exercises`) |
| `difficulty` | `easy` \| `medium` \| `hard` | |
| `xp` | integer | XP for the first AC: easy 30, medium 50, hard 80 |

`content/exercises/<slug>/solution.js` is the reference solution content uses to verify `tests.json`. It is sent to a learner only after they choose to reveal it (`POST /api/exercises/<slug>/solution`, D38), which forfeits that exercise's XP and blocks further submissions.

**Weekend tests** (D48): one project, a ticket booking platform, that grows by one feature per Backend topic. The learner builds it on their own machine (Node.js 24).
- `content/weekend-project.md`: the brief shown above every test. Plain Markdown, no frontmatter, starts at `##`: goal, stack, setup, ground rules (earlier features keep working; MUST topics are required, the others are stretch goals).
- `content/weekend/<topic-slug>.md`: filename = a Backend curriculum slug. Frontmatter has one field, `question` (string, plain text, at most 400 characters): a system design question about the platform that needs this topic. The body is the task in the chapter Markdown dialect, without H1/H2 (the page prints the topic title): what to build and why, then a last heading `### Done when` with a GFM task list of 2 to 5 checks the learner can run themselves.
- A task takes about 30 to 60 minutes and never needs a topic that comes later in the course order (categories.json `order`, then topic number). It may rely on any earlier task. Never include the solution. Storage is in memory behind a repository interface until `data-modeling-schema-design` moves it to Postgres.
- The seed fails on a filename that is not a Backend topic, a missing or over-long `question`, or an empty body, and warns about Backend topics without a file.
- Rules for "Done when" checks (batch 1 review): a curl that sends a body includes `-H 'content-type: application/json'`; a URL containing `?` is quoted; commands work in bash and zsh, pasted into an interactive shell (C3.10): no `#` comments in command blocks, neither full-line nor trailing (interactive zsh does not treat `#` as a comment; use a `: '...'` line or prose), no glob that may match nothing (zsh aborts), no reliance on word splitting of `$VAR` (zsh does not split), no `!<word>` inside double quotes (history expansion), and leftover workers are stopped with `pkill -f 'node workers/<name>' || true`, never through stale pid files. Every limit, timeout or size a check depends on is a setting (environment variable) so the check does not wait or loop for a long time. A check fails when the feature is missing, and states its starting state when it uses exact numbers (for example "on a show with no earlier seat changes"). Earlier tasks' checks still pass after a later task, or the later task says exactly what it changes about them (for example "from now on use `acurl` for these routes").
- Rules from the batch 2 review: checks are command blocks a learner can paste and run in order on one fresh server, with the expected output next to them; the text names every setting and every restart they need (an inline code span like `RESET_DB=1 SOME_SETTING=1 node src/app.js` marks a restart). Our own test runner extracts the commands and expected values from the Markdown and uses only settings the text names. Each check fails if the thing it is about is removed (try it), not only if the whole feature is missing. Security advice in a task is never weaker than the chapter's.
- Database tasks (database-design): `data-modeling-schema-design` moves the storage to Postgres (Docker, port 5440, helper `sql`); from then on "freshly started server" means a start with `RESET_DB=1`, because data survives a restart. Performance checks compare query plans or query counts, never wall-clock time. Race checks (ACID, isolation, locking, pooling) use a named delay setting (`HOLD_DELAY_MS`, `EDIT_DELAY_MS`, `LOCK_DELAY_MS`, `DB_DELAY_MS`) and fail without the fix; they read proof from the response codes, from `docker logs ticketing-pg --since <time>` (`could not serialize access`, `deadlock detected`) or from `pg_stat_*`. Plan checks print node types of `EXPLAIN (FORMAT JSON)`; count checks use the `X-Query-Count` header. A task that needs an extra container names it and a port (`ticketing-pg-r1` on 5441 for the follower, never 5432, 5434 or 3000) and says how to remove it. A setting that an earlier check needs raised (`MAX_SEATS_PER_SHOW=1000`) is added to the learner's `export` line by the task that introduces the rule.
- Dependency rule and processes (D-D, D-A of the outline): a MUST task depends only on earlier MUST tasks plus the two backbone tasks `data-modeling-schema-design` and `database-migrations` (stretch in the course, required by everything after them); a stretch task may depend on any earlier task and names the stretch ones it needs in its first paragraph. A task never assumes the output of another stretch task. Extra processes (a gateway, a registry, a worker) are written as the sentence "In another terminal, run `node <folder>/server.js`" with one inline code span per process (settings may prefix it, like a restart); the text says which processes each check needs, and a check that starts a throwaway process itself starts it with `&`, polls for it with a bounded loop (no fixed sleeps for effects) and stops it again.
- Auth tasks (auth-security): the first auth task decides which routes stay public and how earlier checks are run (shell helpers `login` and `acurl` with a seeded user's token); later tasks keep to it and extend it only by saying so.
