---
title: Design Rate Limiter
slug: design-rate-limiter
category: system-design
order: 4
must: false
xp: 10
summary: Design a distributed rate limiter that protects services from overload and abuse, covering algorithms, shared state in Redis, and failure behaviour.
readingMinutes: 12
exercises: []
---

## TL;DR

- A rate limiter caps how many requests a client may make in a time window, protecting capacity, fairness and cost. Over the limit you answer **HTTP 429 Too Many Requests** with a `Retry-After` header.
- The common algorithms are **token bucket**, **leaky bucket**, **fixed window counter**, **sliding window log** and **sliding window counter**. Token bucket is the usual default: it allows bursts and needs O(1) memory per key.
- In a distributed system the counters must live in **shared state** (typically Redis) and be updated **atomically** (a Lua script or `INCR` plus `EXPIRE`), otherwise concurrent servers over-admit.
- Place the limiter at the **API gateway** or a middleware layer, with rules keyed by user, API key, IP or endpoint.
- Decide up front what happens when the limiter's store is down: **fail open** (availability) or **fail closed** (protection). See [Rate Limiting](/chapters/rate-limiting) for the building-block basics; this chapter is the full design.

## 1. Requirements

**Functional**
- Limit requests per client identity (user id, API key, IP) and per endpoint, with configurable rules (for example 100 per minute for free tier, 1,000 for paid; 5 per minute for login attempts).
- Return a clear signal when throttled (429, `Retry-After`, `X-RateLimit-Remaining`).
- Rules changeable without redeploying.

**Non-functional**
- Very low overhead: the check is on every request, so add only about 1 to 2 ms.
- Accurate enough under concurrency; small over-admission is acceptable, large is not.
- Highly available: the limiter must not become the outage.
- Works across many gateway or app instances (distributed).

Example context: IRCTC Tatkal booking opens at 10:00 and millions of requests arrive in seconds; the limiter must protect booking from bots and bursts without refusing legitimate users.

## 2. Estimates

Assume 10M DAU and a peak of 100K requests per second across the fleet. Each request does one limiter check, so **100K checks/s**. State per key: a counter and timestamp, about 50 to 100 bytes. With 10M active keys that is about 1 GB: a single Redis node holds it, but 100K to 200K ops/s is near one node's comfortable limit, so plan to **shard keys across Redis nodes** (see [Consistent Hashing](/chapters/consistent-hashing)). See [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

## 3. Where to put it

| Placement | Pros | Cons |
|-----------|------|------|
| Client-side | Cheap | Untrusted, trivially bypassed |
| In each app server (local memory) | No network hop | Per-instance limits: with N servers a user effectively gets N times the limit unless traffic is sticky |
| **API gateway / edge middleware** | One place, protects everything behind, no app changes | Gateway becomes a critical dependency |
| Dedicated rate limit service (called by gateway) | Reusable, central policy | Extra network hop and a new service to scale |

Most designs: limiter logic inside the [API Gateway](/chapters/api-gateway) backed by Redis, plus coarse L7 limits at the CDN or WAF for volumetric abuse.

## 4. Algorithms

### Token bucket

A bucket holds up to `capacity` tokens and refills at `rate` tokens per second. Each request takes one token; if none, reject. Allows bursts up to capacity and a steady rate thereafter. State: `(tokens, lastRefillTime)`.

```js
class TokenBucket {
  constructor(capacity, refillPerSec, now = Date.now) {
    this.capacity = capacity;
    this.rate = refillPerSec;
    this.tokens = capacity;
    this.last = now();
    this.now = now;
  }
  tryTake(n = 1) {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens >= n) { this.tokens -= n; return true; }
    return false;
  }
}
```
Lazy refill (compute on access) means no timer per key.

### Leaky bucket

Requests enter a FIFO queue drained at a fixed rate; a full queue drops requests. It **smooths** traffic to a constant output rate, good for protecting a downstream with fixed capacity, but bursts add queueing latency and old requests can starve fresh ones.

### Fixed window counter

Count requests in the current window (`floor(now / 60s)`); reject above the limit. Trivial (`INCR` + `EXPIRE`) but has the **boundary burst** flaw: 100 requests at 12:00:59 and 100 more at 12:01:00 means 200 in two seconds while each window shows 100.

### Sliding window log

Keep a timestamp per request (Redis sorted set), drop entries older than the window, count the rest. Exact, but memory is O(requests in window) per key: costly at high limits.

### Sliding window counter

Hybrid: keep counters for the current and previous fixed windows, estimate `prev * (1 - elapsedFraction) + current`. Cloudflare reported this approximation was off by only a tiny fraction in their traffic. O(1) memory, smooth, widely used.

| Algorithm | Memory per key | Bursts | Accuracy | Notes |
|-----------|----------------|--------|----------|-------|
| Token bucket | O(1) | Allowed up to capacity | Good | Default (AWS, Stripe style) |
| Leaky bucket | O(queue) | Smoothed | Good | Constant output |
| Fixed window | O(1) | 2x at boundary | Poor | Simplest |
| Sliding log | O(limit) | Exact | Exact | Memory heavy |
| Sliding counter | O(1) | Smooth | Approximate | Great compromise |

## 5. High-level design

```mermaid
flowchart LR
    C[Client] --> GW[API gateway<br/>rate limit middleware]
    GW -->|allowed| S[Backend services]
    GW -->|429 + Retry-After| C
    GW <--> R[(Redis cluster<br/>counters / buckets)]
    CFG[(Rules store<br/>etcd / DB)] --> GW
    ADM[Admin / config API] --> CFG
    GW --> M[Metrics: allowed, throttled]
```
*Figure: the gateway checks Redis per request; rules are cached locally and refreshed from a config store.*

Flow: extract the key (API key, else user id from the token, else IP) and the matching rule; run the atomic check against Redis; on allow, forward and set `X-RateLimit-Remaining`; on deny, return 429 with `Retry-After`.

Rule example:

```yaml
- domain: auth
  descriptor: login_attempt
  key: ip
  limit: 5
  window: 60s
- domain: api
  key: api_key
  tier: free
  limit: 100
  window: 60s
```

## 6. Deep dive: distributed correctness

### The race condition

Naive logic: `GET count; if count < limit: INCR`. Two gateways read 99 at once, both pass, count becomes 101. Fix by making check-and-update **atomic** in Redis. Fixed window needs only `INCR` (atomic, returns the new value) followed by `EXPIRE` on first increment. Token bucket needs a **Lua script** because it reads, computes and writes multiple fields:

```lua
-- KEYS[1] = bucket key; ARGV = capacity, refillPerSec, nowMs, cost
local d = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local capacity, rate, now, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local tokens = tonumber(d[1]) or capacity
local ts = tonumber(d[2]) or now
tokens = math.min(capacity, tokens + (now - ts) / 1000 * rate)
local allowed = tokens >= cost
if allowed then tokens = tokens - cost end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate * 1000) * 2)
return allowed and 1 or 0
```

Redis runs scripts atomically and single-threaded per shard, so concurrent gateways cannot interleave. Using the **gateway's clock** for `now` risks skew; pass Redis `TIME` inside the script if clocks differ. In Node.js with `ioredis`:

```js
const allowed = await redis.eval(luaSrc, 1, `rl:${apiKey}`, 100, 1.67, Date.now(), 1);
if (!allowed) return res.status(429).set('Retry-After', '1').end();
```

### Latency and cost

One Redis round trip per request, about 0.2 to 1 ms in-zone. To cut load: keep a **local approximate budget** per gateway (each instance takes a slice of the global limit, synchronising periodically). Trade accuracy for speed; fine for generous limits, not for a 5-per-minute login limit.

### Multi-region

Strict global limits need cross-region coordination, which is slow. Common compromise: enforce **per-region limits** (global limit divided by region share) and reconcile asynchronously. State clearly that the limit is then approximate, an instance of the consistency trade-off in [CAP Theorem](/chapters/cap-theorem).

### Failure of the limiter store

| Policy | Behaviour | Use when |
|--------|-----------|----------|
| Fail open | Allow all traffic if Redis is unreachable | Availability matters more; backend has its own protection |
| Fail closed | Reject traffic | Security-critical limits (login, OTP) |
| Local fallback | Per-instance in-memory limit | Good default: degraded but bounded |

Always set a short timeout (for example 20 to 50 ms) on the Redis call so the limiter cannot stall requests. See [Timeouts, Retries and Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).

## 7. Response contract

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 30
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 30
```

Clients should respond with exponential backoff and jitter. `X-RateLimit-*` headers are conventional; an IETF draft standardises `RateLimit-*`. Log throttled events and alert on spikes.

## 8. Bottlenecks and extensions

- **Hot keys:** one abusive IP or a huge customer hits one Redis shard. Spread by hashing; consider a local pre-check that drops obviously over-limit keys before going to Redis (see [Hot Keys](/chapters/hot-keys)).
- **Identification problems:** IP limits punish users behind NAT and are evaded by botnets; combine IP, user, device and behaviour signals.
- **Priorities and cost-based limits:** charge expensive endpoints more tokens (`cost` parameter above).
- **Load shedding is different:** rate limiting is per-client fairness; [load shedding](/chapters/load-shedding) protects the whole service by dropping low-priority work when overloaded. Use both.
- **Queueing flash crowds** (Tatkal, ticket sales): add a virtual waiting room that admits users at a controlled rate rather than hard rejecting.

## Real-world examples

- **Stripe** documents token-bucket rate limiters plus separate load shedders for traffic spikes and concurrent request limiters.
- **Cloudflare** uses a sliding window counter approximation for rate limiting rules at the edge.
- **GitHub API** limits to 5,000 requests per hour for authenticated users and returns `x-ratelimit-*` headers.
- **AWS API Gateway** applies token-bucket throttling with burst and steady-state settings.
- **Envoy** offers a global rate limit service (gRPC) backed by Redis.

## Trade-offs

| Decision | Option A | Option B |
|----------|----------|----------|
| Algorithm | Token bucket: bursts allowed | Leaky bucket: smooth output |
| Accuracy vs cost | Sliding log: exact, memory heavy | Sliding counter: approximate, O(1) |
| Placement | Gateway: central | In-app: finer context but duplicated |
| State | Central Redis: accurate, extra hop | Local counters: fast, inaccurate across instances |
| Failure mode | Fail open: available, unprotected | Fail closed: protected, may cause outage |
| Identity | IP: no auth required | User or key: accurate, needs auth first |

## Common pitfalls

1. **Non-atomic read-modify-write** on counters.
2. **Fixed windows** letting double-limit bursts at boundaries.
3. **Forgetting `EXPIRE`**, so keys accumulate forever.
4. **Per-instance limits** that scale with fleet size.
5. **Relying on client clocks** or inconsistent server clocks.
6. **No `Retry-After`**, so clients retry immediately and make it worse.
7. **Trusting `X-Forwarded-For`** blindly; spoofable unless set by your own proxy.
8. **Limiter outage causing a full outage**, with no timeout or fallback.
9. **Rate limiting after expensive work** (for example after body parsing and auth); check early and cheaply.

## Interview questions

### Q: Which algorithm would you choose and why?

Token bucket: O(1) memory, lets legitimate clients burst up to capacity while enforcing a long-run average rate, and is easy to implement atomically in Redis. If traffic must be smoothed for a fixed-capacity downstream, leaky bucket; if I need simple per-minute quotas, a sliding window counter.

### Q: How do you make it work across many servers?

Keep counters in a shared store such as Redis, shard keys across nodes, and make check-and-update atomic with `INCR` or a Lua script. Use short timeouts and a defined fail-open or local-fallback policy, and consider local token leasing to reduce round trips.

### Q: What is the problem with fixed windows?

Burst at the boundary: a client can send the limit at the end of one window and again at the start of the next, doubling the effective rate over a short span. Sliding window log or counter fixes this.

### Q: What happens when Redis is down?

Depends on the limit's purpose. Use fail open for general API limits (backend must survive on its own), fail closed or a conservative local limit for security-sensitive endpoints such as login and OTP. Always bound the Redis call with a timeout and alert on fallback mode.

### Q: Rate limiting vs load shedding vs backpressure?

Rate limiting enforces per-client quotas for fairness and abuse control. Load shedding rejects work when the system itself is overloaded, regardless of who sent it. Backpressure slows producers by signalling that consumers are saturated. See [Rate Limiting](/chapters/rate-limiting) and [Load Shedding](/chapters/load-shedding).

### Q: How do you rate limit by user across regions?

Either route a user's limit checks to a home region, split the global quota into regional budgets, or accept approximate enforcement with asynchronous reconciliation. Strong global accuracy costs a cross-region round trip per request, usually not worth it.

### Q: How would you protect a Tatkal-style flash sale?

Layered: CDN/WAF bot filtering, per-IP and per-account limits at the gateway, a waiting room queue to admit users at the system's service rate, strict limits on login and captcha endpoints, and [idempotent](/chapters/idempotency) booking calls so retries do not double-book.

## Further reading

- Stripe engineering blog, "Scaling your API with rate limiters".
- Cloudflare blog, "How we built rate limiting capable of scaling to millions of domains".
- Redis documentation: Lua scripting and `INCR` patterns ("Rate limiter" pattern).
- IETF draft, "RateLimit header fields for HTTP".
- Related: [Rate Limiting](/chapters/rate-limiting), [API Gateway](/chapters/api-gateway), [Distributed Caching](/chapters/distributed-caching).

## Hands-on practice

Implement token bucket and sliding-window-counter limiters as an HTTP middleware, and compare their behavior under bursts. It exercises the chapter's algorithm trade-offs and the need for atomicity when state is shared.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `limiter.mjs` with a `node:http` server and a `limit(req)` hook keyed by client IP or an `x-api-key` header.
2. Implement `tokenBucket({capacity: 10, refillPerSec: 5})` storing `{tokens, last}` per key and refilling lazily from elapsed time.
3. Implement `slidingWindowCounter({limit: 10, windowMs: 1000})` using the current and previous window counts weighted by elapsed fraction.
4. Return `429` with `Retry-After` and `X-RateLimit-Remaining` headers when rejected.
5. Write a load script using `fetch` that sends a burst of 30 requests, waits 1 second, then 30 more; print the accepted count per phase for each algorithm.
6. Run 1000 distinct keys and measure memory; add periodic cleanup of idle keys.
7. In `design.md`, describe how you would make this atomic across servers using a Redis Lua script, and what happens if Redis is down (fail open or closed).

### Done when

- [ ] The token bucket allows the initial burst of 10, then roughly 5 per second.
- [ ] The sliding window never accepts more than about 10 in any 1-second window.
- [ ] Rejected responses carry a sensible `Retry-After`.
- [ ] You can explain why two servers with local counters allow 2x the limit.

### Stretch

- Implement the Redis version with `EVAL` and test it with two Node processes.
- Add per-route limits and a global limit together.
