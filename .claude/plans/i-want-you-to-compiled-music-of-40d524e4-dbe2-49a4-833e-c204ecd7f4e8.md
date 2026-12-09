# Plan 0003: Subjects (Backend + DSA) and an interview-ready DSA course

On approval, copy this file to `.claude/plans/0003-subjects-dsa.md` and point `progress.md` at it.

## Context
The app has one course (Backend, 10 categories, 128 topics). The user wants it split into **subjects**:
- **Backend**: the current course, unchanged (existing progress preserved).
- **DSA**: a new course aimed at entry-level interview readiness, not mastery. It has no in-app judged coding. Each chapter is theory that unlocks the next chapter, followed by the **LeetCode problems** for that chapter. Each category ends with a **Problem book** page listing every problem from its chapters. Problems link straight to LeetCode, and the learner ticks them done by hand. All **NeetCode 150** problems are included (required), plus a few extra classic entry-level problems.

User decisions (2026-12-09):
- Ticking a problem done awards XP once (easy 10, medium 20, hard 30) and counts toward the streak. Unticking keeps the XP; re-ticking awards nothing.
- DSA has no judged exercises. Chapters may end with short "interview talking points" (how to explain the approach and its complexity).
- Write all of the DSA content in this effort.
- **LeetCode sync by username plus manual tick.** LeetCode has no OAuth or official API and blocks iframes, so there is no embedding and no "log in with LeetCode". The app stores the learner's LeetCode username and pulls their recent accepted submissions from LeetCode's public, unofficial GraphQL endpoint. It never stores a password or cookie. The manual tick stays for older solves and for when LeetCode is unreachable.

## Design (contracts first: coordinator updates `contracts.md` before delegating)

### Content (owner: content)
- `content/subjects.json` (new): `[{ "slug": "backend", "title": "Backend", "order": 1 }, { "slug": "dsa", "title": "DSA", "order": 2 }]`.
- `content/categories.json`: every entry gains `"subject"`. The existing 10 get `"backend"`. DSA categories are appended with `"subject": "dsa"`, and `order` restarts at 1 within each subject.
- `.claude/context/curriculum.md`: append a `# DSA` part with the same `## NN Title (\`slug\`, ...)` + `| # | ★ | Topic | Slug |` tables. The seed parser already handles this, and the Dockerfile already ships this file. DSA slugs must not collide with Backend slugs (D11).
- Proposed DSA category skeleton (NeetCode roadmap order, content finalises the chapters, about 50 in total): Foundations (Big-O, arrays and strings, recursion, sorting) → Arrays & Hashing → Two Pointers → Sliding Window → Stack (incl. monotonic) → Binary Search (incl. search on the answer) → Linked List → Trees (DFS/BFS, BST) → Tries → Heap / Priority Queue (top-k, two heaps) → Backtracking → Graphs (grid BFS/DFS, topo sort, union-find) → Advanced Graphs (Dijkstra, MST) → 1-D DP → 2-D DP → Greedy → Intervals → Math & Geometry → Bit Manipulation. ★ MUST marks the core interview patterns.
- `content/problems.json` (new), an array in course order:
  `{ "slug": "two-sum", "title": "Two Sum", "difficulty": "easy", "chapter": "hash-maps", "neetcode150": true }`
  `slug` = the LeetCode slug, URL = `https://leetcode.com/problems/<slug>/` (derived, not stored). `chapter` = a DSA curriculum topic. A problem's position within its chapter = file order. Each problem belongs to exactly one chapter: the one that teaches its pattern. The NeetCode 150 list is cross-checked against neetcode.io (via web-fetch), and the seed asserts exactly 150 `neetcode150: true`. Extras (about 20–30) are classic entry-level problems not in the 150 (e.g. Move Zeroes, Majority Element, Flood Fill, First Bad Version, Ransom Note).
- `content/glossary.json`: a one-line definition for every DSA topic (same rules).
- DSA chapter files: same frontmatter as Backend (`exercises: []`), under `content/chapters/<dsa-category>/`. Body sections: `## TL;DR`, core explanation (Mermaid diagrams plus a JS template for the pattern), `## Complexity`, `## Recognizing the pattern`, `## Common pitfalls`, `## Interview talking points`, `## Further reading`. Problems are **not** written in the Markdown: the UI renders them from `problems.json` after the theory.

### DB + API (owner: backend)
- Migration `0003_subjects_problems`:
  - `subjects` (slug PK, title, position)
  - `categories.subject` text NOT NULL DEFAULT `'backend'` (existing rows migrate as-is)
  - `problems` (id serial, slug unique, chapter_id → chapters, title, difficulty, position, neetcode150 bool, xp)
  - `problem_progress` (problem_id PK → problems, done_at)
  - `xp_events.problem_id` nullable FK, with the unique constraint widened to `(reason, chapter_id, exercise_id, problem_id) NULLS NOT DISTINCT`
- Seed (`web/src/db/seed.ts`): read `subjects.json`, then `categories.subject` (must exist in subjects), then `problems.json`. The `problems.json` parser goes in a pure `web/src/server/problems.ts` with a node:test, following `parseGlossary` in `server/glossary.ts`. It checks for unique slugs, that the chapter is a curriculum topic in a `dsa` category, a valid difficulty, and exactly 150 NC150 problems. XP comes from difficulty. Stale problems are deleted only if they have no progress or xp_events, the same rule as exercises.
- Unlocking per subject: `unlockedChapterIds` in `server/unlock.ts` keeps one frontier **per subject** (`CourseRow` gains `subject`). `courseChapters()` in `server/queries.ts` selects `categories.subject` and orders by subject position, then category, then chapter. Update `unlock.test.ts`. This means DSA's first chapter is open without finishing Backend.
- `awardXp` (`server/xp.ts`): reason adds `"problem_done"` plus `problemId`.
- Endpoints:
  - `GET /api/chapters`: adds `subjects[]`, a `subject` on each category, and `problems: { total, done }` on each ChapterSummary.
  - `GET /api/chapters/<slug>`: adds `subject` and `problems: Problem[]`, where `Problem = { slug, title, difficulty, url, neetcode150, xp, done }`.
  - **New** `GET /api/categories/<slug>/problems` (Problem book): `{ category: { slug, title, subject }, chapters: [{ slug, title, available, locked, problems: Problem[] }] }`. Locked chapters are still listed.
  - **New** `PUT /api/problems/<slug>/done` with body `{ done: boolean }` returns `{ done, xpAwarded }`. It returns 404 for an unknown problem and 403 `locked` if the problem's chapter is locked (reuse `assertUnlocked`). `done: false` deletes the progress row and keeps the XP.
  - **LeetCode sync** (`server/leetcode.ts`):
    - Storage: a single-row table `leetcode_account` (username, synced_at, last_error), in the same migration.
    - Fetch: `POST https://leetcode.com/graphql` with `recentAcSubmissionList(username, limit: 20)` and `AbortSignal.timeout(10_000)`.
    - Parse: a pure `parseRecentAc(json)` that validates the shape (trust boundary) and returns `{ titleSlug, timestamp }[]`, with a node:test.
    - Match: by `titleSlug` against `problems.slug`. Each matched problem not yet done gets a `problem_progress` row plus `awardXp(problem_done)`. The streak day comes from the submission's timestamp, not the sync day, so `awardXp` gains an optional `at: Date` that goes to `dayOf(at)`.
    - Locks: sync ignores chapter locks, because it records what really happened on LeetCode. The manual tick still respects them.
    - Re-ticking: a problem unticked by hand gets re-ticked by the next sync if it is still in the recent list. That is accepted.
    - Endpoints:
      - `GET /api/leetcode` returns `{ username, syncedAt, lastError }`.
      - `PUT /api/leetcode` with `{ username }` (validated `^[A-Za-z0-9_-]{1,40}$`, or `null` to unlink) saves the name, then syncs.
      - `POST /api/leetcode/sync` returns `{ matched: string[], xpAwarded, syncedAt }`. If the last sync was under 60 s ago, it returns `matched: []` without fetching. It returns a new error code `leetcode_unavailable` (502) when LeetCode fails or changes shape, and stores `last_error`.
  - `GET /api/stats`: `xp` and `streak` stay global. `next` and `must` move into `subjects: [{ slug, title, topicCount, read, percent, must, next }]`. Categories gain `subject`. Adds `problems: { done, total, neetcode150: { done, total } }`.

### UI (owner: frontend)
- **Subject tabs** (Backend | DSA) on the Skill map (`/chapters?subject=dsa`, default `backend`; read inside `<Suspense>` as D14 requires). The curriculum filters `/api/chapters` by subject and takes "Up next" from `stats.subjects[x].next`.
- **Dashboard**: global XP and streak, then one block per subject (progress ring, MUST %, Continue learning). DSA also shows `problems done / total` and `NC150 x/150`.
- **ChapterView**: after the Markdown and before "Mark read", a "Practice problems" list. Each row has a difficulty pill, the title as an external LeetCode link (`target="_blank" rel="noopener noreferrer"`), an NC150 badge, and a "done" checkbox (PUT, then `mutate` stats/chapters/detail, reusing the XP pop). Below it, a link: "All <category> problems →".
- **Problem book** `/problems/<category-slug>` (new `(site)/problems/[slug]/page.tsx` plus a component) reuses the same problem row, grouped by chapter. Locked chapters' rows are disabled with a lock. The header shows a done/total count. On the Skill map it is the last node of each DSA category ("Problem book · 9/30").
- **LeetCode panel** on the DSA dashboard block:
  - A username field (link/unlink), "Last synced X ago", a **Sync now** button, and a small error line when `lastError` is set (manual tick still works).
  - The Dashboard, Skill map (DSA tab) and Problem book call `POST /api/leetcode/sync` on load when linked and `syncedAt` is over 5 minutes old, then `mutate` stats, chapters and the book.
  - After a sync: a toast saying "Synced: 3 new problems, +60 XP".
  - A one-line note explaining that only your ~20 most recent accepted solves are visible, so you tick older ones by hand.
- Update `components/api.ts` types to match. Exercises UI stays untouched (empty for DSA).

### Judge
No changes.

## Execution (coordinator delegates; one commit per finished task, D6)
1. **Coordinator**: update `contracts.md` (everything above), append decisions D26 (subjects + per-subject frontier), D27 (LeetCode problems: manual tick + XP rule), D28 (DSA chapter format, no judge), D29 (LeetCode username sync via unofficial public GraphQL, no credentials stored, no iframe possible), and add tasks to `progress.md`.
   - Before step 2, the coordinator checks once that the endpoint answers: one `recentAcSubmissionList` request for the user's username. This needs the user's OK for outbound requests to leetcode.com, because the sandbox blocked an earlier probe. If LeetCode refuses server-side requests, drop the sync part and keep the manual tick.
2. **In parallel**:
   - `content` C1: subjects.json, categories.json subject field + DSA categories, DSA curriculum tables, problems.json (all NC150 + extras), DSA glossary entries.
   - `backend` B1: migration, seed, per-subject unlock, endpoints, tests.
   - `frontend` F1: subject tabs, dashboard blocks, chapter problems list, problem book page.
3. **Content chapters** (after C1): 4–5 parallel `content` agents, each owning a disjoint set of DSA categories (e.g. Foundations–Sliding Window / Stack–Trees / Tries–Advanced Graphs / DP–Greedy / Intervals–Bit), writing in course order. Agents only touch their own category dirs and their own lines in `progress.md`.
4. **Coordinator**: E2E check in Chrome (below), then commit.

## Verification
- `pnpm -F web test`: covers per-subject unlock, `parseProblems` (dup slug, bad chapter, NC150 ≠ 150 fail) and `parseRecentAc` (good payload, a GraphQL `errors` payload, a missing field, a non-JSON body).
- Live sync: link the user's real username and check that recently solved NC problems flip to done with XP on the solve day. Then unlink, and confirm that a bad username shows `lastError` while the manual tick still works.
- `pnpm -F web db:migrate && pnpm -F web db:seed`: prints subject/category/chapter/problem counts and fails on curriculum/problem mismatches. Existing Backend progress (chapter_progress, xp_events) must survive the migration.
- `pnpm -F web lint && pnpm -F web build`; CI already runs the seed as the content gate.
- Chrome E2E:
  - Skill map tabs switch subjects, and the first DSA chapter is open while Backend stays unfinished.
  - Read a DSA chapter: the problems show after the theory, and LeetCode links open in a new tab.
  - Tick a problem: +XP and the streak counts. Untick: XP is kept. Re-tick: +0.
  - The problem book lists every problem in the category, and problems in locked chapters are disabled.
  - `curl -X PUT /api/problems/<problem-in-locked-chapter>/done` returns 403.
  - The Backend course looks and behaves exactly as before.
  - No console errors.
  - Reset the learner tables afterwards.

## Not doing
- Per-subject XP or streak (they stay global).
- A subject filter on `/glossary` (it lists both subjects A–Z).
- Fetching LeetCode problem metadata live (titles and difficulty come from `problems.json`).
- Full-history sync via a session cookie, any password login, and embedding LeetCode in an iframe (none of these is possible or safe).
- Background or cron sync (sync runs on page load and on the button).
- Problems linked to more than one chapter.
