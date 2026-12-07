# Contracts

The source of truth for every interface between agents. Whoever owns the interface keeps its section current in the same task that changes the code.

## REST API (owner: backend)
_None yet._

## Database schema summary (owner: backend)
Tables, key columns, and relations only; details in `web/src/db/schema.ts`, migrations in `web/drizzle/`. Single learner, no users table. Postgres columns are snake_case, TS fields camelCase. All timestamps are `timestamptz`. User-state FKs are ON DELETE NO ACTION, so a re-seed can't silently delete progress.

| Table | Key columns | Notes |
|-------|-------------|-------|
| `chapters` | `id` serial PK, `slug` unique, `title`, `category`, `is_must`, `position` (order within category), `created_at`, `updated_at` | Metadata synced from `content/` by the seed; the body stays in the file. |
| `exercises` | `id` serial PK, `slug` unique, `chapter_id` -> chapters, `title`, `position` (order within chapter), `created_at`, `updated_at` | Metadata synced from `content/exercises/<slug>/`. |
| `chapter_progress` | `chapter_id` PK -> chapters, `read_at` | One row per chapter marked read. |
| `submissions` | `id` serial PK, `exercise_id` -> exercises, `code`, `verdict` (overall AC/WA/TLE/MLE/RE/CE, null = pending), `results` jsonb (per-test results as returned by the judge), `created_at`, `judged_at` | Inserted before judging, updated with the verdict after. An exercise is solved iff it has a submission with verdict AC. |
| `activity_days` | `day` date PK, `created_at` | One row per calendar day with activity; streak = run of consecutive days. Day boundary/timezone: decided in backend P2. |
| `xp_events` | `id` serial PK, `amount`, `reason` (e.g. `chapter_read`, `exercise_solved`), `chapter_id` -> chapters (nullable), `exercise_id` -> exercises (nullable), `created_at` | Total XP = sum(amount). UNIQUE NULLS NOT DISTINCT (reason, chapter_id, exercise_id): each award happens at most once. |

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
- Rejects (throws) only on infrastructure problems: invalid `tests.json`, code over 64 KB, Docker not reachable, image `node:24-alpine` missing (`docker pull node:24-alpine`). Every learner-caused failure is a verdict, never a throw.
- Synchronous per request; one container per submission, ~1 s overhead plus case run time.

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
Human-readable topic list: `.claude/context/curriculum.md` (all 128 topics, slugs, MUST flags).

**Layout**
```
content/
  categories.json                              # the 10 categories, see below
  chapters/<category-slug>/<topic-slug>.md     # one file per chapter
  assets/<topic-slug>/<file>.(svg|png|webp)    # images, only when Mermaid can't express it
  exercises/...                                # layout defined by judge in "Exercise & test-case format"
```
A chapter file exists only once it is written; topics without a file are "not yet available".

**`content/categories.json`**: array, in course order.
```json
[{ "slug": "backend-architecture", "title": "Backend Architecture", "order": 1, "topicCount": 12, "mustCount": 4 }]
```
`topicCount`/`mustCount` are the totals from the curriculum (including unwritten chapters), so "% done per category" can use them as the denominator.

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
- **Diagrams**: fenced code blocks with language `mermaid`; the reader renders them client-side with Mermaid. Every diagram is followed by a one-line plain-text caption in italics (`*Figure: ...*`) so it still reads if rendering fails.
- **Code**: fenced blocks with a language tag (`js`, `ts`, `sql`, `http`, `bash`, `json`, `yaml`).
- **Images**: `![alt text](/content-assets/<topic-slug>/<file>.svg)`. The web app serves `content/assets/**` at `/content-assets/**`. Alt text is required.
- **Interview questions**: each is a `### Q: <question>` heading followed by the model answer as normal paragraphs/lists.
- **Links to other chapters**: `[text](/chapters/<topic-slug>)`; the web app routes that to the chapter (by global slug).

**Exercise `problem.md` metadata** (the judge's section defines the directory and the other files): YAML frontmatter, then the statement in the same Markdown dialect as chapters (starts at `##`).

| Field | Type | Meaning |
|-------|------|---------|
| `title` | string | Display title |
| `slug` | string | equals the exercise directory name |
| `chapter` | string | slug of the chapter it belongs to (that chapter lists it in `exercises`) |
| `difficulty` | `easy` \| `medium` \| `hard` | |
| `xp` | integer | XP for the first AC: easy 30, medium 50, hard 80 |

`content/exercises/<slug>/solution.js` is the reference solution content uses to verify `tests.json`. It is never sent to the browser or the learner.
