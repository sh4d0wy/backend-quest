---
question: "One request does 800 ms of pure CPU work (building a big report) in a Node.js server that handles 2,000 other requests a second. What happens to the other requests, why does it show up as latency and not as CPU, and what are your options (worker threads, a separate process, a queue)? What is the libuv thread pool, and which of your calls (scrypt, DNS, fs) use it?"
---

You will measure how long the event loop is blocked, make a CPU-heavy job block it on purpose, and then move that work off the loop. Read [Thread Pools and Non-Blocking I/O](/chapters/thread-pools-non-blocking-io) first. It needs the export job of the background jobs task.

### What to build

**1. Measure the loop.** `src/loop-stats.js` uses `monitorEventLoopDelay` from `perf_hooks` and returns `{ "p50Ms", "p99Ms", "maxMs", "cpuMs", "stalls", "threads" }`: the delay of the event loop, the CPU time of the whole process (all threads, `process.cpuUsage()`), the number of stalls and the number of worker threads started so far, all since the previous read except `threads`; each read starts a new window. A stall is counted by a timer that fires every 10 ms: when it fires more than `LOOP_STALL_MS` (default `100`) after it was due, that is one stall. `GET /internal/loop` (the operator login) returns it for the server (`threads` is `0` there). The job worker returns the same JSON on `GET /internal/loop` of its own small HTTP server on `127.0.0.1`, port `JOB_STATS_PORT`. It is opt-in: when `JOB_STATS_PORT` is unset, the worker starts no HTTP server, so several workers can run side by side (earlier tasks do that).

**2. Burn CPU on purpose.** `EXPORT_CPU_MS` (default `0`) makes every export job do that many milliseconds of CPU work (a busy loop that checks the clock) before it writes the file. It stands for a heavy report.

**3. Move it off the loop.** `WORKER_POOL_SIZE` (default `2`) is the number of `worker_threads` that run the CPU part of an export job. The worker process keeps polling, claiming and updating the table on its main thread. `WORKER_POOL_SIZE=0` runs the CPU part on the main thread, as before. Threads are created once and reused, not one for each job. The file an export writes must be identical in both modes.

**4. Notes.** In your notes file answer: which of the calls in this server run on the libuv thread pool (`UV_THREADPOOL_SIZE`, default 4: `crypto.scrypt` for passwords, DNS lookups, file system calls) and which are real asynchronous I/O (sockets)? What happens to logins when 4 slow `scrypt` calls fill the pool?

Earlier checks do not change. With `EXPORT_CPU_MS` at `0` the export is as before.

### Done when

Run the checks in order, on a freshly started server (`RESET_DB=1 node src/app.js`), then `setup`. Stop every worker still running from earlier tasks, or it claims the new exports and hides the stalls: `pkill -f 'node workers/jobs' || true`. Helpers (`snap` reads the worker's loop stats once into `S` (port `3500`, set with `JOB_STATS_PORT=3500` when the worker starts), which starts a new window, and `f` prints one field of it; `waitfor` polls a condition for at most 20 seconds; `exports4` starts four exports and waits until all are done):

```bash
mkdir -p out
snap() { S=$(curl -s localhost:3500/internal/loop); }
f() { echo "$S" | field "$1"; }
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
ndone() { sql "SELECT count(*) FROM jobs WHERE status='done' AND id IN ($IDS)"; }
exports4() { IDS=$(for i in 1 2 3 4; do ocurl -s -X POST localhost:3000/v1/events/$EVENT/exports | field id; done | sed "s/.*/'&'/" | paste -sd, -); waitfor '[ "$(ndone)" = 4 ]'; }
```

- [ ] The server reports its loop, only for the operator. Expected: `cpuMs,maxMs,p50Ms,p99Ms,stalls,threads`, then `true`, then `403`:

  ```bash
  xcurl -s localhost:3000/internal/loop | node -pe "Object.keys(JSON.parse(require('fs').readFileSync(0,'utf8'))).sort().join()"
  xcurl -s localhost:3000/internal/loop | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); Object.values(j).every(Number.isFinite) && j.p50Ms <= j.p99Ms && j.p99Ms <= j.maxMs"
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/loop
  ```
- [ ] Heavy CPU work on the main thread blocks the loop. In another terminal, run `JOB_STATS_PORT=3500 LOOP_STALL_MS=300 JOB_POLL_MS=200 EXPORT_CPU_MS=1000 WORKER_POOL_SIZE=0 node workers/jobs.js`. Each export stops the loop for 1000 ms, more than three times the stall limit (`LOOP_STALL_MS=300`), so four exports give at least 4 stalls, and no worker thread exists. The check counts stalls and does not compare times. Expected: `true true`:

  ```bash
  snap
  exports4
  snap; echo "$(node -pe "$(f stalls) >= 4") $(node -pe "$(f threads) === 0")"
  ```
- [ ] The same work in worker threads leaves the loop free: no stall, two threads were started, and all four exports still finish (`exports4` fails when they do not). Stop the worker. In another terminal, run `JOB_STATS_PORT=3500 LOOP_STALL_MS=300 JOB_POLL_MS=200 EXPORT_CPU_MS=1000 WORKER_POOL_SIZE=2 node workers/jobs.js`. Expected: `true true`:

  ```bash
  snap
  exports4 || echo exports-not-done
  snap; echo "$(node -pe "$(f stalls) === 0") $(node -pe "$(f threads) === 2")"
  ```
