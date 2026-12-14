---
title: Load Shedding
slug: load-shedding
category: performance-reliability
order: 7
must: false
xp: 10
summary: Deliberately reject some work early when a service is overloaded, so the work it does accept still finishes fast and the service does not collapse.
readingMinutes: 12
exercises: []
---

## TL;DR

- Every service has a capacity. When offered load exceeds it, queues grow, latency explodes, clients time out and retry, and the service ends up doing work nobody is waiting for any more. Goodput (useful work per second) falls toward zero even though the CPU is at 100%.
- **Load shedding** means refusing some requests *cheaply and early* (usually with `503 Service Unavailable` or `429`, plus `Retry-After`) so the requests you do accept finish within their deadline.
- Shed by **priority**, not randomly: keep health checks, payments and logged-in writes; drop prefetches, analytics, bots and best-effort reads first.
- Triggers should be local and fast: in-flight request count, queue depth, queueing delay, event-loop lag, CPU. Shedding is different from [rate limiting](/chapters/rate-limiting): rate limits enforce per-client fairness and quotas, shedding protects the *server* from total demand regardless of who sends it.
- Shedding only works if clients cooperate: retries with backoff and jitter, retry budgets, and honouring `Retry-After`. Otherwise shed requests come straight back and amplify the overload.

## Why overload is a cliff, not a slope

A service at 70% utilization has short queues. At 100% the queue grows without bound: with arrival rate above service rate, waiting time grows linearly with how long the overload lasts. Three things then make it worse:

1. **Wasted work.** A request that waited 30 seconds in a queue is answered after the client's 10 second timeout. The server spends full CPU on a response nobody reads.
2. **Retry amplification.** Clients that time out retry. 1000 req/s offered with 3 retries each can become 4000 req/s, so overload feeds itself (a *retry storm*, see [timeouts, retries and circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
3. **Resource thrash.** More concurrent requests means more memory, more GC, more context switches, more connections held on the database. Per-request cost goes up exactly when you can least afford it.

The result is a **metastable failure**: even after the original spike ends, the system stays down because the backlog and retries sustain the overload. Shedding is the way to break the loop.

```mermaid
flowchart LR
    subgraph Without shedding
      A1[Offered load above capacity] --> Q1[Queue grows]
      Q1 --> L1[Latency above client timeout]
      L1 --> R1[Clients retry]
      R1 --> A1
      L1 --> W1[Work done for nobody: goodput near zero]
    end
    subgraph With shedding
      A2[Offered load above capacity] --> S2{Admit?}
      S2 -- yes, within capacity --> OK[Served fast, goodput stays at capacity]
      S2 -- no --> X[Fast 503 + Retry-After]
    end
```
*Figure: without shedding the overloaded system spirals; with shedding it serves at capacity and says no quickly to the excess.*

## What to measure

Choose a signal that rises *before* the cliff and is cheap to read:

| Signal | Pros | Cons |
|--------|------|------|
| In-flight requests (concurrency) | Trivial to count, directly tied to Little's law (`concurrency = throughput x latency`) | Fixed limit needs tuning per instance size and per endpoint mix |
| Queue depth / queueing delay | Measures the actual harm (time waiting) | Needs an explicit queue |
| CPU utilization | Easy from the OS | Lags; a service blocked on a slow dependency has low CPU and is still overloaded |
| Event-loop lag (Node.js) | Very good early indicator: a lagging loop means every request is slow | Only for a single-threaded runtime |
| Downstream error/latency | Sheds when a dependency is the bottleneck | Needs per-dependency tracking |

In Node.js the event loop is the shared resource, so **event-loop delay** is the natural signal. `perf_hooks.monitorEventLoopDelay()` gives a histogram.

```js
const { monitorEventLoopDelay } = require('node:perf_hooks');
const http = require('node:http');

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();

let inFlight = 0;
const MAX_IN_FLIGHT = 200;     // tuned from load tests (see /chapters/load-testing)
const MAX_LAG_MS = 200;        // p99 event-loop delay we tolerate

function overloaded() {
  const lagMs = h.percentile(99) / 1e6; // histogram is in nanoseconds
  return inFlight >= MAX_IN_FLIGHT || lagMs > MAX_LAG_MS;
}

http.createServer(async (req, res) => {
  const critical = req.url.startsWith('/health') || req.headers['x-priority'] === 'critical';
  if (!critical && overloaded()) {
    res.writeHead(503, { 'Retry-After': '2', 'Connection': 'close' });
    return res.end('overloaded');
  }
  inFlight++;
  res.on('close', () => { inFlight--; });
  await handle(req, res);
}).listen(3000);

setInterval(() => h.reset(), 5000).unref(); // keep the window recent
```

Key properties: the shedding check is the *first* thing done, before parsing bodies, authenticating, or touching the database. A rejection must cost almost nothing, otherwise the rejection path itself saturates the server.

## Policies

**Fixed concurrency limit.** Reject when `inFlight > N`. Simple, predictable, and where most teams start. Weakness: N depends on hardware and request mix.

**Adaptive concurrency limit.** Learn N from observed latency. Netflix's `concurrency-limits` library applies TCP congestion control ideas (AIMD, Vegas, gradient): raise the limit while latency stays near its minimum, cut it when latency rises. No hand-tuned constant.

**Queue with a deadline (CoDel style).** Allow a short queue to absorb bursts, but drop requests that have waited longer than a target (for example 50 ms), and use LIFO under overload so the newest requests (whose clients are still waiting) are served and the oldest (likely already abandoned) are dropped. Facebook uses adaptive LIFO and CoDel in its request queues.

**Priority classes.** Tag requests (critical, normal, best-effort), and shed lowest first. Google's SRE book describes criticality levels (`CRITICAL_PLUS`, `CRITICAL`, `SHEDDABLE_PLUS`, `SHEDDABLE`) propagated across RPCs, so a downstream service also knows which of its calls to drop.

**Deadline propagation.** Pass the client's remaining deadline downstream (`grpc-timeout`, or a header). A server that sees a request whose deadline has already passed, or cannot be met given the current queue, rejects it immediately rather than doing wasted work.

**Cost-based admission.** Not all requests cost the same: a bulk export costs 1000x a key lookup. Weight by estimated cost, or give expensive endpoints their own limits (see [bulkhead pattern](/chapters/bulkhead-pattern)).

```mermaid
flowchart TD
    R[Incoming request] --> P{Priority}
    P -- critical --> ADM[Admit]
    P -- normal --> C1{Load above 80% of limit?}
    P -- best-effort --> C2{Load above 50% of limit?}
    C1 -- no --> ADM
    C1 -- yes --> SHED[503 + Retry-After]
    C2 -- no --> ADM
    C2 -- yes --> SHED
```
*Figure: priority-tiered thresholds. Lower priority classes start being shed earlier, so critical traffic keeps headroom.*

## Where to shed

Shed as close to the edge as is sensible, and at more than one layer:

- **Load balancer / gateway** (NGINX `limit_conn`, Envoy overload manager and adaptive concurrency filter, AWS ALB with target 5xx). Cheapest rejection; the request never reaches the app. See [API gateway](/chapters/api-gateway) and [load balancing](/chapters/load-balancing).
- **Application middleware**, as above, with full knowledge of priority and cost.
- **Before expensive resources**: a connection-pool wait with a short timeout is shedding too (fail fast if no DB connection is available in 100 ms rather than queue for 30 s; see [connection pooling](/chapters/connection-pooling)).
- **Consumers**: for queues, the equivalent is dropping or deferring low-priority messages and applying [backpressure](/chapters/backpressure).

## Telling clients what happened

- `503 Service Unavailable` for "this server is overloaded"; `429 Too Many Requests` is conventionally for per-client limits. Some teams use 503 for shedding and 429 for rate limiting precisely so dashboards can tell them apart.
- Add `Retry-After` (seconds or HTTP date) and add random jitter so thousands of clients do not return in the same second.
- Clients should retry only idempotent requests (see [idempotency](/chapters/idempotency)), use exponential backoff with jitter, and keep a **retry budget** (for example, retries may be at most 10% of requests). gRPC and Envoy support retry budgets natively. Without this, a polite 503 becomes a self-inflicted DDoS.
- Load balancers should treat a shed 503 as *not* a reason to eject the instance, or one overloaded instance gets removed and its share lands on the rest, which then also shed (cascade).

## Real-world examples

- **Google** serves RPCs with criticality labels and per-client quotas; under overload backends drop `SHEDDABLE` traffic first, and the client-side "adaptive throttling" in the SRE book refuses to send when the recent rejection ratio is high, saving the backend even the cost of the rejection.
- **Netflix** open-sourced `concurrency-limits` and uses prioritized load shedding at the API gateway (Zuul): during incidents, non-critical device requests (for example prefetch, telemetry) are shed first, while playback start is protected.
- **Facebook** describes adaptive LIFO queues and CoDel in its web tier, and "Defcon" style kill switches that turn off non-essential features during stress.
- **AWS** Builders' Library, "Using load shedding to avoid overload": services shed to keep goodput flat, and the article notes that the shedding decision itself must be cheap and must be tested at 2x-10x expected load.
- **Envoy** ships an overload manager that can stop accepting connections, shrink timeouts or disable keep-alive when heap or active connections cross thresholds.

## Trade-offs

| Choice | Upside | Downside |
|--------|--------|----------|
| Shed early (at LB) | Cheapest, protects the app entirely | Coarse: LB has little context about priority or cost |
| Shed late (in app) | Priority and cost aware | The request already consumed accept/parse resources |
| Aggressive threshold | Great latency for the admitted | Rejects traffic you could have served; users see errors at moderate load |
| Lenient threshold | Fewer rejections | Cliff is closer; you shed too late |
| Fixed limit | Predictable, simple | Needs retuning after each hardware, code or dependency change |
| Adaptive limit | Self-tuning | Harder to reason about, can oscillate, harder to debug |
| Random shedding | Trivial | Drops important and unimportant requests equally |

Shedding is a conscious decision to turn some users' slow-or-timeout into a fast, explicit failure. It is the right trade when the alternative is failing everyone.

## Common pitfalls

- **Expensive rejections.** Doing authentication, JSON parsing or a database lookup before the shed check. The rejection path must be near zero cost.
- **Shedding the health check.** The load balancer then marks the instance dead and removes capacity at the worst moment. Exempt health checks (but keep them cheap; see [health checks](/chapters/health-checks)).
- **No client cooperation.** Retries with no backoff, no jitter and no budget turn shedding into amplification.
- **Shedding on CPU alone.** A service waiting on a slow database has low CPU and a huge queue. Use concurrency or latency signals as well.
- **Untested thresholds.** The limits only make sense if validated under [load tests](/chapters/load-testing) that go well beyond capacity.
- **Autoscaling as the only defence.** Scale-out takes minutes; a spike takes seconds. See [autoscaling](/chapters/autoscaling). Shedding covers the gap, and autoscaling should react to the same pressure signals.
- **Invisible shedding.** If shed requests are not counted in metrics and alerts, the dashboard shows healthy latency while 30% of users get errors. Alert on shed rate, and include it in your [SLO](/chapters/slos-slas-alerting) error accounting.
- **Per-instance limits in a shrinking fleet.** When instances die, the remaining ones receive more load; a fixed per-instance limit is a correct safeguard here, but a global limit would not be.

## Interview questions

### Q: What is load shedding and why not just queue everything?

Shedding rejects excess requests early so admitted requests finish within their deadline. Queueing everything makes latency unbounded: by the time a queued request is served the client has timed out and retried, so the server does work nobody uses and goodput collapses. A bounded, short queue absorbs bursts; beyond that, failing fast is kinder than failing slowly.

### Q: How is load shedding different from rate limiting?

Rate limiting enforces per-client (or per-key) quotas for fairness and cost control, regardless of whether the server is busy. Load shedding reacts to the *server's* health and rejects whoever's request is the least important when total demand exceeds capacity. A good system has both: rate limits keep one tenant from eating the capacity, shedding handles the case where everyone is within quota and the total is still too much.

### Q: How do you decide what to shed?

By priority and cost. Tag requests with a criticality class at the edge, propagate it downstream, and shed lowest classes first with lower thresholds. Protect revenue and write paths, drop prefetch, analytics and crawlers. Also drop requests whose deadline has already expired, and under overload prefer serving the newest requests (LIFO), since the oldest are likeliest to have been abandoned.

### Q: What signal would you use for a Node.js service?

Event-loop delay (p99 from `monitorEventLoopDelay`) plus in-flight request count, and optionally downstream pool wait time. CPU alone misses the I/O-bound case. Event-loop lag is the best single indicator because every request shares that one thread.

### Q: What happens to the clients that got a 503?

They should back off with jitter, respect `Retry-After`, retry only idempotent calls and cap retries with a budget. If they retry immediately and unboundedly, shedding just shifts load into a retry storm. Server-side, also keep the 503 distinct from instance-failure signals so the load balancer does not eject the instance.

### Q: Autoscaling exists. Why still shed load?

Autoscaling reacts in minutes (metric lag, instance start, warm-up, cache warming); overload begins in seconds. Some bottlenecks are not scalable at all (a single primary database). Shedding protects the system during the gap and in the cases scaling cannot help.

### Q: How would you test your load shedding?

Run a [load test](/chapters/load-testing) with an open-loop generator that offers 2x to 5x the measured capacity and check that goodput stays near capacity, p99 of admitted requests stays bounded, shed responses are fast, critical traffic still succeeds, and the service recovers promptly when load drops. Also test a slow-dependency scenario, where CPU stays low.

## Further reading

- AWS Builders' Library, "Using load shedding to avoid overload" (Jacob Gabrielson).
- Google SRE Book, chapters "Handling Overload" and "Addressing Cascading Failures".
- Netflix Tech Blog, "Performance Under Load" and the `Netflix/concurrency-limits` repository.
- Facebook Engineering, "Fail at Scale" (ACM Queue, Ben Maurer).
- Huang et al., "Metastable Failures in the Wild" (OSDI 2022).
- Envoy docs, "Overload manager" and "Adaptive concurrency" filter.

## Hands-on practice

Make a CPU-bound server collapse under overload, then add admission control that sheds excess requests early and keeps latency for accepted work flat. This is the chapter's core idea: overload is a cliff, and rejecting fast beats serving everything slowly.

### Setup

```bash
mkdir shed-lab && cd shed-lab && npm init -y
node --version   # 24.x
```

Use `node:http`, `node:perf_hooks`, and `npx autocannon` against localhost only.

### Steps

1. Write `server.js` whose `GET /` does about 20 ms of async work (for example `await sleep(20)`) and then a few ms of synchronous CPU.
2. Find the knee: run `npx autocannon -c 10`, `-c 50`, `-c 200`, `-c 500` for 10 s each and record throughput, p99 and errors in a table.
3. Add an in-flight counter. If `inflight >= LIMIT` (start at 50), answer `503` with `Retry-After: 1` immediately, before doing any work.
4. Add a second signal: measure event-loop delay with `monitorEventLoopDelay` and shed when p99 delay exceeds 100 ms.
5. Add priority: requests with header `X-Priority: high` are shed last (for example allowed up to `LIMIT * 1.5`).
6. Repeat the step 2 runs with shedding on and compare accepted-request p99 and goodput (successful responses per second).

### Done when

- [ ] Without shedding, p99 grows sharply past the knee and many requests time out.
- [ ] With shedding, the p99 of accepted requests stays close to the unloaded value at 500 connections.
- [ ] Rejections are fast (a few ms) and carry `Retry-After`.
- [ ] High-priority requests see fewer rejections than low-priority ones in a mixed run.

### Stretch

- Replace the fixed limit with an adaptive one (AIMD on observed latency).
- Show how client retries without backoff can undo your shedding, and fix it with jitter.
