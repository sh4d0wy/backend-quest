---
title: Load Testing
slug: load-testing
category: performance-reliability
order: 11
must: false
xp: 10
summary: Generating realistic traffic against a system to find its capacity, bottlenecks and failure behaviour before real users do.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Load testing** drives a system with synthetic traffic to answer: how much can it handle, where does it bend, how does it fail, and does it recover. It turns capacity and SLO claims into measurements.
- Test types: **load** (expected peak), **stress** (beyond capacity, find the breaking point), **spike** (sudden jump), **soak/endurance** (hours at normal load, finds leaks), **breakpoint** (ramp until failure), **capacity** (how many instances for target traffic).
- Use an **open model** (fixed arrival rate, like real users) rather than a **closed model** (N virtual users each waiting for the previous response). Closed models suffer **coordinated omission** and hide tail latency (see [latency percentiles](/chapters/latency-percentiles)).
- Judge results by **percentiles and error rate against an SLO**, plus saturation of resources, never by average latency or by "no crashes".
- The test is only as good as its realism: representative data volume, request mix, think time, caches, and a production-like environment. Never load test production without safeguards, and never point a test at a third-party service you do not own.

## Why load test

Systems behave non-linearly. Latency stays flat, then climbs steeply near saturation (queueing theory: wait time grows as utilization approaches 100%). Problems that only show up under concurrency include connection pool exhaustion ([connection pooling](/chapters/connection-pooling)), lock contention ([locking](/chapters/optimistic-vs-pessimistic-locking)), event-loop blocking ([thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io)), slow queries on large tables ([query optimization](/chapters/query-optimization)), GC pressure, and cache stampedes ([cache stampede](/chapters/cache-stampede)).

Questions a good load test answers:

1. What is the maximum sustainable throughput at the SLO (for example, p99 under 300 ms and under 0.1% errors)?
2. What is the first bottleneck (CPU, DB connections, a single hot row, a downstream rate limit, network)?
3. How does the system degrade past capacity: gracefully (shedding, fast errors) or catastrophically (timeouts, retry storms, crash)? See [load shedding](/chapters/load-shedding).
4. Does [autoscaling](/chapters/autoscaling) react fast enough, and do new instances warm up?
5. Does it recover after the overload ends?
6. After a change, did performance regress?

## Test types

| Type | Shape | Finds |
|------|-------|-------|
| Smoke | Tiny load for a minute | Script and environment work |
| Load | Ramp to expected peak, hold | Whether SLOs hold at normal peak |
| Stress | Go well beyond peak (1.5x to 3x+) | Failure mode, bottleneck, recovery |
| Spike | Sudden jump (10x in seconds), then drop | Autoscaling lag, queue and pool behaviour, cold starts |
| Soak | Normal load for 4 to 24+ hours | Memory leaks, connection leaks, disk growth, log rotation, slow degradation |
| Breakpoint | Ramp until a threshold fails | Max capacity number |

```mermaid
flowchart TD
    P[Plan: goals, SLOs, traffic model] --> E[Prepare environment + realistic data]
    E --> S[Script scenarios + thresholds]
    S --> R[Run: ramp, hold, ramp-down]
    R --> O[Observe: latency percentiles, errors, saturation, traces]
    O --> A[Analyze: find the first bottleneck]
    A --> F[Fix or tune]
    F --> R
    A --> D[Document capacity numbers and add to CI]
```
*Figure: load testing is an iterative loop. Fix one bottleneck, re-run, find the next.*

## Open vs closed workload models

- **Closed model**: a fixed pool of N virtual users; each sends a request, waits for the response, thinks, repeats. If the server slows down, users send *fewer* requests per second. The load self-throttles, which is unlike the public internet.
- **Open model**: requests arrive at a target rate (for example 200 req/s) regardless of whether previous ones finished. If the server slows, requests pile up, exactly as in production. Use this to find saturation.

Closed models also cause **coordinated omission**: during a 5 s stall the generator sends nothing, so only a few samples record the stall and p99 looks fine. Prefer open-model executors: k6 `constant-arrival-rate` / `ramping-arrival-rate`, wrk2 (`-R` rate), Gatling open injection profiles, Vegeta (constant rate by default), Locust with a constant throughput wait time (its default model is closed).

Little's law ties them together: `concurrency = throughput x latency`. At 200 req/s and 0.25 s latency you need about 50 concurrent in-flight requests; if latency rises to 2 s, you need 400, which is why queues and pools overflow so quickly.

## A k6 example

k6 scripts are JavaScript, so they feel natural for a Node.js team:

```js
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  scenarios: {
    checkout: {
      executor: 'ramping-arrival-rate',   // open model
      startRate: 20, timeUnit: '1s',
      preAllocatedVUs: 100, maxVUs: 1000,
      stages: [
        { target: 200, duration: '2m' },  // ramp to expected peak
        { target: 200, duration: '10m' }, // hold
        { target: 500, duration: '2m' },  // stress step
        { target: 0,   duration: '1m' },
      ],
    },
  },
  thresholds: {                            // pass/fail criteria = SLO
    http_req_duration: ['p(95)<300', 'p(99)<800'],
    http_req_failed:   ['rate<0.001'],
  },
};

export default function () {
  const res = http.post(`${__ENV.BASE}/orders`, JSON.stringify({ sku: 'A1', qty: 1 }), {
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${__VU}-${__ITER}` },
  });
  check(res, { 'status is 201': r => r.status === 201 });
  sleep(Math.random() * 2);                // think time
}
```

Notice the unique `Idempotency-Key` per iteration (see [idempotency](/chapters/idempotency)): otherwise the system dedups everything and the test measures only cache replies.

Tool landscape: **k6** (JS scripting, Go engine, thresholds), **Artillery** (YAML/JS, Node.js based), **autocannon** (Node.js, quick HTTP benchmarks), **wrk/wrk2** (C, very fast, wrk2 corrects coordinated omission), **Gatling** (Scala/Java DSL), **JMeter** (GUI, XML, huge plugin ecosystem), **Locust** (Python), **Vegeta** (Go, constant rate), **ghz** (gRPC). For one-off checks `npx autocannon -c 100 -d 30 http://localhost:3000/health` is enough.

## Making the test realistic

- **Traffic model.** Derive request mix and rates from production logs/metrics: 80% reads, 15% searches, 5% writes; the real distribution of endpoints, payload sizes and user behaviour including think time and session length.
- **Data.** Same order of magnitude as production: a query that is fast on 10,000 rows can be a full scan at 100 million (see [indexing](/chapters/indexing)). Use anonymized production-shaped data, with realistic skew: real traffic is Zipfian, a few hot keys get most hits (see [hot keys](/chapters/hot-keys)). Uniform random keys flatter caches or avoid contention.
- **Caches.** Decide deliberately: test cold, warm and after-flush. A test that hits one cached URL measures the cache.
- **Environment.** Production-like sizing, same instance types, same network topology, same configuration (pool sizes, timeouts). Staging at 10% scale gives numbers that do not extrapolate linearly, since shared resources like the database are often the real limit.
- **Load generators.** Run them on separate machines near the target (not on the app host), watch their own CPU and network (a saturated generator under-reports), and distribute them if you need more than one machine can produce. Check TLS and connection reuse settings match real clients.
- **Dependencies.** Stub or sandbox third-party services (payments, email), but model their latency and failure modes, otherwise you test a world that never times out. Never hammer someone else's API.
- **Auth and state.** Use many distinct users and tokens; reuse of one token can hit per-user rate limits ([rate limiting](/chapters/rate-limiting)) or one cache entry.

## What to watch while it runs

Use the USE method (Utilization, Saturation, Errors) for every resource and RED (Rate, Errors, Duration) for the service, see [logging, metrics and tracing](/chapters/logging-metrics-tracing):

- Latency percentiles per endpoint (p50, p95, p99), throughput, error rate by status.
- App: event-loop lag, heap and GC, active handles, thread/worker queue length.
- Database: active connections and pool wait time, slow queries, lock waits, replication lag, CPU and IOPS.
- Infrastructure: CPU, memory, network, file descriptors, container throttling, autoscaler activity.
- Downstream: dependency latency and errors, queue depth and consumer lag ([backpressure](/chapters/backpressure)).

The classic reading: throughput plateaus while latency climbs. That plateau is capacity, and the first resource at ~100% utilization or with a growing queue is the bottleneck.

```mermaid
flowchart LR
    subgraph Ramp
      T1[Offered 100 rps] --> T2[Offered 200 rps] --> T3[Offered 300 rps] --> T4[Offered 400 rps]
    end
    T1 --> G1[Goodput 100<br/>p99 80 ms]
    T2 --> G2[Goodput 200<br/>p99 120 ms]
    T3 --> G3[Goodput 280<br/>p99 900 ms: knee]
    T4 --> G4[Goodput 150<br/>errors, timeouts: collapse]
```
*Figure: offered versus achieved load. The knee marks usable capacity (about 250 rps here), and the collapse shows what happens without shedding.*

## Making it part of the process

- **Baseline and compare.** Store results per build (p95/p99, max RPS at SLO). Regressions of more than a few percent fail the build.
- **CI.** Run a short smoke/regression load test on every merge or nightly, with thresholds that fail the pipeline (see [CI/CD pipelines](/chapters/ci-cd-pipelines)). Heavy tests run on a schedule or before big launches.
- **Before known events**: product launches, sales, marketing campaigns. Capacity-plan with headroom (commonly 2x expected peak).
- **Production testing.** Teams like Netflix and Amazon test in production through shadow/mirrored traffic, canaries ([canary releases](/chapters/canary-releases)) and fault injection (chaos engineering), because no staging environment matches real conditions. If you do this, use a kill switch, tag synthetic traffic, isolate test data, avoid real side effects (emails, payments), and start small.
- **Chaos and failure testing** complements load testing: add latency, kill instances or fail a dependency while under load, and verify [circuit breakers](/chapters/timeouts-retries-circuit-breakers), failover ([fault tolerance](/chapters/fault-tolerance-failover)) and [graceful degradation](/chapters/graceful-degradation).

## Real-world examples

- **Netflix** runs chaos experiments (Chaos Monkey, Chaos Kong for region evacuation) and load-tests regional failover so it can shift traffic between AWS regions.
- **Amazon** runs "GameDay" exercises and large-scale load tests ahead of Prime Day, and its Builders' Library stresses testing past expected peak to verify load shedding works.
- **GitHub, Shopify and Stripe** have written about load-testing infrastructure ahead of high-traffic events (Shopify scales-tests ahead of Black Friday/Cyber Monday with synthetic flash-sale traffic).
- **Grafana k6** is commonly wired into CI with thresholds, producing a pass/fail per commit.
- **Healthcare.gov (2013)** is the standard cautionary tale: a launch that was never load tested at realistic volumes collapsed within hours.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Production-like environment | Trustworthy numbers | Expensive; needs data copy and anonymization |
| Smaller staging | Cheap | Numbers do not extrapolate; shared bottlenecks mislead |
| Test in production | Real conditions | Risk to users and data; needs strong safeguards |
| Synthetic scripted traffic | Repeatable, easy to compare | May miss real behaviour patterns |
| Replay of recorded traffic | Realistic mix and skew | Needs scrubbing, state and time handling; may trigger side effects |
| Open model | Honest saturation behaviour | More VUs needed; can overwhelm the generator |
| Closed model | Easy to reason about "N users" | Hides stalls and tail latency |
| Run on every PR | Catches regressions early | Noisy on shared CI runners; slow |

## Common pitfalls

- **Looking at averages**, or at one global percentile that blends cheap and expensive endpoints. Break down per route.
- **Coordinated omission** from closed-model tools.
- **Testing the load generator**: it runs out of CPU, sockets or ephemeral ports, and you blame the server.
- **Unrealistic data**: tiny tables, uniform keys, single user, fully cached.
- **Empty caches or JIT not warmed**: discard the warm-up phase, or test cold deliberately.
- **Not checking correctness** under load: a 200 with an error body, or a fast empty response. Use `check()` assertions on content.
- **Hitting real third parties or sending real emails and payments.**
- **Ignoring the downstream database**: scaling stateless app servers while the single primary is the limit ([replication](/chapters/replication), [sharding](/chapters/sharding-partitioning)).
- **Single run results**: variance is real; repeat runs and report the spread.
- **Only testing the happy path**: also test cache miss storms, slow dependency, one instance dead, large payloads.
- **Treating the result as permanent**: capacity changes with every release and data growth, so re-test.

## Interview questions

### Q: What is the difference between load, stress, spike and soak testing?

Load tests check behaviour at expected peak. Stress tests push beyond it to find the breaking point and failure mode. Spike tests apply a sudden jump to check autoscaling, queues and pools. Soak tests run for hours at normal load to find leaks and slow degradation.

### Q: Open versus closed workload model: which would you use and why?

Usually open, to find saturation: arrivals continue at a fixed rate even if the system slows, as real internet users do. A closed model with N users self-throttles when the server slows, so it understates load and, via coordinated omission, understates tail latency. Closed models suit systems with a genuinely fixed user population, such as a call center app.

### Q: Your load test shows throughput plateauing at 300 req/s while CPU is 40%. What next?

CPU is not the bottleneck. Look for saturation elsewhere: DB connection pool wait time, DB CPU or locks, a single-threaded component (event loop), downstream rate limits, file descriptor or ephemeral port limits, or the load generator itself. Check queue lengths and wait times at each stage, use traces to find where time goes, and fix the first saturated resource.

### Q: How do you decide whether a result is good?

Compare against explicit pass/fail criteria derived from SLOs: p95/p99 latency, error rate, and throughput target with headroom. Also check that resources have margin (for example CPU under 70% at peak) and that behaviour past the limit is graceful, with recovery afterward.

### Q: How would you load test a service that depends on a payment provider?

Replace the provider with a stub or the provider's sandbox that mimics latency, error rates and rate limits, since real calls would cost money and may violate terms. Include slow and failing responses to exercise timeouts, retries and circuit breakers, and use unique idempotency keys so the test is not just replaying cached responses.

### Q: What is coordinated omission, in one sentence, and how do you avoid it?

The load generator waits for a slow response before sending the next request, so it omits the requests that real users would have sent during the stall and under-reports tail latency; avoid it with constant-arrival-rate (open-model) generators such as wrk2 or k6 arrival-rate executors, or latency-corrected histograms.

### Q: How do you test safely in production?

Mirror or shadow traffic, canary a small percentage, tag synthetic requests, use dedicated test accounts and data, stub or sandbox side effects, set a kill switch and automatic abort on SLO breach, run during low-risk windows, and tell on-call.

## Further reading

- Grafana k6 docs, "Scenarios and executors" and "Thresholds".
- Gil Tene, "How NOT to Measure Latency" and the wrk2 README.
- Brendan Gregg, "The USE Method" and *Systems Performance*.
- Google SRE Book, chapter "Testing for Reliability".
- Basiri et al., "Chaos Engineering" (IEEE Software, Netflix).
- AWS Builders' Library, "Using load shedding to avoid overload".

## Hands-on practice

Write and run a proper load test against your own small service: baseline, ramp to find the breaking point, and a short soak. This is the chapter's core idea: define goals, use a realistic workload model, and read results as latency percentiles plus saturation signals.

### Setup

```bash
mkdir loadtest-lab && cd loadtest-lab && npm init -y
npm i -D autocannon
node --version   # 24.x
```

Use localhost only. A `node:http` server with a deliberately limited resource (a fake DB pool of 5 connections, each query 30 ms) is the system under test.

### Steps

1. Write `server.js` with `GET /items` that waits for one of 5 slots, sleeps 30 ms, and returns JSON. Add `GET /metrics` returning queue wait and in-use slots.
2. Write an SLO in `SLO.md` first: for example p99 under 200 ms and error rate under 0.1% at 100 requests/s.
3. Baseline: `npx autocannon -c 1 -d 10 http://localhost:3000/items` and note latency with no contention.
4. Ramp: run with `-c 5`, `10`, `25`, `50`, `100` for 15 s each, writing throughput, p50, p99 and errors into a table.
5. Switch to an open model: `npx autocannon -R 150 -c 50 -d 20 ...` (fixed 150 req/s) and compare with the closed model at the same concurrency.
6. Identify the bottleneck from `/metrics` while the test runs and predict the maximum throughput (`5 / 0.03`, about 166 req/s) before confirming.
7. Run a 3-minute soak at 70% of that maximum and check latency does not drift.

### Done when

- [ ] `SLO.md` exists before the first run.
- [ ] Your table shows the knee where p99 starts to climb, near your predicted capacity.
- [ ] You can explain the difference between the closed-loop and fixed-rate results.
- [ ] You name the bottleneck resource with evidence from `/metrics`, not a guess.

### Stretch

- Port the ramp into a k6 script with thresholds that fail the run when the SLO is missed.
- Test a realistic mix: 90% reads on a few hot ids and 10% writes.
