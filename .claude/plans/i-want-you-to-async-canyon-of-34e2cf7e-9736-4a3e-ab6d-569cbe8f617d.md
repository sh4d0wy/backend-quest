# Plan 0004: 90-day study plan with an emoji calendar

On approval, copy this file to `.claude/plans/0004-ninety-day-plan.md` and point `progress.md` at it.

## Context
The learner wants a schedule: both subjects (Backend: 128 chapters + their exercises; DSA: 50 chapters + 196 LeetCode problems) finished in 90 days. Every day lists the chapters, exercises and problems due that day. The dashboard (the home page, since `/` redirects to `/dashboard`) shows a calendar where each past day and today get an animated emoji for how much of that day was done.

User decisions (2026-12-09):
- The plan starts when the learner presses **Start 90-day plan**; day 1 = that day. **Restart plan** moves day 1 to today (progress is kept).
- A day's emoji is **frozen at the end of that date**: only items finished on or before that date count. Catching up later helps the current day, not the old one.
- Emoji rule by share of the day's items done: **under 50% = sad 😞, 50–99% = smile 🙂, 100% = star-struck 🤩**. Today shows its live emoji; future days show only the date.

## Design (coordinator updates `contracts.md` and appends D32 before delegating)

### Schedule rule (computed per request, never stored, like D20)
- Per subject, build the unit sequence in course order (same order as `courseChapters()` in `web/src/server/queries.ts`):
  - Backend: one unit per chapter (all 128 rows, written or not). Its exercises ride along on the chapter's day, so adding exercises later never reshuffles days.
  - DSA: each chapter, followed by its problems (`problems.position`), as separate units (246 units).
- Unit `i` of `n` goes to day `floor(i * 90 / n) + 1`. Contiguous, balanced, every day gets ≥1 unit of each subject (n ≥ 90 for both): ~1–2 backend chapters and ~2–3 DSA items a day.
- shortcut: adding or removing DSA problems/chapters shifts DSA days; acceptable while content is fixed. Upgrade to a stored snapshot if content keeps changing.

### Done-at times (existing data, no new tracking)
- Chapter: `chapter_progress.read_at`. Problem: `problem_progress.done_at` (unmarking deletes it, so the item is undone). Exercise: earliest AC `submissions.created_at`.
- An item counts for day D's emoji if `dayOf(doneAt) <= D` (D15 zone via `dayOf` in `web/src/server/streak.ts`).

### DB + API (owner: backend)
- Migration `0004_study_plan`: single-row table `study_plan (id int pk default 1, start_day date not null)`, same pattern as `leetcode_account` in `web/src/db/schema.ts`.
- `web/src/server/plan.ts`: pure, DB-free (like `unlock.ts`) so node:test loads it: `assignDays(units)` and `dayMood(done, total)` + `buildPlan(...)`. Tests in `web/src/server/plan.test.ts`: day split (first/last unit, balance, monotone, 90 days), mood thresholds (49% sad, 50% smile, 100% starry), frozen counting (item done the day after doesn't count), future days have `mood: null`.
- `GET /api/plan` → `{ plan: null }` before start, else
  `{ plan: { startDay, endDay, today, dayNumber, days: [{ n, date, done, total, mood: "sad"|"smile"|"starry"|null, items: [{ kind: "chapter"|"exercise"|"problem", subject, slug, title, href, available, locked, done }] }] } }`.
  `done` on items = done now (for the checklist); `done`/`mood` on days = frozen count. `href`: `/chapters/<slug>`, `/exercises/<slug>`, LeetCode URL via `problemUrl()` in `web/src/server/problems.ts`. `locked` from `courseChapters()`.
- `PUT /api/plan` (no body) → sets `start_day = dayOf()` (start or restart), returns the same shape. Use `route()` from `web/src/server/http.ts`.

### UI (owner: frontend)
- `web/src/components/PlanCalendar.tsx`, rendered at the top of `Dashboard.tsx`:
  - No plan: a panel with the **Start 90-day plan** button (`putJson("/api/plan", {})`).
  - Plan: "Day N of 90" header, month grids covering start→end (Mon-first, days outside the plan dimmed), each plan day a button with its date and an emoji (`role="img"`, `aria-label` like "Dec 9: 2 of 4 done"). Past days and today show the emoji; future days only the date.
  - Clicking a day (default today) shows its checklist below, grouped by subject: links to the chapter / exercise / LeetCode problem, done tick, lock or "coming soon" for locked / unwritten items. Small **Restart plan** link with a non-browser-dialog confirm (inline "Are you sure?" button, no `confirm()`).
- Animations in `web/src/components/quest.css` (CSS keyframes, no library, D23): sad = slow droop/wobble, smile = gentle bounce, starry = pop + twinkle sparkle. Covered by the existing `prefers-reduced-motion` rule in `globals.css`.
- Revalidate `/api/plan` wherever progress changes: add `plan` to the shared SWR key regex in `web/src/components/leetcode.tsx` (D31) and to the existing refresh after mark-read / AC submission.
- Add `Plan`/`PlanDay`/`PlanItem` types to `web/src/components/api.ts`.

## Execution
1. Coordinator: copy plan, update `progress.md` (tasks for backend + frontend), `contracts.md` (endpoint + table), append D32 to `decisions.md`.
2. backend and frontend subagents in parallel (frontend codes against the contract).
3. Coordinator: one commit per finished task, then E2E.

## Verification
- `pnpm -F web test` (new plan tests), `pnpm -F web lint`, `pnpm -F web build`, `pnpm -F web db:migrate`.
- E2E in Chrome on `pnpm dev`: dashboard shows Start button → start → today is day 1 with 😞; mark a chapter read and tick problems until ≥50% → 🙂, all → 🤩; click another day to see its list; insert a past `study_plan.start_day` and backdated progress in psql to confirm frozen past faces; Restart moves day 1 to today. Reset learner tables afterwards (as in earlier E2Es).

## Known limit
Only 4 of 128 Backend chapters are written. Days whose backend chapter is unwritten show it as "coming soon" and can reach 🙂 at most until content writes it, and unlocking (D20) means a backend chapter can't be read before the earlier ones exist.
