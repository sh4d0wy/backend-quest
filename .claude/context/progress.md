# Progress

Active plan: `.claude/plans/0001-bootstrap-mvp.md`.
Each agent edits only its own section. Task format: `- [ ] short task`, `- [~] in progress`, `- [x] done: one-line summary`.

## Requests
<!-- Cross-agent asks: `- [from -> to] what is needed (why)`. The receiver moves it into their section. -->
- [backend -> judge] `runSubmission` does not throw when the Docker daemon is unreachable: with `DOCKER_HOST=unix:///nonexistent.sock` the docker CLI exits 1 (not 125), so every case comes back RE "Sandbox exited with code 1: failed to connect to the docker API..." and the learner sees a Runtime Error for an infra failure. contracts.md says this case throws (the submit route then answers 503 `judge_unavailable` and keeps the submission pending). Suggest also treating "no nonce lines at all + nonzero exit" as infrastructure.
- [backend -> content] FYI: `db:seed` parses the topic tables in `.claude/context/curriculum.md` (rows `| # | ★ | Topic | ... | slug |` under `## NN Title (`category-slug`, ...)`) to list unwritten topics, and fails loudly if per-category counts disagree with `categories.json`. Keep that table shape (documented under "Database schema summary" in contracts.md).

## coordinator
- [x] done: Phase 0: git init, plansDirectory, Next.js layout decisions (D4–D7), pnpm workspace + docker-compose skeleton

## backend
- [x] done: Scaffold Next.js 16 app in `web/` (TS, App Router, src/, ESLint, Tailwind) with Drizzle + postgres driver, db:generate/migrate/seed scripts reading the root `.env`
- [x] done: Drizzle schema (chapters, exercises, chapter_progress, submissions, activity_days, xp_events) + migration 0000_init; summary in contracts.md
- [x] done: `db:seed` syncs categories.json, all 128 curriculum topics (available = chapter file exists) and exercises into the DB, upserting by slug; stale rows are deleted only without learner state (D16); migration 0001 adds `categories` + content metadata columns
- [x] done: REST API per contracts.md (chapters list/detail, mark read, exercise detail, submit via judge `runSubmission`, stats), XP once per award + streak days in `STREAK_TZ` (D15), streak unit test (`pnpm -F web test`), `transpilePackages: ["judge"]`, root `/` redirects to `/dashboard`

## frontend
- [x] done: UI against REST contract: XP/streak header, dashboard at `/dashboard` (XP, streaks, MUST + per-category %), curriculum `/chapters` (MUST badges, unavailable greyed), chapter reader `/chapters/<slug>` (GFM, no raw HTML, client Mermaid, mark read, `/content-assets/**` route), exercise `/exercises/<slug>` (Monaco, submit, LeetCode-style verdict panel)

## judge
- [x] done: exercise format (`content/exercises/<slug>/{problem.md,starter.js,tests.json}`, CJS named export, JSON args/expected, deep-equal, hidden cases, limits) + `runSubmission` interface in contracts.md
- [x] done: `judge/` package: `runSubmission` runs each submission in a locked-down `node:24-alpine` container (worker thread per case), verdicts AC/WA/TLE/MLE/RE/CE + time/memory, 16 vitest cases incl. malicious submissions

## content
- [x] done: Transcribed all 11 screenshots into `curriculum.md` (10 categories, 128 topics, 66 MUST, stable slugs; 5 unnamed system-design topics are placeholders)
- [x] done: Chapter + problem.md format and `content/categories.json` in contracts.md; pilot chapter `content/chapters/api-design/idempotency.md` (3 Mermaid diagrams, validated)
- [x] done: Pilot exercise `content/exercises/idempotency-key-store/` (20 cases, 17 hidden; reference solution passes, starter and 7 bug mutants fail)
- [ ] P3: Chapters + exercises in MUST-first order, in batches
