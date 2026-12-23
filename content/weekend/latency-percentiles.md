---
question: "The dashboard says the average booking latency is 80 ms, but customers complain that checkout hangs. What is the average hiding, which percentile would you alert on and why p99 and not the maximum, and why can you not average percentiles of two servers? What does a histogram cost compared with keeping every sample, and what is coordinated omission?"
---

You will record the latency of every route, compute percentiles yourself and prove with controlled numbers that the average hides the slow tail. Read [Latency Percentiles](/chapters/latency-percentiles) first. It needs the event loop task (this one reuses its operator route conventions).

### What to build

**1. `src/latency.js`.** `createLatency({ samples })` returns an object with `record(route, ms)` and `snapshot()`. For each route it keeps the last `samples` durations (a ring buffer, so memory is bounded) and a total count. `snapshot()` returns `{ "<route>": { "count", "p50", "p95", "p99" } }`: `count` is the number of calls ever recorded, the percentiles are computed on the kept samples with the nearest-rank rule: the value at position `ceil(p / 100 * n)` (counting from 1) of the sorted samples.

**2. Wire it into the server.** Time every request (from the first byte in to the response finished) and record it under the route pattern, not the raw path: `GET /v1/shows/:id/seats`, `GET /v1/venues`, and so on (the method, a space, the path with parameters as `:name`). One key per route, never one per id. Requests that match no route are recorded as `unmatched`. `/internal/*` is not recorded. The setting `LATENCY_SAMPLES` (default `1000`) is the ring size. `GET /internal/latency` (the operator login) returns the snapshot.

**3. Notes.** In your notes file write, with the numbers of the second check below, why the average hides the tail, and why percentiles of two servers cannot be averaged (what you would store to combine them: histogram buckets, not percentiles).

Earlier checks do not change.

### Done when

The first three checks call your module directly with data we control, so the answers are exact numbers. Run them from the project folder (they use ES modules; if your project uses CommonJS, change the import line to a `require` and keep the rest).

- [ ] Nearest-rank percentiles on the numbers 1 to 100, once each. Expected: `100 50 95 99`:

  ```bash
  node --input-type=module -e "
  import { createLatency } from './src/latency.js';
  const l = createLatency({ samples: 1000 });
  for (let i = 1; i <= 100; i++) l.record('GET /a', i);
  const s = l.snapshot()['GET /a'];
  console.log(s.count, s.p50, s.p95, s.p99);
  "
  ```
- [ ] The tail: 98 calls of 10 ms and 2 calls of 1000 ms. The average is 29.8 ms and looks fine, p50 and p95 are 10, p99 is 1000. Expected: `10 10 1000 29.8`:

  ```bash
  node --input-type=module -e "
  import { createLatency } from './src/latency.js';
  const l = createLatency({ samples: 1000 });
  const xs = [...Array(98).fill(10), 1000, 1000];
  for (const x of xs) l.record('GET /a', x);
  const s = l.snapshot()['GET /a'];
  console.log(s.p50, s.p95, s.p99, xs.reduce((a, b) => a + b) / xs.length);
  "
  ```
- [ ] The memory is bounded: with `samples: 100`, recording 1 to 1000 keeps count 1000 but computes percentiles on the last 100 values (901 to 1000). Expected: `1000 950`:

  ```bash
  node --input-type=module -e "
  import { createLatency } from './src/latency.js';
  const l = createLatency({ samples: 100 });
  for (let i = 1; i <= 1000; i++) l.record('GET /a', i);
  const s = l.snapshot()['GET /a'];
  console.log(s.count, s.p50);
  "
  ```
- [ ] The live server records by route pattern. Start `DB_DELAY_MS=200 RESET_DB=1 node src/app.js` (the seat map now takes at least 200 ms), and do not run `setup`. Read 3 seat maps of 3 different shows and 7 venue lists. There is one key for all seat maps with count 3, venues have count 7, every seat map took at least 200 ms (so p50 is at least 200), the percentiles are in order, and no key contains a show id. Expected: `3 7 true true false`:

  ```bash
  for S in $(sql "SELECT id FROM shows LIMIT 3"); do curl -s -o /dev/null localhost:3000/v1/shows/$S/seats; done
  for i in $(seq 7); do curl -s -o /dev/null localhost:3000/v1/venues; done
  ONE=$(sql "SELECT id FROM shows LIMIT 1")
  xcurl -s localhost:3000/internal/latency | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); const s=j['GET /v1/shows/:id/seats'], v=j['GET /v1/venues']; [s.count, v.count, s.p50 >= 200, s.p50 <= s.p95 && s.p95 <= s.p99, Object.keys(j).some(k => k.includes('$ONE'))].join(' ')"
  ```
