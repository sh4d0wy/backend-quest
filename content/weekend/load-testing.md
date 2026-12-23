---
question: "You expect 20 times the normal traffic on sale day. How do you find out what breaks before the customers do? What traffic mix do you replay, how do you tell a test of the server from a test of your own load generator, what do you measure and why p99 and errors and not the average, and how is a soak test different from a spike test?"
---

You will write a load test that replays a realistic mix of requests and reports counts, not feelings. Read [Load Testing](/chapters/load-testing) first. It needs the load balancer task (the test can aim at `http://localhost:8090`) and the latency percentiles task (compare the numbers).

### What to build

**1. Install the tool.** `npm install --save-dev autocannon`. It is a development tool: the server does not import it.

**2. `scripts/loadtest.js`.** A script that logs in as `alice` (with `SEED_PASSWORD`), picks the first show of the first event, runs autocannon with a mixed workload and writes `out/loadtest.json` with exactly these keys: `{ "requests", "errors", "non2xx", "p99Ms" }` (autocannon's total requests, its `errors`, its `non2xx` and its `latency.p99`). The workload has two kinds of traffic, as a repeating cycle of 10 requests per connection: 8 browse requests (event list, event detail, venue list, seat map of the show) and 1 hold followed by 1 cancel of that same booking (`POST /v1/bookings` of one seat and then `DELETE /v1/bookings/{id}` of the new booking), so 80% is browsing and 20% is holding and cancelling. Every connection uses its own seat (the seats `A1`, `A2`, ... in order), so two connections never fight for the same seat and a `409` is a real problem. A hold that failed (for example `429`) must not crash the script: skip its cancel.

**3. Settings of the script.** `LOAD_AMOUNT` (default `500`): the total number of requests, so the test is a number of requests and not a number of seconds. `LOAD_CONNECTIONS` (default `10`, at most the number of seats `A1`..`D5` = `20`). `BASE_URL` (default `http://localhost:3000`).

**4. Read it like an engineer.** In your notes file write what each number means, why the test machine and the server should not share a CPU, why you ignore the first seconds (warm-up), and how coordinated omission makes the p99 of a closed-loop test too optimistic.

Earlier checks do not change.

### Done when

Run the checks in order. The first two need the limits from the rate limiting task raised, as in your `export` line, and a freshly started server: `RESET_DB=1 node src/app.js`.

- [ ] The tool is a development dependency. Expected: `true`:

  ```bash
  node -pe "Object.keys(require('./package.json').devDependencies || {}).includes('autocannon')"
  ```
- [ ] With raised limits the whole run has no errors and no non-2xx answers, the file has exactly the four keys, and a real number for p99. The holds were cancelled (at least 40 of about 50). Run `LOAD_AMOUNT=500 LOAD_CONNECTIONS=10 node scripts/loadtest.js`. Expected: `errors,non2xx,p99Ms,requests true 0 0 true`, then `t`:

  ```bash
  LOAD_AMOUNT=500 LOAD_CONNECTIONS=10 node scripts/loadtest.js > /dev/null
  node -pe "const r=require('./out/loadtest.json'); [Object.keys(r).sort().join(), r.requests >= 500, r.errors, r.non2xx, r.p99Ms > 0].join(' ')"
  sql "SELECT count(*) >= 40 FROM bookings WHERE status='cancelled'"
  ```
- [ ] With the default limits (the rate limiter protects the server): restart with `env -u RATE_BURST -u RATE_REFILL -u BOOKING_BURST -u BOOKING_REFILL RESET_DB=1 node src/app.js` and run the same script. Many answers are `429`, so `non2xx` is above zero, but the server did not fail: `errors` is `0`. Expected: `true`:

  ```bash
  node scripts/loadtest.js > /dev/null
  node -pe "const r=require('./out/loadtest.json'); r.non2xx > 0 && r.errors === 0"
  ```
