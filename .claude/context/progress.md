# Progress

Active plan: `.claude/plans/0001-bootstrap-mvp.md`.
Each agent edits only its own section. Task format: `- [ ] short task`, `- [~] in progress`, `- [x] done: one-line summary`.

## Requests
<!-- Cross-agent asks: `- [from -> to] what is needed (why)`. The receiver moves it into their section. -->

## coordinator
- [x] done: Phase 0: git init, plansDirectory, Next.js layout decisions (D4–D7), pnpm workspace + docker-compose skeleton

## backend
- [x] done: Scaffold Next.js 16 app in `web/` (TS, App Router, src/, ESLint, Tailwind) with Drizzle + postgres driver, db:generate/migrate/seed scripts reading the root `.env`
- [x] done: Drizzle schema (chapters, exercises, chapter_progress, submissions, activity_days, xp_events) + migration 0000_init; summary in contracts.md
- [ ] P2: Seed script syncing `content/` metadata into the DB
- [ ] P2: Route handlers: chapter list + progress, chapter detail, mark read, submit (calls judge), dashboard stats (XP, streaks, % per category)

## frontend
- [ ] P2 (after backend P1): Dashboard, curriculum list with MUST badges, XP/streak header
- [ ] P2: Chapter reader (markdown + Mermaid + images)
- [ ] P2: Exercise page (Monaco editor, submit, per-test verdict table)

## judge
- [x] done: exercise format (`content/exercises/<slug>/{problem.md,starter.js,tests.json}`, CJS named export, JSON args/expected, deep-equal, hidden cases, limits) + `runSubmission` interface in contracts.md
- [~] P1: `judge/` package: Docker runner (D7), verdicts AC/WA/TLE/MLE/RE/CE + time, vitest suite incl. malicious submissions

## content
- [~] P1: Transcribe all `topics_to_cover/*.png` into `context/curriculum.md` (category, topic, MUST flag)
- [~] P1: Chapter format in contracts.md; pilot MUST chapter
- [ ] P1 (after judge format): pilot exercise for the pilot chapter
- [ ] P3: Chapters + exercises in MUST-first order, in batches
