# 0002: Public release as open source, self-hosted

## Context

The user wants anyone to be able to use the course. Decision (user, 2026-12-08): **open source, self-hosted**. Each person runs their own private copy, and the app stays single-learner. A hosted multi-user site was rejected for now. It would need auth, a `user_id` on every progress table, a judge queue, rate limits, a hardened sandbox and a VPS bill, plus the abuse risk of strangers running code on the server.

Where things stand:
- `github.com/sh4d0wy/backend-quest` is **already public**. Git history is clean: `.env` and `topics_to_cover/` were never committed.
- The repo has no LICENSE, so legally nobody may use it yet.
- Setup takes 6 manual steps and needs Node 24, pnpm and Docker on the host (README "Getting started").
- There is no CI.
- Nothing in the code blocks self-hosting. The judge passes code through **stdin** with no bind mounts (`judge/src/index.ts:90`), so a containerized web app can drive the host's Docker through the mounted socket without path problems.

Goal: `git clone … && docker compose up` gives a working course at http://localhost:3000. Docker is the only prerequisite.

## Changes

All files below are repo-root infrastructure, so the coordinator (main session) does them. No subagent lane is touched, and there are **no changes to the API, the schema or the exercise format**, so `contracts.md` stays as it is.

### 1. License: `LICENSE`, `content/LICENSE`
- Code: MIT in `/LICENSE`.
- Course text and exercises: CC BY 4.0 in `content/LICENSE`. Others can reuse it with credit.
- One line in the README explains the split.

### 2. One-command run: `Dockerfile` (new, repo root), `docker-compose.yml`, `.dockerignore`
- **Dockerfile**: based on `node:24-alpine`. Steps: corepack enable pnpm, `apk add docker-cli`, copy the workspace, `pnpm install --frozen-lockfile`, `pnpm -F web build`.
  - Keep the workspace layout, with `WORKDIR /app/web`. `server/content.ts` resolves `content/` as `process.cwd()/..`, and `transpilePackages: ["judge"]` needs `judge/` beside `web/`. So: **no** `output: "standalone"` and no path changes.
  - CMD: `pnpm db:migrate && pnpm db:seed && pnpm start`. Both are idempotent (D9, D16), so every start syncs content and never loses progress.
- **docker-compose.yml**: extend the existing file.
  - `db`: unchanged, but bind the port as `127.0.0.1:5434:5432` so Postgres isn't exposed on the LAN.
  - `sandbox-image`: `image: node:24-alpine`, `command: ["true"]`. Compose pulls the image automatically, which removes the manual `docker pull` step. The judge's `--pull never` stays unchanged.
  - `web`: `build: .`, `ports: ["127.0.0.1:3000:3000"]`.
    - Env: `DATABASE_URL=postgres://course:course@db:5432/course` and `STREAK_TZ=${STREAK_TZ:-UTC}`. The container runs in UTC, so the README tells users to set this (D15).
    - Volumes: `/var/run/docker.sock:/var/run/docker.sock`, plus `./content:/app/content:ro` so a learner's content edits apply on restart.
    - `depends_on`: db healthy, and sandbox-image `service_completed_successfully`.
  - Add a `pg_isready` healthcheck to `db`.
  - `next.config.ts` already skips loading `../.env` when the file is missing, so no `.env` is needed in the container.
- **.dockerignore**: `node_modules`, `.next`, `.git`, `.env`, `topics_to_cover`, `*.tsbuildinfo`.
- The existing dev flow (`pnpm db:up` + `pnpm dev`) keeps working. `pnpm db:up` still runs only `db`.

### 3. Security defaults (must not be cut)
- The web port binds to **127.0.0.1 only**. The app has no auth and its judge runs code, so publishing it on 0.0.0.0 would let anyone on the network run code on the host.
- The README's Security section states:
  - (a) Mounting the Docker socket gives the web container root-equivalent access to the host. This is fine on your own machine. Never expose it publicly.
  - (b) The sandbox flags (D13) contain submitted code. They are not meant for hostile multi-tenant use.

### 4. README rewrite: `README.md`
- Reframe the opening ("for one learner" becomes "run your own private copy").
- New **Quick start**: `git clone`, `docker compose up --build`, open localhost:3000. It includes the `STREAK_TZ` tip and the update path (`git pull && docker compose up --build`).
- Move the current Node/pnpm steps under **Development**.
- Add **Security** (item 3) and **License** sections, and a "Contributing content" heading pointing to the existing "Writing content" section and to `contracts.md`.
- Update **Status**: 4 of 128 chapters are written, and an unwritten frontier blocks progress (D20). Visitors need to know this before they invest time.

### 5. CI: `.github/workflows/ci.yml`
One workflow on push and PR, ubuntu-latest (which has Docker):
- Postgres 18 service.
- `pnpm install`, `lint`, `web test`, `judge typecheck`.
- `docker pull node:24-alpine`, then `judge test`.
- `db:migrate` + `db:seed`. The seed validates every content file and fails on bad content, which makes it the content-PR gate.
- `docker build .`.

### 6. Context docs
- `decisions.md`: append D24. Text: "Public release is open-source self-host via docker compose; web container drives host Docker through the mounted socket; ports bound to 127.0.0.1; MIT code / CC BY 4.0 content. Why: user choice; avoids multi-tenant auth, sandbox hardening and hosting cost."
- `progress.md`: add the task under the coordinator section.
- `CLAUDE.md` Commands table: add `docker compose up --build`.

## Reuse
- Idempotent `db:migrate` / `db:seed` (`web/package.json`) serve as the container's startup step. No new init code.
- The `next.config.ts` env loader already treats `.env` as optional.
- The judge needs no change. Stdin transport and `--label`/`--name` cleanup work the same through the socket.

## Skipped (name only)
- Prebuilt image on GHCR (users build locally).
- Hosted demo.
- Multi-user and auth.
- Podman/rootless Docker support.
- CONTRIBUTING.md (a README section covers it).
- Issue templates.

## Verification
1. Make a fresh clone in a temp dir, with no `.env` and the `node:24-alpine` image removed: `docker compose up --build`. It should migrate, seed and serve on :3000.
2. In the browser: dashboard loads, chapter 1 reads, Mark read awards XP, the next chapter unlocks.
3. On an exercise, submit `solution.js` to get AC, then the starter to get WA/RE. This proves the socket-driven judge works from inside the container.
4. Run `docker compose down && docker compose up`. Progress should persist (pgdata volume) and the re-seed should keep it.
5. Run `ss -ltn`. Ports 3000 and 5434 should listen on 127.0.0.1 only.
6. Push a branch and check that CI is green, including the judge tests and the seed.
7. Run `pnpm db:up && pnpm dev` and check the dev flow still works.

## Risk to confirm with the user
- The curriculum structure (topic list, "+5 more designs in the PDF", D11) was transcribed from screenshots of someone else's material. The chapter text is original, but the user should confirm they're fine publishing the topic outline under CC BY.
