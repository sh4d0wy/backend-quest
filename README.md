# Backend Course

A gamified, self-paced course in backend engineering. It is open source: anyone can run their own private copy with one command. It tracks your progress chapter by chapter, rewards daily streaks with XP, and grades Node.js coding exercises LeetCode-style: you submit code, it runs against hidden test cases in a sandbox, and you get a verdict per case.

## What it does

- **Curriculum:** 128 topics in 10 categories, from backend architecture and database design to caching, messaging, security, observability and real-world system design. 66 topics are marked ★ MUST (frequently asked in interviews) and are covered in more depth and worth more XP.
- **Chapters:** long-form Markdown with Mermaid diagrams, images, code samples, real-world examples, trade-offs, common pitfalls, interview questions with model answers, and further reading.
- **Strict sequential unlocking:** chapters open one at a time in course order. You unlock the next one by marking the current one read.
- **XP and streaks:** you earn XP for the first read of a chapter and the first accepted solution to an exercise. Any day you earn XP extends your streak.
- **Judge:** exercises open in a Monaco editor. Submissions run in a throwaway Docker container with no network and with time and memory limits. Each submission gets one of the verdicts `AC`, `WA`, `TLE`, `MLE`, `RE` or `CE`.

> **Status:** early access. The full curriculum is seeded, but only 4 of 128 chapters (and 3 exercises) are written so far. Unwritten topics show as "coming soon", and because chapters unlock strictly in order, an unwritten chapter at the frontier blocks progress until it exists. `git pull` regularly for new chapters; your progress is kept.

## Stack

| Layer | Tech |
|-------|------|
| App | Next.js 16 (App Router, React 19), TypeScript, Tailwind CSS 4 |
| Data | PostgreSQL 18, Drizzle ORM, postgres.js |
| Reader | react-markdown + remark-gfm, Mermaid |
| Editor | Monaco (`@monaco-editor/react`) |
| Judge | TypeScript package that runs code in `node:24-alpine` Docker containers |
| Tooling | pnpm workspace, `node:test` (web), Vitest (judge) |

## Quick start

**Prerequisite:** [Docker](https://docs.docker.com/get-docker/) with Compose (Docker Desktop on macOS/Windows, Docker Engine on Linux). Nothing else.

```bash
git clone https://github.com/sh4d0wy/backend-quest.git
cd backend-quest
docker compose up -d --build
```

Open http://localhost:3000. The first start builds the app and pulls the database and sandbox images, so it takes a few minutes; later starts take seconds.

- **Streak time zone:** the container runs in UTC, so your streak's day ends at UTC midnight. To use your own zone, create a `.env` next to `docker-compose.yml` with e.g. `STREAK_TZ=Asia/Kolkata` and run `docker compose up -d` again.
- **Update:** `git pull && docker compose up -d --build`. Every start applies migrations and re-syncs content. Your progress is never deleted.
- **Stop:** `docker compose down`. Your progress stays in the `pgdata` volume. `docker compose down -v` erases it.
- **Edit content:** `content/` is mounted into the app, so after editing a chapter or exercise, `docker compose restart web` picks it up.

## Security

- The app has **no login**, and its judge runs code. That is why `docker-compose.yml` publishes ports 3000 and 5434 on `127.0.0.1` only. Don't change that to `0.0.0.0` or put the app on the internet: anyone who can reach it can run code on your machine.
- The web container mounts the Docker socket (`/var/run/docker.sock`) so the judge can start sandbox containers. That gives the container root-equivalent access to the host. This is fine on your own computer, but not on a shared server.
- The sandbox (no network, read-only filesystem, dropped capabilities, memory/CPU/pids limits; see "The judge" below) contains your own experiments. It is not built for hostile code from strangers.

## Development

**Prerequisites:** Node.js 24, pnpm, Docker.

```bash
cp .env.example .env
pnpm install
docker pull node:24-alpine   # the judge's sandbox image (it never pulls on its own)

pnpm db:up                   # only Postgres, in Docker on host port 5434
pnpm -F web db:migrate       # apply migrations
pnpm -F web db:seed          # sync content/ metadata into the DB
pnpm dev                     # http://localhost:3000
```

Run `db:seed` again whenever you add or edit content. It is idempotent, and it never deletes your progress. The dev server and the Docker setup share the same database, so stop one before starting the other on port 3000.

### Configuration (`.env`)

| Variable | Required | Meaning |
|----------|----------|---------|
| `DATABASE_URL` | dev only | Postgres connection string. The default matches `docker-compose.yml`. The Docker setup sets its own. |
| `STREAK_TZ` | no | IANA time zone for the streak's day boundary, e.g. `Asia/Kolkata`. Defaults to the machine's time zone (UTC under Docker). |

The repo-root `.env` is the only env file. The web app loads it itself, and Compose reads it for `STREAK_TZ`.

## Commands

Run these from the repo root.

| Task | Command |
|------|---------|
| Run everything in Docker | `docker compose up -d --build` |
| Dev server | `pnpm dev` |
| Start dev Postgres | `pnpm db:up` |
| Apply migrations / seed | `pnpm -F web db:migrate` / `pnpm -F web db:seed` |
| New migration after editing `web/src/db/schema.ts` | `pnpm -F web db:generate` |
| Browse the DB | `pnpm -F web db:studio` |
| Lint / build | `pnpm -F web lint` / `pnpm -F web build` |
| Web tests | `pnpm -F web test` |
| Judge tests (need Docker and the image) | `pnpm -F judge test` |
| Typecheck the judge | `pnpm -F judge typecheck` |

## Repository layout

```
web/        Next.js app
  src/app/(site)/   pages: dashboard, chapters, exercises
  src/app/api/      REST route handlers
  src/components/   UI components (reader, editor, verdict panel, stats)
  src/db/           Drizzle schema and the seed script
  src/server/       unlocking, streaks, XP, content loading
  drizzle/          SQL migrations
judge/      sandboxed evaluator, exports runSubmission()
content/    the course itself, as files
  categories.json
  chapters/<category>/<topic>.md
  exercises/<slug>/{problem.md, starter.js, tests.json, solution.js}
  assets/<topic>/   images used by chapters
.claude/    plans, agent definitions and the shared project docs (see below)
```

## How it works

```mermaid
flowchart LR
  B[Browser] -->|REST| API[Next.js route handlers]
  API --> DB[(PostgreSQL)]
  API -->|runSubmission| J[judge package]
  J -->|docker run --rm| S[node:24-alpine sandbox]
  C[content/ files] -->|db:seed| DB
  C -->|chapter Markdown| API
```

- **Content lives in files, progress lives in Postgres.** The seed syncs content metadata (titles, order, XP, exercises) into the DB, keyed by slug. Chapter bodies are read from disk when a chapter is requested.
- **The API** is a few JSON endpoints: `GET /api/chapters`, `GET /api/chapters/:slug`, `POST /api/chapters/:slug/read`, `GET /api/exercises/:slug`, `POST /api/exercises/:slug/submissions`, `GET /api/stats`. There is no auth, because each copy of the app has one learner.
- **Unlocking** is computed on each request and never stored. A chapter is open if you have read it, or if it is the first unread chapter in course order.
- **XP is awarded at most once** per chapter or exercise. A unique constraint in the database enforces this.

### The judge

The judge never runs submitted code in the web server's process. For each submission it:

1. starts one `docker run --rm` container: no network, read-only root filesystem, a small `noexec` tmpfs as the working directory, a non-root user, all capabilities dropped, a pids limit, 1 CPU, and memory capped at the exercise's heap limit + 128 MB;
2. `require`s the submission as a CommonJS module and calls the exported entry function once per test case, each in a fresh worker thread, so module state does not leak between cases;
3. compares each `JSON.stringify`'d result to the expected value with deep equality, and returns per-case verdicts, times and peak memory.

Hidden cases report only their verdict and time, never their inputs or outputs. Infrastructure problems (Docker down, image missing) come back as a `503`, never as a wrong verdict.

## Contributing content

New chapters and exercises are welcome as pull requests. CI runs the seed, which validates every content file, and the judge tests. Verify exercises the way [decisions D12 and D22](.claude/context/decisions.md) describe: the reference solution gets AC, the starter doesn't, and bug mutants fail.

### Writing content

Each chapter is a Markdown file with YAML frontmatter, placed at `content/chapters/<category-slug>/<topic-slug>.md`:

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
exercises: [idempotency-key-store]
---
```

Diagrams are fenced `mermaid` blocks. Each exercise is a directory with `problem.md` (the statement), `starter.js` (the editor's starting code), `tests.json` (entry function, limits and cases) and `solution.js` (a reference solution, never served to the browser). The full formats, including how values are compared, are in [.claude/context/contracts.md](.claude/context/contracts.md). The topic list with slugs and MUST flags is in [.claude/context/curriculum.md](.claude/context/curriculum.md).

After you add files, run `pnpm -F web db:seed`. The seed validates every file and writes nothing if any of them is invalid.

## Project docs

The project is developed with Claude Code. One subagent owns each area (backend, frontend, judge, content), and the agents coordinate through shared files in `.claude/context/`:

- [contracts.md](.claude/context/contracts.md): REST API, DB schema, and the exercise and chapter formats (the source of truth).
- [decisions.md](.claude/context/decisions.md): an append-only log of design decisions and the reasons behind them.
- [progress.md](.claude/context/progress.md): the task board.
- [CLAUDE.md](.claude/CLAUDE.md): working rules for agents.

## License

The code is [MIT](LICENSE). The course content in `content/` (chapters, exercises, assets) is [CC BY 4.0](content/LICENSE): reuse and adapt it with credit.
