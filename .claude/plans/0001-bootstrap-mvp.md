# Plan: bootstrap the gamified backend course app

## Context
The repo has only requirements (README.md), curriculum screenshots (`topics_to_cover/`, 11 PNGs, 19 MB) and the `.claude/` agent setup (4 subagents plus shared `context/` files). There is no code and no git yet. Goal: get to a working MVP (read a chapter, solve a Node.js exercise graded in a sandbox, see XP and streak update), with every plan stored in `.claude/plans/` and the whole project under git.

User choices: **Next.js full-stack**, **Postgres via Docker Compose**, **judge runs each submission in a throwaway Docker container**, **git local only** (no remote).
Environment confirmed: Node 24, pnpm 11, Docker 29 (daemon up), git 2.53, Claude Code 2.1.330 (supports `plansDirectory`).

## Layout (supersedes D2)
pnpm workspace:
```
web/        Next.js app (App Router, TS): pages + route handlers + Drizzle
  src/app/(site)/**, src/components/**      owner: frontend
  src/app/api/**, src/db/**, src/server/**, drizzle/   owner: backend
judge/      TS package: runSubmission(exercise, code) -> verdicts, via Docker. owner: judge
content/    chapters/<category>/<slug>.md, exercises/<slug>/{problem.md, starter.js, tests.json}. owner: content
docker-compose.yml   postgres:18 (dev DB)
```
`web` imports `judge` as a workspace package and calls it from the submit route handler. Submitted code runs only inside the container, never in the Next.js process (D3 still holds).
Content stays in files; the DB holds metadata synced by a seed script (slug, title, category, MUST, order), plus all user state.

## Phase 0: coordinator (main session, sequential)
1. `git init`, add `.gitignore` (node_modules, .next, .env*, drizzle meta output only if generated, coverage).
2. `.claude/settings.json`: `{ "plansDirectory": ".claude/plans" }`. Copy this plan to `.claude/plans/0001-bootstrap-mvp.md`.
3. Update `.claude/CLAUDE.md`, `context/decisions.md` (D4: Next.js layout above, supersedes D2; D5: Docker Compose Postgres; D6: git workflow), and `agents/backend.md` + `agents/frontend.md` ownership paths to match the new layout.
4. Root `package.json` + `pnpm-workspace.yaml` (web, judge), `docker-compose.yml`, `.env.example` (DATABASE_URL).
5. Rewrite the task board in `context/progress.md` with the phases below.
6. First commit (including the screenshots).

**Git workflow (D6):** single `main` branch. Only the coordinator commits, once per finished agent task, using the agent's one-line summary as the message. This avoids parallel agents racing on the git index. Agents never run `git commit`.

## Phase 1: parallel foundations
- **backend:** `create-next-app` in `web/` (TS, App Router, ESLint), add Drizzle + `postgres` driver and drizzle-kit scripts (`db:generate`, `db:migrate`, `db:seed`). Schema: `chapters`, `exercises`, `chapter_progress`, `submissions` (code, verdict, per-test results JSON), `activity_days` (date, for streaks), `xp_events`. Record it in contracts.md.
- **judge:** `judge/` package. Docker runner: `node:24-alpine`, `--network none --memory 128m --cpus 0.5 --pids-limit 64 --read-only`, tmpfs for the work dir, wall-clock kill. Verdicts per case: AC/WA/TLE/MLE/RE/CE plus time. Define `tests.json` + harness format in contracts.md. Vitest tests: correct, wrong, infinite loop, memory bomb, `process.exit`, child_process, network.
- **content:** transcribe all 11 screenshots into `context/curriculum.md`. Define the chapter format (Markdown + frontmatter + Mermaid fenced blocks) in contracts.md. Write 1 pilot MUST chapter (e.g. Idempotency) and, once judge's format is in contracts.md, 1 pilot exercise.

## Phase 2: features (after Phase 1)
- **backend:** seed script that syncs `content/` metadata into the DB. Route handlers: list chapters with progress, chapter detail (reads the md file), mark chapter read, submit exercise (calls judge, stores the submission, awards XP on first AC), dashboard stats (XP, current/longest streak, % done per category, MUST first). Streak day boundary uses a configured timezone (decision logged).
- **frontend:** dashboard, curriculum list grouped by category with MUST badges, chapter reader (markdown + Mermaid rendering + images), exercise page (Monaco editor, submit, per-test verdict table, LeetCode-style), XP/streak header.

## Phase 3: integrate, then scale content
- End-to-end pass with the pilot chapter and exercise; fix contract mismatches via Requests.
- content agent then writes chapters + exercises in MUST-first order, in batches, each batch committed.

Out of scope for now: auth/multi-user (single learner), job queue for the judge (synchronous per request; `shortcut:` comment noting to add a queue if runs pile up), deployment, git remote.

## Verification
- `docker compose up -d && pnpm install && pnpm -F web db:migrate && pnpm -F web db:seed` succeed.
- `pnpm -F judge test`: every malicious case is contained with the right verdict; correct and wrong solutions get AC/WA.
- `pnpm -F web lint && pnpm -F web build` pass.
- `pnpm -F web dev`, then in the browser: open the pilot chapter (Mermaid diagram renders), mark it read, submit a wrong then a correct solution to the pilot exercise. Verdicts show per test case, XP rises once, and the streak shows 1.
- `git log` shows one commit per finished task; `.claude/plans/0001-bootstrap-mvp.md` exists.
