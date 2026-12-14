---
title: Timeouts, Retries & Circuit Breakers
slug: timeouts-retries-circuit-breakers
category: performance-reliability
order: 1
must: true
xp: 20
summary: The three defences that stop one slow or failing dependency from taking your whole system down with it.
readingMinutes: 20
exercises: []
---

## TL;DR

- Every network call can succeed, fail, or **hang**. A hung call is the most dangerous: it holds a thread, socket, memory and a user's patience. **Every outbound call needs a timeout**, because the default in many clients is "wait forever".
- **Retries** turn transient failures (a dropped packet, a pod restarting) into non-events. Done naively they multiply load on an already struggling service and cause a **retry storm**. Use **exponential backoff with jitter**, a **retry budget**, and retry only **idempotent** operations (see [Idempotency](/chapters/idempotency)).
- A **circuit breaker** stops calling a dependency that is clearly failing: it *fails fast* instead of piling up timeouts, gives the dependency room to recover, and probes periodically to see if it is back.
- The three work as a stack: the timeout bounds one attempt, the retry handles transient errors, the breaker handles persistent ones. Add a **fallback** (see [Graceful Degradation](/chapters/graceful-degradation)) for what to return when all of that fails.
- Deadlines should **propagate**: if the user's request has 2 s left, a downstream call must not be allowed 5 s.

## Why one slow service takes down everything

Failures in distributed systems are rarely clean crashes. A crashed service refuses connections instantly, and the caller finds out in microseconds. A **slow** service is worse: calls succeed eventually, so nothing looks broken, but every caller is now holding resources while it waits.

Little's Law makes this concrete: `concurrent requests = arrival rate x latency`. If service A handles 200 req/s and calls B, and B normally answers in 50 ms, A has about 10 requests in flight to B. When B degrades to 5 s, A suddenly needs 1000 in flight. A's thread pool or connection pool fills, A stops answering *its* callers, and the failure propagates upstream. This is a **cascading failure**.

```mermaid
flowchart LR
    U[Users] --> GW[API gateway]
    GW --> A[Service A]
    A --> B[Service B]
    B --> DB[(Slow database)]
    DB -. "latency 50ms -> 5s" .-> B
    B -. "threads/sockets exhausted" .-> A
    A -. "pool full, requests queue" .-> GW
    GW -. "timeouts, 504s" .-> U
```
*Figure: latency in the deepest dependency climbs the call chain until the edge fails, even though only one component is actually unhealthy.*

The defences below each break a link in this chain.

## Timeouts

A timeout is an upper bound on how long you will wait. Without one, your worst-case latency is unbounded.

### Kinds of timeout

| Timeout | What it bounds | Typical value |
|---------|----------------|---------------|
| **Connect** | TCP (and TLS) handshake | 100 ms to 1 s. Short: a healthy peer in the same region connects in a few ms. |
| **Read / response** | Waiting for bytes after sending the request | Based on the endpoint's p99/p99.9 latency |
| **Write** | Sending the request body | Seconds |
| **Total / request deadline** | The entire call including redirects and body streaming | The budget you can afford |
| **Pool acquire** | Waiting for a free connection from a pool | Short, tens to hundreds of ms |
| **Idle** | Keep-alive connection sitting unused | Tens of seconds, must be shorter than the server's/LB's idle timeout, or you reuse connections the peer already closed |

A read timeout alone is not a total timeout: a server that dribbles one byte every few seconds never trips it. Always set an overall deadline too.

### Choosing a value

Start from data, not guesses. Look at the callee's latency distribution (see [Latency Percentiles](/chapters/latency-percentiles)). A common rule: set the timeout slightly above the p99.9 of healthy latency, but never above what the *caller's own caller* can wait. A timeout too low causes false failures and wasted work. A timeout too high defeats the purpose.

### Deadline propagation

Timeouts per hop do not compose well: if the edge allows 3 s, and each of five hops allows 3 s with retries, the worst case is far over budget. Instead pass a **deadline** (an absolute time, or remaining budget) down the call chain and have each hop subtract its elapsed time. gRPC does this natively with deadlines; for HTTP you pass a header carrying the remaining milliseconds. If the remaining budget is zero, do not even start the call: the caller has already given up.

### Timeouts in Node.js

Node's `fetch` (undici) has no default overall timeout for a request body, so use `AbortSignal.timeout`:

```js
async function getJson(url, { timeoutMs = 1000 } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}
```

Aborting the client side does **not** guarantee the server stopped working; it may still be processing the request. A timeout therefore leaves the outcome *unknown*, which is exactly why retried writes need idempotency.

For arbitrary promises that cannot be aborted, `Promise.race` against a timer only stops *waiting*; the underlying work continues. Prefer APIs that accept an `AbortSignal`, and clear your timer in a `finally` so you don't leak handles.

## Retries

Many failures are transient: a connection reset during a deploy, a leader election, a brief overload. Retrying hides them from users.

### What is safe to retry

Retry only when **both** hold:

1. The failure is plausibly transient: network errors, timeouts, `503`, `429` (honouring `Retry-After`), `502/504`. Do **not** retry `400`, `401`, `403`, `404`, `422`: the same request will fail the same way.
2. The operation is idempotent, or carries an idempotency key. Retrying `POST /charge` after a timeout without a key can charge twice.

### Backoff and jitter

Retrying immediately hammers a service that is already struggling. **Exponential backoff** spaces attempts out: `delay = min(cap, base * 2^attempt)`. But if 10,000 clients all failed at the same moment, they all retry at `base`, then `2*base`, in lockstep, creating periodic load spikes (**thundering herd**). **Jitter** randomises the delay to spread them out. AWS's well-known analysis recommends **full jitter**: `delay = random(0, min(cap, base * 2^attempt))`.

```js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(fn, { retries = 3, baseMs = 100, capMs = 2000, retryable = isTransient } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !retryable(err)) throw err;
      const delay = Math.random() * Math.min(capMs, baseMs * 2 ** attempt); // full jitter
      await sleep(delay);
    }
  }
}

const isTransient = (e) =>
  e.name === 'TimeoutError' || e.code === 'ECONNRESET' || [429, 502, 503, 504].includes(e.status);
```

### Retry amplification

Retries multiply across layers. If each of 3 layers retries 3 times, one user request can become `3 x 3 x 3 = 27` calls to the bottom service, exactly when it is least able to cope. Defences:

- **Retry at one layer only**, usually closest to the user or the one that has the most context. Lower layers fail fast.
- A **retry budget**: allow retries only up to a fraction of traffic (for example 10% extra requests over a sliding window). When the budget is spent, fail immediately. Envoy and gRPC implement this idea.
- A small **attempt cap** (2 to 3).
- Respect `Retry-After` and server hints that say "do not retry".

### Hedged requests

For latency-sensitive reads, you can send a second copy of the request to another replica if the first has not answered within, say, the p95 latency, and use whichever returns first. This trims tail latency at the cost of a few percent more load. Only for idempotent reads, and always with a cap. (Popularised by Google's "The Tail at Scale".)

## Circuit breakers

Retries help against blips. When a dependency is **down or badly degraded**, retries and timeouts just burn resources: every call waits the full timeout and then fails. A circuit breaker (named after the electrical device, popularised by Michael Nygard's *Release It!*) observes recent calls and, once failures cross a threshold, **opens** and rejects calls immediately.

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: failure rate over threshold (or N consecutive failures)
    Open --> HalfOpen: cool-down elapsed
    HalfOpen --> Closed: probe calls succeed
    HalfOpen --> Open: a probe fails
    Closed: Closed - calls pass through, failures counted
    Open: Open - calls fail fast, nothing sent
    HalfOpen: Half-open - limited trial calls
```
*Figure: the three breaker states. Open protects the dependency and the caller; half-open lets recovery be detected without a flood.*

- **Closed**: normal. Calls go through; the breaker tracks successes/failures in a rolling window.
- **Open**: calls are rejected instantly with a "circuit open" error, no network traffic. The failing service gets breathing room, and the caller's threads are freed immediately.
- **Half-open**: after a cool-down (say 10 to 30 s), allow a few trial calls. If they succeed, close; if any fail, re-open (often with a longer cool-down).

### Tuning

- **Trip condition**: failure *rate* over a minimum volume (for example 50% of the last 20+ calls) beats "5 consecutive failures", which is noisy at low traffic. Also trip on **slow calls** (latency over threshold), since slowness is the more common failure.
- **What counts as failure**: timeouts, connection errors and 5xx. Not 4xx: a validation error says nothing about dependency health.
- **Scope**: one breaker **per dependency** (or per host/endpoint), not global; otherwise one bad endpoint blocks healthy ones.
- **Per-instance state**: each caller instance usually keeps its own breaker. That is simple and decentralised; the trade-off is each instance must learn separately.

### A minimal breaker in Node.js

```js
class CircuitBreaker {
  constructor({ failureThreshold = 5, cooldownMs = 10_000, halfOpenMax = 1 } = {}) {
    Object.assign(this, { failureThreshold, cooldownMs, halfOpenMax });
    this.state = 'closed'; this.failures = 0; this.openedAt = 0; this.trials = 0;
  }
  async exec(fn) {
    if (this.state === 'open') {
      if (Date.now() - this.openedAt < this.cooldownMs) throw new Error('circuit open');
      this.state = 'half-open'; this.trials = 0;
    }
    if (this.state === 'half-open' && this.trials++ >= this.halfOpenMax) throw new Error('circuit open');
    try {
      const result = await fn();
      this.state = 'closed'; this.failures = 0;
      return result;
    } catch (err) {
      if (++this.failures >= this.failureThreshold || this.state === 'half-open') {
        this.state = 'open'; this.openedAt = Date.now();
      }
      throw err;
    }
  }
}
```

In production use a library (`opossum` in Node, Resilience4j in Java, Polly in .NET) or put the logic in a service mesh / sidecar (see [Service Mesh](/chapters/service-mesh)).

## Putting it together

Order matters. The usual nesting, outermost first: **fallback, circuit breaker, retry, timeout** around the raw call. The breaker sits outside the retry so one logical call (with its retries) counts once; each attempt has its own timeout; the overall deadline caps the sum.

```mermaid
sequenceDiagram
    participant C as Caller
    participant CB as Circuit breaker
    participant R as Retry policy
    participant S as Downstream service
    C->>CB: call()
    CB->>R: closed, allow
    R->>S: attempt 1 (timeout 300ms)
    S--xR: timeout
    R->>R: wait random(0, 100ms)
    R->>S: attempt 2 (timeout 300ms)
    S-->>R: 200 OK
    R-->>CB: success
    CB-->>C: result
    Note over C,S: If failures keep happening the breaker opens and C gets an instant error, then a fallback
```
*Figure: timeout bounds each attempt, retry absorbs the blip, the breaker watches the outcome.*

## Real-world examples

- **Netflix Hystrix** popularised circuit breakers and bulkheads (see [Bulkhead Pattern](/chapters/bulkhead-pattern)) in microservices; it is in maintenance mode, and Resilience4j replaced it in the JVM world.
- **AWS SDKs** ship with exponential backoff and jitter by default, and newer SDKs add a client-side retry token bucket so retries cannot exceed a fraction of traffic.
- **Envoy / Istio** provide per-route timeouts, retry policies with budgets, and outlier detection (ejecting unhealthy hosts, a host-level breaker).
- **Stripe** documents idempotency keys precisely so clients can safely retry after timeouts.
- **Google SRE** describes "retry storms" and per-client retry budgets as a standard cause of outages that outlive the original fault.

## Trade-offs

| Choice | Upside | Downside |
|--------|--------|----------|
| Short timeouts | Fast failure, frees resources | False timeouts on slow-but-OK calls, wasted work, more retries |
| Long timeouts | Fewer false failures | Resource pile-up, long tails, cascading failure |
| More retries | Higher success on transient faults | Load amplification, longer worst-case latency, duplicates for non-idempotent ops |
| Sensitive breaker | Protects early | Flaps on noise, rejects healthy traffic |
| Lax breaker | Few false trips | Opens too late to help |
| Per-instance breaker | Simple, no coordination | Slow collective learning |

## Common pitfalls

- **No timeout at all** (or relying on OS TCP timeouts measured in minutes).
- **Retrying non-idempotent calls**, or retrying 4xx errors.
- **Retries without jitter**, or retries at every layer.
- **Timeouts longer than the caller's own timeout**: the work finishes after nobody is listening.
- **Breaker without a fallback**: you fail fast but still fail; decide the user-visible behaviour in advance.
- **Counting 4xx as breaker failures**, so a burst of bad client input opens the circuit.
- **Ignoring the half-open stampede**: letting every waiting request through when the cool-down ends re-kills the recovering service.
- **Never testing it**: inject latency and failures (chaos testing, see [Load Testing](/chapters/load-testing)) to check the behaviour actually works.

## Interview questions

### Q: Why is a slow dependency worse than a dead one?

A dead one fails fast (connection refused), so callers free resources instantly. A slow one holds threads, sockets and memory for the full latency. By Little's Law, concurrency equals rate times latency, so a latency jump forces concurrency up until a pool saturates and the caller itself becomes unresponsive, spreading the failure upstream.

### Q: What is a retry storm and how do you prevent it?

When a dependency is degraded, each client retries, multiplying traffic, which keeps the dependency degraded even after the original cause is gone. Prevent with exponential backoff plus jitter, retrying at one layer only, a retry budget (a fraction of traffic), small attempt caps, circuit breakers, and server-side load shedding (see [Load Shedding](/chapters/load-shedding)).

### Q: Why jitter, and what is full jitter?

Without jitter, clients that failed together retry together, producing synchronised spikes. Full jitter picks the delay uniformly from `0` to the exponential cap, spreading retries across the window. AWS's analysis showed it completes the same work with far less contention than plain exponential backoff.

### Q: Explain the three circuit-breaker states.

Closed passes calls and tracks failures. When the failure rate crosses a threshold it opens: calls fail immediately without touching the dependency. After a cool-down it goes half-open and lets a few probes through; success closes it, failure re-opens it.

### Q: A request times out. Is it safe to retry a `POST /orders`?

Not by default. The timeout means the outcome is unknown; the server may have created the order. Use an idempotency key so the server de-duplicates, or make the operation naturally idempotent. See [Idempotency](/chapters/idempotency).

### Q: How would you pick a timeout for a downstream call?

Measure the downstream's healthy latency distribution, set it a bit above p99.9, cap it by the remaining deadline from the upstream caller, and add separate connect and pool-acquire timeouts. Revisit with real data. Propagate the deadline so downstream hops don't exceed the user's budget.

### Q: Where do you place the breaker relative to the retry?

Outside it, so a logical call with its retries counts as one outcome. Otherwise the breaker sees every attempt and trips earlier, and retries keep hammering after it opens. The fallback wraps the breaker.

### Q: Should the breaker be shared across instances?

Usually no. Per-instance breakers are simple and have no extra dependency or failure mode. A shared one learns faster but needs a store that is itself a dependency. Mesh-level outlier detection gives a middle path.

## Further reading

- Michael Nygard, *Release It!* (Stability patterns: Timeouts, Circuit Breaker, Bulkheads).
- AWS Builders' Library, "Timeouts, retries, and backoff with jitter" and "Using load shedding to avoid overload".
- Marc Brooker, "Exponential Backoff And Jitter" (AWS Architecture Blog).
- Google SRE Book, chapters "Handling Overload" and "Addressing Cascading Failures".
- Jeff Dean and Luiz Barroso, "The Tail at Scale" (hedged requests).
- Martin Fowler, "CircuitBreaker" (martinfowler.com/bliki).

## Hands-on practice

Build a resilient HTTP client wrapper with a timeout, retries with backoff and jitter, and a circuit breaker, then test it against a flaky local service. This is the chapter's core idea: bounded waiting, bounded retrying, and failing fast when a dependency is known to be down.

### Setup

```bash
mkdir resilience-lab && cd resilience-lab && npm init -y
node --version   # 24.x
```

Use `node:http`, `fetch`, `AbortSignal.timeout`, and `node:test`.

### Steps

1. Write `flaky.js` on port 4000 with a `POST /mode` switch: `ok`, `slow` (5 s), `error` (500), and `flaky` (fails 50% of the time). Count requests it receives on `GET /stats`.
2. Write `client.js` exporting `async function call(url, opts)`. First add only a 300 ms timeout via `AbortSignal.timeout`.
3. Add retries: max 3 attempts, only for idempotent methods and for timeouts or 5xx, with `delay = random(0, base * 2 ** attempt)` (full jitter) and an overall deadline across attempts.
4. Add a circuit breaker with states closed, open, half-open: open after 5 failures in a 10 s window, stay open 5 s, then allow one probe. While open, throw immediately without making a network call.
5. Write `node:test` tests that drive `flaky.js` through each mode and assert: slow mode returns within the deadline, flaky mode succeeds most of the time, and open circuit makes zero requests to the server (check `/stats`).
6. Run 100 calls against the `error` mode with retries but no breaker, then with the breaker, and compare how many requests reached `flaky.js`.

### Done when

- [ ] A call to the slow mode fails in about 300 ms (or your deadline), never 5 s.
- [ ] Retry delays are randomised and capped, and non-idempotent `POST` is not retried.
- [ ] After the breaker opens, calls fail in under 5 ms and the server's request count stops rising.
- [ ] After the downstream recovers, a half-open probe closes the circuit again.

### Stretch

- Add a retry budget (for example retries may be at most 10% of requests) to prevent retry storms.
- Emit state-change events and log them so you can chart the breaker over time.
