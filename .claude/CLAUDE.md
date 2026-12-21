# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status

The active plan is named at the top of `.claude/context/progress.md`.

## Commands

Run from the repo root (pnpm workspace: `web`, `judge`). First time: `cp .env.example .env && pnpm install`.

| Task | Command |
|------|---------|
| Run the whole app in Docker (self-host, D24) | `docker compose up -d --build` |
| Start dev Postgres (Docker, host port 5434) | `pnpm db:up` |
| Apply migrations / seed content metadata | `pnpm -F web db:migrate` / `pnpm -F web db:seed` |
| New migration after editing `web/src/db/schema.ts` | `pnpm -F web db:generate` |
| Browse the DB | `pnpm -F web db:studio` |
| Dev server | `pnpm dev` |
| Lint / build web | `pnpm -F web lint` / `pnpm -F web build` |
| Web tests (node:test via tsx) | `pnpm -F web test` |
| Judge tests (need Docker + `docker pull node:24-alpine`) | `pnpm -F judge test` |
| Single judge test (substring of its name) | `pnpm -F judge exec vitest run -t "MLE: heap bomb"` |
| Typecheck judge | `pnpm -F judge typecheck` |

## What is being built

A gamified, self-paced backend-engineering course web app for a single learner (see `README.md`):

- Tracks progress through chapters, rewards daily streaks.
- Each chapter is in-depth text with visuals: images, flowcharts/diagrams, easy-to-follow references.
- Coding exercises in Node.js, graded by a LeetCode-style evaluation system (submit code, run it against hidden test cases, report pass/fail per case).

## Required stack

Next.js (React, full-stack) + TypeScript + PostgreSQL + Drizzle ORM, pnpm workspace. Don't substitute other frameworks/ORMs without asking. Layout and ownership: decision D4 in `.claude/context/decisions.md`.

The exercise evaluator runs user-submitted code, so it must execute in an isolated sandbox with time/memory limits, never in the API server's own process.

## Course content source

`topics_to_cover/*.png` are screenshots of the curriculum: 10 categories, 128 topics in total, 66 marked ★ MUST (frequently asked in interviews; prioritize these). Examples: Backend Architecture (monolith vs microservices, API gateway, service discovery, event-driven, DDD, ...), Database Design & Management (SQL vs NoSQL, indexing, replication, sharding, ACID, isolation levels, locking, N+1, ...), plus cross-cutting topics like idempotency, rate limiting, consistent hashing, CAP, Kafka vs RabbitMQ vs SQS, SQL injection. Read the images directly when building chapter content or seed data; the filenames carry no ordering.

## How work is split: subagents + shared context

All project docs, agents and cross-agent memory live in `.claude/`:

| Path | Purpose |
|------|---------|
| `.claude/agents/` | Subagent definitions, one per area: `backend`, `frontend`, `judge`, `content`, plus `reviewer` (checks every task, the only committer) |
| `.claude/plans/` | All plans (Claude Code's `plansDirectory` points here via `.claude/settings.json`); numbered `NNNN-name.md` |
| `.claude/context/progress.md` | Task board: open / in progress / done, one section per agent, plus requests between agents and the reviewer's feedback (`## Reviews`) |
| `.claude/context/decisions.md` | Append-only log of decisions (stack choices, layout, conventions) |
| `.claude/context/contracts.md` | The interfaces between agents: REST endpoints, DB schema summary, exercise/test-case format |
| `.claude/context/curriculum.md` | Topic list transcribed from `topics_to_cover/` (owned by `content`) |

The main session acts as coordinator: break work into tasks, add them to `progress.md`, and delegate each to the owning subagent (run independent ones in parallel). Don't do area work in the main session when a subagent owns it. After each finished task (the main session's own included), run `reviewer` on it, one reviewer at a time; if it reports problems, resume the owning agent with them, then run `reviewer` again until it commits.

Rules every agent (and the main session) follows:
1. **Start:** read `progress.md`, `decisions.md` and `contracts.md` before doing anything.
2. **Stay in your lane:** only edit your own code directory and your own section of `progress.md`. Need something from another area? Add it under "Requests" in `progress.md` instead of editing their code.
3. **Contracts first:** changing an endpoint, table, or exercise format means updating `contracts.md` in the same task. `contracts.md` is the source of truth; code that disagrees with it is a bug.
4. **Finish:** move your task to Done with a one-line summary, and append any non-obvious decision to `decisions.md`.
5. Edit context files with targeted `Edit` calls, never full rewrites, so parallel agents don't overwrite each other.
6. **Git:** only the `reviewer` agent commits (D47), one commit per task that passed review. No other agent, and not the main session, ever runs `git commit`.
   **Branches (D51):** every feature gets its own branch, never work on `main`. Before a feature's first task the main session creates it from `main` (`git switch -c feature/<name>`, or `fix/<name>`), and all of that feature's tasks are committed there. All agents share one working tree, so never switch branches while an agent is working or with another task's changes uncommitted. Merging into `main` and pushing happen only when the user asks.
7. **Reviews:** an agent fixes every open item addressed to it under `## Reviews` in `progress.md` before starting its next task. Only the reviewer adds or ticks items there.
