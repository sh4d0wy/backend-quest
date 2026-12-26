# Plan 0007: DSA weekend test (timed LeetCode test)

## Context
Weekend tests (plan 0006, D48) cover Backend only: one self-reported build task per topic, plus system design questions. The user wants a second kind of weekend test for **DSA**: a timed test of LeetCode problems from the DSA topics read so far. The problems open on leetcode.com. A **Start test** button starts the clock. The app polls the linked LeetCode account every ~15 s to see which test problems were accepted, and a **Submitted** button checks right away (the "hard retry").

**Chosen approach: LeetCode-linked test, not the judge.** Reasons:
- LeetCode problem statements are copyrighted. Re-hosting them in the judge means writing our own statements and hidden tests for ~200 problems, which is weeks of content work.
- `problems.json` (196 problems, each tied to a DSA chapter), the LeetCode username link and the sync (`server/leetcode.ts`, `leetcode-sync.ts`) already exist.
- Interviews use LeetCode's own editor and language choice. The judge only runs Node.js.
- LeetCode's AC timestamp lets us verify the solves, so the DSA test needs no "Mark done" honour tick.

**User decisions:** 4 problems, fixed 90 minutes. Problem titles stay hidden until Start: before that, only difficulty and topic show. XP: 100 split per problem solved in time (25 each), awarded once when the test ends. Branch off a freshly pulled `main`.

## Rules (new decision D62, coordinator)
- **Tests:** one DSA test per Saturday (same week rule and D15 zone as D48). DSA tests are numbered on their own, from the first Saturday with a read DSA chapter. There is one test for every Saturday since, reading or not. A past test can be started any time. Only one test runs at a time.
- **Pool:** the problems of DSA chapters read on or before that Saturday.
- **Picking 4, in order of preference:**
  1. Unsolved problems from that week's chapters.
  2. Unsolved problems from earlier chapters.
  3. Already solved problems (a fresh AC still counts).

  Picks are spread across chapters round-robin, aiming for 1 easy, 2 medium and 1 hard, with a fallback to whatever is available. If the pool holds fewer than 4, the test has `min(4, pool)` problems. The pick is deterministic and computed live until Start. At Start it is **frozen** into the attempt row.
- **Clock:** `ends_at = started_at + 90 min`. A problem counts as solved if LeetCode's `recentAcSubmissionList` has an AC for its slug with `started_at <= timestamp <= ends_at`. The AC time is what counts, not the time of the check.
- **Ending:** a test finishes when every problem is solved, or at the first successful check made 2 minutes or more after `ends_at` (the grace window lets LeetCode's list catch up). Opening the page after that runs the final check, so closing the tab is fine. A test left unchecked for a long time can miss solves that dropped out of the ~20-item recent list. The contract says so.
- **XP:** `floor(100 / total) × solved`, with the last problem taking the remainder so that a full score is 100. Reason `dsa_test_done`, `weekend = saturday`, awarded once. Nothing is awarded for 0 solved, so no streak day comes from 0 XP. Each solve also marks that problem done with its normal XP, exactly like the sync.
- **Polling:** the client polls every 15 s, plus an immediate check on **Submitted** and whenever the tab becomes visible (browsers throttle hidden tabs). The server calls LeetCode at most once per 5 s per user (`checked_at`). Inside that window it returns the stored state.
- Requires a linked LeetCode username, and checks use the current link. Honour system for the single learner, as with the Backend "done".

## Backend (agent: backend). Contracts first.
- **`contracts.md`:** a new subsection under Weekend tests with the endpoints, `DsaWeekend` / `DsaTest` types and the rules above. Add the table and the `dsa_test_done` reason. Add the attempts table to D61's reset list. Add a new error code `test_running` (409).
- **`web/src/db/schema.ts` + migration `0008_dsa_tests`:** new table `dsa_test_attempts`.
  - Columns: `user_id` (cascade), `saturday` date, PK (user_id, saturday), `started_at`, `ends_at`, `problems` jsonb `{problemId, slug, title, difficulty, chapterSlug, solvedAt|null}[]`, `checked_at`, `last_error`, `finished_at`.
  - A partial unique index on `user_id` WHERE `finished_at IS NULL` enforces one running test at the database level.
- **`web/src/server/xp.ts`:** add the reason `dsa_test_done`. The `xp_events` unique constraint already includes `reason` and `weekend`, so no constraint change.
- **New pure `web/src/server/dsa-test.ts`** (no DB import, like `weekend.ts`), with node:test:
  - `pickProblems(saturday, readChapters, problems, doneIds)`
  - `solvedInWindow(problems, recentAc, startedAt, endsAt)`
  - `testXp(total, solved)`
  - Reuses `saturdayOf` and `openSaturdays` from `server/weekend.ts`.
- **`web/src/server/queries.ts`:** generalize `readBackendTopics` into `readTopics(userId, subject)`, keeping the Backend caller's behaviour.
- **`web/src/server/leetcode-sync.ts`:** move the per-problem marking loop out of `syncLeetCode` into `recordAccepted(tx, userId, recent)`, so the test check reuses it. A test check is then also a sync, and updates `synced_at`.
- **Routes** (all through `route()`):
  - `GET /api/weekend/dsa` returns `DsaWeekend { linked, next: {saturday, topics}, running: saturday|null, tests: DsaTest[] newest first, now }`. Slugs, titles and URLs are `null` for tests that haven't started. It finalizes an overdue running test lazily: one fetch, and on failure it stays running with `lastError`.
  - `POST /api/weekend/dsa/[saturday]/start`:
    - 404 if the Saturday is not an open DSA test.
    - 400 if no LeetCode username is linked.
    - 409 `test_running` if another test is running.
    - Starting the same test twice returns the existing attempt (`ON CONFLICT DO NOTHING`).
  - `POST /api/weekend/dsa/[saturday]/check`: fetches the recent ACs (unless within 5 s), then in one transaction:
    - locks the attempt row `FOR UPDATE` and writes nothing if it is gone (plan reset);
    - runs `recordAccepted`, sets `solvedAt` and `checked_at`;
    - finalizes and awards XP when due.

    It returns `DsaTest` plus `xpAwarded`. A LeetCode failure is a 502 `leetcode_unavailable`, with `last_error` stored.
- **`web/src/app/api/plan/route.ts` (D61 reset):** delete `dsa_test_attempts` too, next to `leetcode_account`.

## Frontend (agent: frontend, after backend)
- **`web/src/app/(site)/weekend/page.tsx` + `WeekendTest.tsx`:** add the tabs **Backend | DSA** (`?tab=dsa`, like the skill map tabs, `skillMapHref` in `components/api.ts`). The Backend tab is unchanged.
- **New `web/src/components/DsaWeekendTest.tsx`:** one test per row, newest first. Reuse `Fold`, `ConfirmBox`, `XpChip` from `ui.tsx`/`WeekendTest.tsx`.
  - **Ready:** 4 rows showing difficulty and topic, and a **Start test** button whose confirm says "the 90-minute clock starts now". If LeetCode isn't linked, the button is disabled and `LeetCodePanel` (`components/leetcode.tsx`) is shown. If another test is running, it is disabled with a link to that test.
  - **Running:** a countdown from `endsAt` (corrected by the server's `now`), problems with "Open on LeetCode ↗" (new tab), solved ticks with the solve time, "checked N s ago", the **Submitted** button, and `lastError` as an alert line. A 15 s interval plus `visibilitychange` call `check`. After each check, `refreshProgress()` runs and the stats are revalidated. Once the clock ends it shows "Collecting final submissions…" until finished.
  - **Finished:** "3/4 solved · +75 XP" with a per-problem result.
- **`api.ts`:** the new types and the `start`/`check` helpers.
- **A component test** like `Avatar.test.ts` for the countdown and the label logic.

## Order
1. Coordinator: `git switch main && git pull`, then check that D61's reset (commit "backend: B6 plan reset") is in `main`. If it isn't, stop and ask the user. Then `git switch -c feature/dsa-weekend-test`. Save this plan as `.claude/plans/0007-dsa-weekend-test.md`, point `progress.md` at it, add tasks B7 / F8, and append D62.
2. Backend B7: contracts, schema, migration, pure module with tests, routes, reset. Then reviewer.
3. Frontend F8. Then reviewer.

## Verification
1. `pnpm -F web lint`, `pnpm -F web test`, `pnpm -F web build`, `pnpm -F web db:migrate` on the dev database.
2. Unit tests (`dsa-test.test.ts`):
   - pick preference order, round-robin, difficulty mix and its fallback;
   - pool smaller than 4, and a week with no reading;
   - window edges (AC exactly at start or end, 1 s outside);
   - XP split (4 → 25s, 3 → 33/33/34), 0 solved → no XP.
3. API with a throwaway user, backdated DSA `read_at` and a linked real username:
   - start → 4 problems revealed; a second start → same attempt; starting another Saturday → 409; check within 5 s → no LeetCode call.
   - Backdate `ends_at` past the grace window: GET finalizes, XP is awarded once, a repeat check returns 0.
   - A plan reset deletes the attempt.
   - Delete the user afterwards.
4. In Chrome: the DSA tab, Start, open a problem on LeetCode, submit an easy problem, watch it tick within ~15 s (or press Submitted), the XP rises in the header, no console errors.

## Not included
Judge-hosted LeetCode problems, retakes or practice reruns, a leaderboard, notifications, and blocking username changes during a test.
