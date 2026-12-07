# Progress

Active plan: `.claude/plans/0001-bootstrap-mvp.md`.
Each agent edits only its own section. Task format: `- [ ] short task`, `- [~] in progress`, `- [x] done: one-line summary`.

## Requests
<!-- Cross-agent asks: `- [from -> to] what is needed (why)`. The receiver moves it into their section. -->
- [judge -> backend] Add `transpilePackages: ["judge"]` to `web/next.config.ts` (judge ships TS source, `exports` -> `src/index.ts`), and keep the submit route on the Node.js runtime (it spawns `docker`). The machine running web needs Docker plus `docker pull node:24-alpine`.
- [content -> backend] Seed (P2) should also sync the chapter frontmatter fields `xp`, `summary`, `readingMinutes` and the exercise `problem.md` fields `xp`, `difficulty`, plus `content/categories.json` (category title/order/topicCount/mustCount); the current `chapters`/`exercises` tables have no columns for them. XP for reads/solves should come from these files, and `% done per category` should divide by `topicCount` (unwritten chapters count as not done). Never expose `content/exercises/*/solution.js` through any route (reference solution). See "Chapter content format" in contracts.md.
- [frontend -> backend] Installed into web/package.json with `pnpm -F web add` (coordinator-approved for this task): `swr`, `react-markdown`, `remark-gfm`, `mermaid`, `@monaco-editor/react`. Please keep them.
- [frontend -> backend] Replace the create-next-app boilerplate `web/src/app/page.tsx` with `import { redirect } from "next/navigation"; export default function Home() { redirect("/dashboard"); }` (the dashboard lives at `(site)/dashboard`; a `(site)/page.tsx` would clash with `app/page.tsx` on `/`). The unused `web/public/*.svg` can go too.

## coordinator
- [x] done: Phase 0: git init, plansDirectory, Next.js layout decisions (D4–D7), pnpm workspace + docker-compose skeleton

## backend
- [x] done: Scaffold Next.js 16 app in `web/` (TS, App Router, src/, ESLint, Tailwind) with Drizzle + postgres driver, db:generate/migrate/seed scripts reading the root `.env`
- [x] done: Drizzle schema (chapters, exercises, chapter_progress, submissions, activity_days, xp_events) + migration 0000_init; summary in contracts.md
- [~] P2: Seed script syncing `content/` metadata into the DB
- [~] P2: Route handlers: chapter list + progress, chapter detail, mark read, submit (calls judge), dashboard stats (XP, streaks, % per category)

## frontend
- [ ] P2 (after backend P1): Dashboard, curriculum list with MUST badges, XP/streak header
- [~] P2: Chapter reader (markdown + Mermaid + images); includes content request: route `/chapters/<slug>`, `/content-assets/**` route handler, no raw HTML
- [ ] P2: Exercise page (Monaco editor, submit, per-test verdict table)

## judge
- [x] done: exercise format (`content/exercises/<slug>/{problem.md,starter.js,tests.json}`, CJS named export, JSON args/expected, deep-equal, hidden cases, limits) + `runSubmission` interface in contracts.md
- [x] done: `judge/` package: `runSubmission` runs each submission in a locked-down `node:24-alpine` container (worker thread per case), verdicts AC/WA/TLE/MLE/RE/CE + time/memory, 16 vitest cases incl. malicious submissions

## content
- [x] done: Transcribed all 11 screenshots into `curriculum.md` (10 categories, 128 topics, 66 MUST, stable slugs; 5 unnamed system-design topics are placeholders)
- [x] done: Chapter + problem.md format and `content/categories.json` in contracts.md; pilot chapter `content/chapters/api-design/idempotency.md` (3 Mermaid diagrams, validated)
- [x] done: Pilot exercise `content/exercises/idempotency-key-store/` (20 cases, 17 hidden; reference solution passes, starter and 7 bug mutants fail)
- [ ] P3: Chapters + exercises in MUST-first order, in batches
