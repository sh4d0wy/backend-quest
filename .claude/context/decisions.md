# Decisions

Append-only. Newest at the bottom. Format: `D<n> (YYYY-MM-DD, <agent>): <decision>. Why: <reason>.`
To reverse one, add a new entry that supersedes it; don't edit old entries.

D1 (2026-12-07, coordinator): Stack is React + Node + TypeScript + PostgreSQL + Drizzle ORM; exercises are Node.js. Why: user requirement (README).
D2 (2026-12-07, coordinator): Repo layout: `server/` (API + Drizzle, owner: backend), `web/` (React app, owner: frontend), `judge/` (sandboxed code runner, owner: judge), `content/` (chapters + exercises, owner: content). Why: one directory per agent keeps parallel work conflict-free.
D3 (2026-12-07, coordinator): The judge never runs submitted code inside the API process; it runs it in an isolated sandbox with CPU-time and memory limits. Why: the code it runs is untrusted.
D4 (2026-12-07, coordinator): Supersedes D2. Next.js full-stack in a pnpm workspace: `web/` = Next.js App Router app (frontend owns `src/app/(site)/**`, `src/components/**`; backend owns `src/app/api/**`, `src/db/**`, `src/server/**`, `drizzle/`), `judge/` = TS package exporting `runSubmission`, imported by web's submit route; `content/` = chapters + exercises as files, metadata synced to DB by a seed script. Why: user chose Next.js; one directory per owner keeps parallel work conflict-free.
D5 (2026-12-07, coordinator): Dev Postgres 18 runs via `docker-compose.yml` on host port 5433 (system Postgres holds 5432); connection string in `.env` (template `.env.example`). Why: reproducible, isolated from the system DB.
D6 (2026-12-07, coordinator): Git on a single local `main` branch, no remote. Only the coordinator (main session) commits, once per finished agent task; agents never run `git commit`. Why: parallel agents would race on the git index.
D7 (2026-12-07, coordinator): The judge runs each submission in a throwaway `node:24-alpine` Docker container with no network, memory/CPU/pids limits, read-only rootfs and a tmpfs work dir. Why: user choice; strongest isolation available locally.
