---
question: "An organizer asks for a CSV of every booking of a big event and the query takes a minute. You cannot hold the HTTP request open that long. How do you design the job: where does it live, how does a worker claim it without two workers taking the same one, what happens when the worker crashes or the job fails, and how does the user learn it is done? What does at-least-once mean?"
---

You will move the sales export out of the request and into a background job that survives failures. Read [Async Processing and Background Jobs](/chapters/async-processing-background-jobs) first. It needs the Postgres tasks (a `repos.transaction`, migrations) and the organizer login.

### What to build

**1. The jobs table.** A new migration `jobs` (take the next free number) creates `jobs(id, type, payload jsonb, status, attempts, run_at, last_error)`. `status` is `queued`, `running`, `done` or `failed`. `attempts` starts at `0`, `run_at` is when the job may run next.

**2. The API.** `POST /v1/events/{id}/exports` (the organizer who owns the event, permission `sales:read`; others get `403`) inserts a job of type `export` and answers at once `202` with `Location: /v1/exports/{id}` and `{ "id", "status": "queued" }`. The export id is the job id. `GET /v1/exports/{id}` returns `{ "id", "status", "attempts" }`. `GET /v1/exports/{id}/file` returns the CSV (`text/csv`) when the job is `done` and `409` otherwise. Both GET routes follow the same rule as the POST: only the organizer who owns the event, with `sales:read`, may read them; anyone else gets `403`, checked before the status (job ids are guessable). The CSV has the header line `id,showId,status,totalCents,seatIds` and one line per booking of the event; `seatIds` are joined with `;`. Every line, the last one too, ends with `\n`.

**3. The worker.** `workers/jobs.js` is a separate process (`node workers/jobs.js`). It polls the table every `JOB_POLL_MS` (default `500`), claims one due job in a transaction with `FOR UPDATE SKIP LOCKED` (so two workers never take the same job), sets it `running`, adds `1` to `attempts`, builds the CSV and writes it to `out/exports/<id>.csv`, then sets `done`. The API streams that file.

**4. Failure and retry.** When an attempt throws, the worker stores the message in `last_error` and, if `attempts` is below `JOB_MAX_ATTEMPTS` (default `3`), sets the job `queued` again with `run_at` pushed back by `JOB_BACKOFF_MS * 2^(attempts-1)` (`JOB_BACKOFF_MS` default `1000`). Otherwise the job is `failed`. The setting `JOB_FAIL_FIRST` (default `0`) makes the first N attempts of every job throw on purpose. `JOB_HOLD_MS` (default `0`) makes a job take that many milliseconds longer, as a slow query would. Because a job can run more than once, writing the file twice must give the same file. Write in your notes file what you would do for a worker that crashes while a job is `running` (a stuck job), without building it.

Earlier checks do not change. Nothing runs the jobs unless the worker runs.

### Done when

Run the checks in order, with no job worker running (`pkill -f 'node workers/jobs' || true` stops any left over), on a freshly started server (`RESET_DB=1 node src/app.js`), then `setup`. Three bookings give the export something to list; the worker is not running yet. Helpers (`jstate` prints the status and attempts of an export, `waitfor` polls a condition for at most 20 seconds):

```bash
mkdir -p out
jstate() { ocurl -s localhost:3000/v1/exports/$1 | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); j.status+' '+j.attempts"; }
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
newexport() { ocurl -s -X POST localhost:3000/v1/events/$EVENT/exports | field id; }
for S in A1 A2 A3; do acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$S\"]}"; done
```

- [ ] Asking for an export is quick and only queues work. With no worker running, the answer is `202`, `Location` points at the new export, the job waits in the table, and a customer may neither ask nor read it. Expected: `202 location-ok`, then `queued 0 queued 0`, then `403 403`:

  ```bash
  ocurl -s -D out/h.txt -o out/x.json -X POST localhost:3000/v1/events/$EVENT/exports; X=$(field id < out/x.json)
  echo "$(head -1 out/h.txt | cut -d' ' -f2) $([ "$(grep -i '^location:' out/h.txt | tr -d '\r' | cut -d' ' -f2)" = "/v1/exports/$X" ] && echo location-ok)"
  echo "$(jstate $X) $(sql "SELECT status||' '||attempts FROM jobs WHERE id='$X'")"
  echo "$(acurl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/events/$EVENT/exports) $(acurl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/exports/$X/file)"
  ```
- [ ] In another terminal, run `JOB_FAIL_FIRST=1 JOB_BACKOFF_MS=200 JOB_POLL_MS=200 node workers/jobs.js`. The waiting job is picked up, its first attempt fails on purpose, the retry succeeds, and the error is kept. The file has the header and 3 bookings and is the same through the API and on disk. Expected: `done 2`, `t`, `id,showId,status,totalCents,seatIds`, `4`, `same`:

  ```bash
  waitfor '[ "$(jstate $X)" = "done 2" ]'; jstate $X
  sql "SELECT last_error IS NOT NULL FROM jobs WHERE id='$X'"
  ocurl -s localhost:3000/v1/exports/$X/file | head -1
  ocurl -s localhost:3000/v1/exports/$X/file | wc -l | tr -d ' '
  ocurl -s localhost:3000/v1/exports/$X/file | cmp -s - out/exports/$X.csv && echo same
  ```
- [ ] A job that keeps failing ends as `failed` after `JOB_MAX_ATTEMPTS`, and it has no file. Stop the worker. In another terminal, run `JOB_FAIL_FIRST=5 JOB_MAX_ATTEMPTS=3 JOB_BACKOFF_MS=200 JOB_POLL_MS=200 node workers/jobs.js`. Expected: `failed 3`, then `409`:

  ```bash
  X=$(newexport); waitfor '[ "$(jstate $X)" = "failed 3" ]'; jstate $X
  ocurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/exports/$X/file
  ```
- [ ] Two workers never run the same job. Stop the worker and in two other terminals run `JOB_FAIL_FIRST=1 JOB_HOLD_MS=300 JOB_BACKOFF_MS=200 JOB_POLL_MS=100 node workers/jobs.js` (the same line in both). Ten exports then need exactly 20 attempts in all (one failed and one good attempt each), and all 10 are `done`. Expected: `10 20`:

  ```bash
  IDS=$(for i in $(seq 10); do newexport; done | sed "s/.*/'&'/" | paste -sd, -)
  jdone() { sql "SELECT count(*) FROM jobs WHERE status='done' AND id IN ($IDS)"; }
  waitfor '[ "$(jdone)" = 10 ]'
  sql "SELECT count(*)||' '||sum(attempts) FROM jobs WHERE id IN ($IDS)"
  ```
