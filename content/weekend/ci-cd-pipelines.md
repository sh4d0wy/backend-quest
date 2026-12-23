---
question: "A teammate merges at 5 p.m. on Friday and the build is red on Monday. What should have stopped it, and where? What belongs in the pipeline, what in a script you can run on your laptop, and why is that split useful? How do you ship a change without a human clicking, and what makes you comfortable doing it?"
---

You will write the pipeline of the project as one script that runs the same way on your machine and in GitHub Actions, and check the workflow file with a linter. Read [CI/CD Pipelines](/chapters/ci-cd-pipelines) first. You need the tests from earlier tasks, the `Dockerfile` (the Docker task) and the Postgres container `ticketing-pg` on port 5440. Nothing runs on GitHub: the workflow is checked locally.

### What to build

**1. `scripts/ci.sh`**, a bash script with `set -euo pipefail` that runs these steps in order, stops at the first failure, and ends by printing `CI OK`:

1. `npm ci`.
2. `node --test`.
3. Start the server in the background with `RESET_DB=1`, on its own ports so your dev server can keep running: `PORT` from the setting `CI_PORT` (default `3100`), `GRPC_PORT` from `CI_GRPC_PORT` (default `50061`). It uses its own database: `DATABASE_URL` (default `postgres://postgres:pw@localhost:5440/ticketing_ci`). It must never touch the database `ticketing`. The script sets the fake local-only secrets and the other settings it needs (as in the `export` line of earlier tasks) so that it does not depend on your shell. It also sets `CDC_ENABLED=0`: if you built the change-data-capture task, its slot `ticketing_cdc` is global to the Postgres cluster and belongs to the dev database, so your build must skip creating, dropping and reading it when `CDC_ENABLED=0` (unset means on). If you did not build it, the setting does nothing. Wait until the server answers, with a bounded loop (it fails after 30 seconds).
4. A smoke check against that server: `GET /v1/events` on the server's own port must answer `2xx` (`curl -f`). The path is the setting `SMOKE_PATH` (default `/v1/events`). If you built the OpenAPI task (a stretch task), also run `npm run check:spec` here with its base URL from the setting `SPEC_BASE_URL` (default `http://localhost:3000`, and `ci.sh` sets it).
5. Stop the server. This must happen on every exit path, success or failure (`trap`).
6. `docker build -t ticketing-app:ci .` (not the `dev` tag).

**2. `.github/workflows/ci.yml`** that runs the script on every push and pull request: one job on `ubuntu-latest` with a `postgres` service (image `postgres:17`, `POSTGRES_PASSWORD=pw`, `POSTGRES_DB=ticketing_ci`, published as `5440:5432` so the same default URL works), with `CDC_ENABLED=0` in the job (the service has `wal_level=replica`, no logical slot can exist there), steps `actions/checkout`, `actions/setup-node` (Node 24, with npm caching) and `bash scripts/ci.sh`. Give the workflow the least permission it needs (`permissions: contents: read`) and a `timeout-minutes` on the job. Write in your notes whether you pin actions by tag or by commit sha, and why.

**3. Notes** in your notes file: what you would add for continuous delivery (build once, push the image, deploy the same image to staging, a manual gate for production) and which part of this pipeline you would run first to fail fast.

Earlier checks do not change.

### Done when

Create the CI database once: `docker exec ticketing-pg createdb -U postgres ticketing_ci` (an error that it exists is fine). Stop your dev server on 3000 for the first check: `npm ci` deletes and rewrites `node_modules` under a running server, and a `--watch` restart with `RESET_DB=1` exported would wipe the dev database. Run the checks in order, from the project folder:

- [ ] The pipeline passes on your machine, and does not touch the dev database. Expected: `exit=0`, `CI OK`, `true`:

  First, with the dev server running, create one booking so that `ticketing` differs from a fresh seed. Expected: `201`. Then stop the dev server (Ctrl+C in its terminal):

  ```bash
  setup
  S=$(newshow); acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\"]}"
  ```

  Then run:

  ```bash
  B1=$(sql "SELECT count(*) FROM bookings"); [ "$B1" -ge 1 ] || echo no-booking-yet
  bash scripts/ci.sh > out/ci.log 2>&1; echo exit=$?; tail -n 1 out/ci.log
  [ "$B1" = "$(sql "SELECT count(*) FROM bookings")" ] && echo true
  ```
- [ ] A failing test stops the pipeline before anything is built. Expected: `failed`, then `0`:

  ```bash
  echo "require('node:test').test('boom', () => { throw new Error('boom'); });" > test/zz-ci-fail.test.js
  bash scripts/ci.sh > out/ci-fail.log 2>&1 || echo failed
  rm test/zz-ci-fail.test.js
  grep -c -E 'CI OK|docker build' out/ci-fail.log
  ```
- [ ] A failing step after the server started still stops the server. Make the smoke check fail on purpose with a path that does not exist. Expected: `failed`, then `free` (nothing listens on 3100 afterwards):

  ```bash
  SMOKE_PATH=/v1/does-not-exist bash scripts/ci.sh > out/ci-spec.log 2>&1 || echo failed
  curl -s -o /dev/null localhost:3100/v1/events || echo free
  ```
- [ ] The workflow file is valid for GitHub Actions. The linter needs a Git repository (`git init` from the setup). Expected: `exit=0`. Change `runs-on` to `runs_on`, run it again: it must fail with `exit=1` and name the line. Undo the change:

  ```bash
  docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:1.7.7; echo exit=$?
  ```
- [ ] The workflow runs your script, with a Postgres matching the script's database, and with least privilege. Expected: `1`, `read`, `ticketing_ci`:

  ```bash
  ky() { docker run --rm -v "$PWD":/w:ro mikefarah/yq:4.44.3 "$@"; }
  ky '.jobs[].steps[].run | select(. != null)' /w/.github/workflows/ci.yml | grep -c 'scripts/ci.sh'
  ky '.permissions.contents' /w/.github/workflows/ci.yml
  ky '.jobs[].services.postgres.env.POSTGRES_DB' /w/.github/workflows/ci.yml
  ```
