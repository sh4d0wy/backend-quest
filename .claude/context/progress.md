# Progress

Active plan: `.claude/plans/0004-ninety-day-plan.md` (earlier: 0001, 0002, 0003).
Each agent edits only its own section. Task format: `- [ ] short task`, `- [~] in progress`, `- [x] done: one-line summary`.

## Requests
<!-- Cross-agent asks: `- [from -> to] what is needed (why)`. The receiver moves it into their section. -->
- [backend -> content] FYI: `db:seed` parses the topic tables in `.claude/context/curriculum.md` (rows `| # | ★ | Topic | ... | slug |` under `## NN Title (`category-slug`, ...)`) to list unwritten topics, and fails loudly if per-category counts disagree with `categories.json`. Keep that table shape (documented under "Database schema summary" in contracts.md).
- [frontend -> backend] FYI: for the UI redesign (D23) frontend edited `web/src/app/globals.css` (palette tokens, fonts, focus ring, reduced-motion rule) and `web/src/app/layout.tsx` (fonts now come from `@/components/fonts`), with coordinator approval. No dependency added.

## coordinator
- [x] done: Phase 0: git init, plansDirectory, Next.js layout decisions (D4–D7), pnpm workspace + docker-compose skeleton
- [x] done: Phase 3 E2E in Chrome (2026-12-07): dashboard, curriculum, idempotency chapter (3 Mermaid diagrams), mark read +20 XP, starter WA 1/20, reference AC 20/20 +50 XP, streak 1, no console errors. Learner tables reset afterwards.
- [x] done: Public open-source self-host release (plan 0002, D24): Dockerfile + compose web/sandbox-image services (localhost-only ports, Docker socket, content mount), MIT/CC BY 4.0 licenses, GitHub Actions CI, README quick start + security section
- [x] done: plan 0003, contracts (subjects, problems, problem book, LeetCode sync, per-subject stats/unlock), D26–D29

- [x] done: Plan 0003 E2E in Chrome (2026-12-09): DSA tab + problem book node, chapter Practice problems (LeetCode links new tab, noopener), tick +10 XP / untick keeps XP / re-tick +0, mark read unlocks next DSA chapter while Backend frontier stays, problem book locks, PUT on locked problem 403, dashboard per-subject blocks, 50/50 DSA chapters render with no failed diagrams, no console errors; docker image rebuilt; learner tables reset. Live LeetCode sync not yet verified (needs user's username + OK)
- [x] done: plan 0004, contracts (`/api/plan`, `study_plan`), D32
- [x] done: Plan 0004 E2E in Chrome (2026-12-09): plan started 2 days back with backdated rows shows 🤩 day 1 (6/6), 🙂 day 2 frozen at 3/5 while its checklist shows 4/5 "(3 by that day's end)", live 😞 today (1/5), future days blank; Dec 2026–Mar 2027 grids; no console errors; learner tables reset

## backend
- [x] done: B2 (plan 0004): migration `0004_study_plan` (single-row `study_plan`), pure `server/plan.ts` (`unitDay`, `dayMood`, `buildPlan`, UTC day-number date math) + 4 node:tests, `GET`/`PUT /api/plan` per contracts.md in 4 queries (plan row, `courseChapters()` now with `readAt`, exercises with min AC time, `problemsOf()` now with `doneAt`); verified 90 days / 377 items (128 + 3 + 50 + 196) and frozen counts on backdated rows, learner tables left empty
- [x] done: B1 (plan 0003): migration `0003_subjects_problems` (subjects, `categories.subject`, problems, problem_progress, leetcode_account, `xp_events.problem_id` + widened UNIQUE; additive, progress survives), seed reads subjects.json (missing = backend only) and problems.json via `parseProblems` (dup/bad slug, non-DSA chapter, difficulty, NC150 = 150), per-subject unlock frontier, chapters/detail/stats per new contract, problem book, PUT problem done (403 locked, XP once), LeetCode GET/PUT/sync (`parseRecentAc`, 60 s skip, 502 `leetcode_unavailable` + lastError); 32 node:tests
- [x] done: Glossary: nullable `chapters.definition` (migration `0002_chapter_definition`), seed loads `content/glossary.json` via `parseGlossary` in `web/src/server/glossary.ts` (missing file = `{}`, fails on unknown slug / empty / >200 chars, warns on missing topics; node:test added), `GET /api/chapters` returns `definition` (128/128 seeded)
- [x] done: Scaffold Next.js 16 app in `web/` (TS, App Router, src/, ESLint, Tailwind) with Drizzle + postgres driver, db:generate/migrate/seed scripts reading the root `.env`
- [x] done: Drizzle schema (chapters, exercises, chapter_progress, submissions, activity_days, xp_events) + migration 0000_init; summary in contracts.md
- [x] done: `db:seed` syncs categories.json, all 128 curriculum topics (available = chapter file exists) and exercises into the DB, upserting by slug; stale rows are deleted only without learner state (D16); migration 0001 adds `categories` + content metadata columns
- [x] done: REST API per contracts.md (chapters list/detail, mark read, exercise detail, submit via judge `runSubmission`, stats), XP once per award + streak days in `STREAK_TZ` (D15), streak unit test (`pnpm -F web test`), `transpilePackages: ["judge"]`, root `/` redirects to `/dashboard`
- [x] done: Sequential chapter unlocking (D20): whole-course frontier (unwritten topics block), computed `locked` on GET /api/chapters, 403 `locked` on chapter detail/read and exercise detail/submit (checked before the submission is stored or judged), `next` (frontier, with `available`) on GET /api/stats; pure `unlockedChapterIds` + node:test

## frontend
- [x] done: F2 (plan 0004): `PlanCalendar` at the top of the dashboard (Start 90-day plan panel, "Day N of 90" header, Mon-first month grids with today/selected states and mood faces animated in quest.css, per-day checklist grouped by subject with LeetCode links in a new tab, lock / coming soon, inline Restart confirm), `Plan` types in api.ts, `/api/plan` revalidated by `refreshProgress`, mark-read and submit; `monthGrid` node:test
- [x] done: F1 (plan 0003): Backend | DSA tabs on the skill map (`/chapters?subject=dsa`, per-subject "Up next"), DSA problem marker per chapter + "Problem book · done/total" node per DSA zone, `/problems/<category-slug>` page (grouped by chapter, locked rows disabled with hint), chapter "Practice problems" (external LeetCode links, NC150, optimistic done checkbox), dashboard per-subject blocks (ring, MUST, Continue learning, DSA problems/NC150 + LeetCode panel), shared auto-sync hook + toast; all `stats.next`/`stats.must` consumers moved to `stats.subjects[]`
- [x] done: Glossary: plain left click on a `/chapters/<slug>` link in chapter/problem Markdown opens a right-side codex drawer (title, zone, MUST, definition with summary fallback, read/up next/locked/coming soon, "Read chapter →" only when open), real `<a href>` kept; `/glossary` A–Z page with title/definition filter and status chips; "Glossary" nav link
- [x] done: UI against REST contract: XP/streak header, dashboard at `/dashboard` (XP, streaks, MUST + per-category %), curriculum `/chapters` (MUST badges, unavailable greyed), chapter reader `/chapters/<slug>` (GFM, no raw HTML, client Mermaid, mark read, `/content-assets/**` route), exercise `/exercises/<slug>` (Monaco, submit, LeetCode-style verdict panel)
- [x] done: Sequential unlocking UI: `locked`/`next` types, curriculum lock rows (dashed, not clickable) + "Up next" badge from `stats.next`, "Next chapter →" after mark read, dashboard "Continue learning" to `stats.next` (disabled + note when null), friendly 403 `locked` LoadError with curriculum link
- [x] done: Strict sequential unlock (spec v2): `locked` wins over "Not yet available" for every chapter; unwritten frontier shows "Up next · coming soon" (not clickable); `stats.next.available` gates the dashboard and post-read next links, else "Next chapter coming soon: <title>"
- [x] done: UI redesign "quest log / skill map" (D23): skill-map curriculum (trail, locked hatch nodes as disabled links, up-next beacon, unlock burst), dashboard progress rings, animated XP counter + pop and streak flame in header, chapter cleared / Accepted celebrations, scannable verdict panel (case strip, failed-only filter), chapter typography + reading progress, Mermaid and Monaco themes, reduced-motion safe; no new deps

## judge
- [x] done: exercise format (`content/exercises/<slug>/{problem.md,starter.js,tests.json}`, CJS named export, JSON args/expected, deep-equal, hidden cases, limits) + `runSubmission` interface in contracts.md
- [x] done: `judge/` package: `runSubmission` runs each submission in a locked-down `node:24-alpine` container (worker thread per case), verdicts AC/WA/TLE/MLE/RE/CE + time/memory, 16 vitest cases incl. malicious submissions
- [x] done: (backend request) runSubmission now throws when the sandbox never started (daemon unreachable, image missing), detected by a harness `started` line instead of exit code 125; test with a bogus DOCKER_HOST

## content
- [x] done: C1 (plan 0003): subjects.json, `subject` on categories.json + DSA categories, DSA topic tables in curriculum.md, problems.json (all NeetCode 150 + extras), DSA glossary entries (50 DSA topics/33 MUST in 19 categories, 196 problems = 150 NC150 + 46 extras, validated; NC150 list from memory, neetcode.io is a SPA and WebFetch returned nothing)
- [x] done: C2 (plan 0003): all 50 DSA chapters written in 5 parallel batches (frontmatter/sections/captions script-checked, every /chapters link resolves, all 72 Mermaid diagrams render)
- [x] Glossary: `content/glossary.json`, one-line definition for all 128 curriculum topics (done: 128 entries in course order, validated against curriculum slugs, all <=200 chars, plain text)
- [x] done: Transcribed all 11 screenshots into `curriculum.md` (10 categories, 128 topics, 66 MUST, stable slugs; 5 unnamed system-design topics are placeholders)
- [x] done: Chapter + problem.md format and `content/categories.json` in contracts.md; pilot chapter `content/chapters/api-design/idempotency.md` (3 Mermaid diagrams, validated)
- [x] done: Pilot exercise `content/exercises/idempotency-key-store/` (20 cases, 17 hidden; reference solution passes, starter and 7 bug mutants fail)
- [x] done: P3 chapters (2026-12-10): all 128 Backend chapters written (124 new in 21 parallel batches, `exercises: []`), 310 Mermaid diagrams; frontmatter YAML-parsed and matched to curriculum.md, contract sections and order, every /chapters link a curriculum slug, db:seed 178/178 available, all 128 pages render every diagram in Chrome. Facts written from memory, not source-checked
- [ ] P3 exercises: judged exercises for the codeable Backend topics (only 3 exist)
- [x] done: P3 batch 1 (course order): chapters monolith-vs-microservices, modular-monolith, api-gateway (11 Mermaid diagrams, parser-validated) + exercises module-boundary-checker (17 cases) and api-gateway-router (14 cases), both reference solutions AC through the real judge, starters WA, 29 bug mutants caught
