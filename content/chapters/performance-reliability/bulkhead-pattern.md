---
title: Bulkhead Pattern
slug: bulkhead-pattern
category: performance-reliability
order: 2
must: false
xp: 10
summary: Partition resources so a failure or overload in one part of the system cannot sink the rest, like watertight compartments in a ship.
readingMinutes: 10
exercises: []
---

## TL;DR

- A ship's hull is divided into **bulkheads**: if one compartment floods, the others stay dry. The pattern applies the same idea to software: **give each dependency, tenant, or workload its own bounded pool of resources**.
- Without isolation, one slow dependency can consume every thread, connection or slot in a shared pool, so unrelated features stop working too.
- Bulkheads can be **thread-pool / semaphore limits**, **separate connection pools**, **separate processes or deployments**, **separate queues**, or **separate clusters/cells** per tenant.
- They complement [timeouts and circuit breakers](/chapters/timeouts-retries-circuit-breakers): the breaker stops calling a bad dependency, the bulkhead bounds the damage while you are still calling it.
- The cost is lower resource efficiency: partitions sit partially idle, and sizing them takes thought.

## The problem: a shared pool is a shared fate

Imagine one API service with a single pool of 100 worker slots (threads, or concurrent in-flight requests in Node). Its endpoints depend on three things: a fast user database, a recommendation service, and a flaky third-party shipping API.

When the shipping API starts taking 30 s per call, each shipping request parks a slot for 30 s. Within seconds all 100 slots are occupied by shipping calls. Now `GET /profile`, which only needs the healthy database, cannot get a slot either. The shipping failure has become a total outage.

```mermaid
flowchart TB
    subgraph Shared["Without bulkheads: one shared pool of 100"]
        direction LR
        P1[Pool 100 slots] --> D1[(User DB healthy)]
        P1 --> R1[Recommendations healthy]
        P1 --> S1[Shipping API SLOW]
    end
    subgraph Isolated["With bulkheads: separate bounded pools"]
        direction LR
        PA[Pool 50] --> D2[(User DB)]
        PB[Pool 30] --> R2[Recommendations]
        PC[Pool 20] --> S2[Shipping API SLOW]
    end
```
*Figure: in the isolated layout, the slow shipping API can only ever use its own 20 slots; the other 80 keep serving.*

## Forms of bulkhead

| Level | How | Example |
|-------|-----|---------|
| **Concurrency limit** | A semaphore caps in-flight calls per dependency | Max 20 concurrent calls to the shipping API; extra calls are rejected or queued briefly |
| **Thread pool** | Dedicated pool per dependency (JVM style) | Hystrix "thread pool isolation" |
| **Connection pool** | Separate DB/HTTP pools per workload | A small pool for reporting queries, a separate one for checkout (see [Connection Pooling](/chapters/connection-pooling)) |
| **Queue** | Separate queue and consumers per priority or tenant | Bulk imports on their own queue so they can't starve interactive jobs |
| **Process / container** | Separate deployments per feature, with CPU and memory limits | Split the heavy PDF-rendering endpoint into its own service |
| **Cell / shard** | Independent full copies of the stack per tenant group | A cell-based architecture where an outage hits maybe 5% of customers |
| **Hardware / account** | Separate cluster or cloud account for blast-radius control | Isolating a noisy batch workload from production |

### Semaphore bulkhead in Node.js

Node has no per-dependency thread pool for network I/O, but the same protection is a concurrency limiter: count in-flight calls and reject (fail fast) once the limit is reached.

```js
class Bulkhead {
  constructor(maxConcurrent, maxQueue = 0) {
    this.max = maxConcurrent; this.maxQueue = maxQueue;
    this.active = 0; this.queue = [];
  }
  async run(fn) {
    if (this.active >= this.max) {
      if (this.queue.length >= this.maxQueue) throw Object.assign(new Error('bulkhead full'), { status: 503 });
      await new Promise((resolve) => this.queue.push(resolve)); // wait for a slot
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();          // hand the slot directly to a waiter
      else this.active--;
    }
  }
}

const shipping = new Bulkhead(20, 10);
// await shipping.run(() => getJson('https://shipping.example/rates'));
```

Keep the queue **short** or zero. A long queue behind a slow dependency just converts concurrency into latency and memory. Rejecting early is the point (see [Load Shedding](/chapters/load-shedding)).

## Where bulkheads matter most

- **Per downstream dependency** inside a service, as above.
- **Per tenant** in multi-tenant systems: one customer's traffic spike or expensive query must not degrade others. Per-tenant concurrency limits or quotas plus [rate limiting](/chapters/rate-limiting) implement this. See also [Multi-Tenant Architecture](/chapters/multi-tenant-architecture).
- **Per priority class**: reserve capacity for critical traffic (checkout, health checks, admin) so best-effort traffic cannot crowd it out.
- **Background vs request path**: batch jobs and consumers should not share a database connection pool with user-facing requests.
- **Node.js event loop**: all JS runs on one thread. CPU-heavy work (image resize, large JSON parse) stalls every request. Move it to worker threads or a separate service, a bulkhead against event-loop starvation (see [Thread Pools & Non-Blocking I/O](/chapters/thread-pools-non-blocking-io)).

```mermaid
flowchart LR
    T[Tenant A 90% of load] --> LA[Limiter A: max 40]
    T2[Tenant B] --> LB[Limiter B: max 30]
    T3[Tenant C] --> LC[Limiter C: max 30]
    LA --> SVC[Shared service, 100 capacity]
    LB --> SVC
    LC --> SVC
```
*Figure: per-tenant limiters guarantee each tenant a ceiling, so a flood from A cannot starve B and C.*

## Real-world examples

- **Netflix Hystrix** isolated each dependency in its own thread pool, or used semaphores for very fast in-memory calls.
- **Resilience4j** provides `Bulkhead` (semaphore) and `ThreadPoolBulkhead`.
- **AWS cell-based architecture** and shuffle sharding (as in Route 53) assign each customer to a small subset of resources so a poison-pill customer only harms those who share all of its shards.
- **Kubernetes** resource requests and limits, namespaces and priority classes are bulkheads at the platform level; a pod hitting its memory limit is killed without taking the node down.
- **Databases**: Postgres roles with `CONNECTION LIMIT`, and separate read replicas for analytics, keep heavy queries from exhausting production connections.

## Trade-offs

| Benefit | Cost |
|---------|------|
| Contains blast radius, so partial failure stays partial | Reduced utilisation: idle capacity in one compartment can't help another |
| Predictable latency for protected workloads | More configuration and tuning (sizes must reflect real traffic) |
| Easy to reason about "what is the worst case" | Many small pools can each be too small for bursts |
| Works with breakers and fallbacks | Thread-pool isolation adds context-switch overhead; semaphores don't isolate against blocking calls on a shared thread |

Sizing heuristic: use Little's Law. If a dependency normally takes 50 ms and you want 200 req/s through it, you need about `200 x 0.05 = 10` concurrent slots; add headroom (2 to 3x) for bursts, not 100x.

## Common pitfalls

- **Pools too large to matter**: a bulkhead of 500 on a service with 600 total slots isolates nothing.
- **Hidden shared resource**: separate thread pools, but the same database connection pool, or the same CPU. Isolation is only as good as the weakest shared piece.
- **Unbounded queues** in front of the bulkhead, which re-create the shared-fate problem as memory growth and huge latency.
- **No fallback** when the bulkhead rejects. Decide what the user sees (cached data, a default, a clear 503); see [Graceful Degradation](/chapters/graceful-degradation).
- **Static sizing never revisited** as traffic shifts.
- **Forgetting the client side**: one tenant's retries from the outside can still saturate you without rate limits.

## Interview questions

### Q: What is the bulkhead pattern and what problem does it solve?

It partitions resources (threads, connections, queues, instances) into isolated pools so a fault or overload in one part cannot exhaust shared resources and take down unrelated functionality. It limits the blast radius, the way watertight compartments keep a ship afloat.

### Q: How is a bulkhead different from a circuit breaker?

A breaker is **reactive**: after seeing failures it stops sending calls. A bulkhead is **structural**: it caps how much of your capacity a dependency can ever use, whether or not it has been judged unhealthy. Use both: the bulkhead bounds damage during the detection window, the breaker then removes the load entirely.

### Q: Semaphore vs thread-pool isolation?

A thread pool actually isolates blocking calls, because the caller thread is free and can time out while a pool thread is stuck, and it gives a natural queue and timeout; costs are extra threads and context switches. A semaphore only limits concurrent callers on the caller's own threads; it is cheaper and right for async/non-blocking I/O (Node) or fast in-memory calls, but cannot rescue a thread blocked on a hung call.

### Q: How would you protect other tenants from a noisy one?

Per-tenant concurrency limits and rate limits, separate queues or weighted fair queuing, per-tenant DB connection caps, and at the extreme a cell/shard per tenant group so a bad tenant's blast radius is a small fraction of customers.

### Q: How do you size a bulkhead?

Estimate needed concurrency with Little's Law (rate x latency), add burst headroom, make sure the sum of limits fits the total capacity of the service, and tune with load tests. Revisit as latency and traffic change.

## Further reading

- Michael Nygard, *Release It!*, "Bulkheads" in the stability patterns chapter.
- Microsoft Azure Architecture Center, "Bulkhead pattern".
- Resilience4j documentation, Bulkhead module.
- AWS Builders' Library, "Workload isolation using shuffle-sharding".
- AWS Well-Architected Reliability Pillar, "Use bulkhead architectures to limit scope of impact".

## Hands-on practice

Prove that a shared concurrency pool lets one slow dependency starve healthy traffic, then fix it with per-dependency bulkheads. This is the chapter's core idea: isolate resources so one failure cannot consume everything.

### Setup

```bash
mkdir bulkhead-lab && cd bulkhead-lab && npm init -y
node --version   # 24.x
```

You need only `node:http`. Run it all on localhost.

### Steps

1. Write `deps.js`: a server on port 4001 (`/fast`, answers in 10 ms) and on port 4002 (`/slow`, answers in 3 s).
2. Write `api.js` on port 3000 with `GET /a` (calls fast) and `GET /b` (calls slow). Wrap every outgoing call in a limiter that allows a total of 10 concurrent calls shared by both (a small semaphore: `async function withLimit(limiter, fn)`).
3. Load the API on localhost: `npx autocannon -c 50 -d 15 http://localhost:3000/b` in one terminal while measuring `/a` in another. Record the `/a` p99 and error rate.
4. Replace the shared limiter with two separate ones (for example 3 for slow, 7 for fast), and make the slow limiter reject immediately with `503` when full instead of queueing.
5. Repeat the same test and record `/a` again.
6. Write a short table of before and after numbers in `RESULTS.md`.

### Done when

- [ ] With the shared pool, `/a` latency degrades badly while `/b` is under load.
- [ ] With bulkheads, `/a` p99 stays near the 10 ms baseline during the same load.
- [ ] `/b` callers over the limit get a fast `503`, not a hang.
- [ ] `RESULTS.md` explains why you chose those pool sizes.

### Stretch

- Expose in-use and rejected counts per bulkhead on a `/metrics` endpoint.
- Compare a semaphore bulkhead with a queue-with-timeout variant.
