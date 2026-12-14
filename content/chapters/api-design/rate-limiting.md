---
title: Rate Limiting
slug: rate-limiting
category: api-design
order: 5
must: true
xp: 20
summary: Cap how many requests a client may make per time window, to protect capacity, enforce fairness and contain abuse, using token bucket, leaky bucket or window algorithms.
readingMinutes: 17
exercises: []
---

## TL;DR

- **Rate limiting** restricts how often a caller (user, API key, IP, tenant) may hit an operation. It protects against overload and abuse, enforces fairness and plan quotas, and controls cost.
- It is not the same as **load shedding** ([Load Shedding](/chapters/load-shedding)): rate limiting enforces a per-client policy; load shedding drops work when the *server* is overloaded regardless of who sent it.
- The main algorithms: **fixed window** (simple, bursty at edges), **sliding window log** (exact, memory heavy), **sliding window counter** (approximate, cheap), **token bucket** (allows bursts, the most common), **leaky bucket** (smooths output to a constant rate).
- In a multi-instance deployment the counters must be **shared**, typically in [Redis](/chapters/redis-basics) using an **atomic Lua script** (or `INCR` + `EXPIRE`), or enforced at the [API gateway](/chapters/api-gateway).
- Reject with **`429 Too Many Requests`** plus `Retry-After`, and ideally `RateLimit-*` headers. Clients should respond with exponential backoff with jitter.
- Decide the **key** (per IP vs user vs API key vs endpoint), the **failure mode** (fail open or closed when Redis is down) and the **limits per tier**.

## Why rate limit

| Goal | Example |
|------|---------|
| Protect availability | A buggy client retry loop or a scraper must not starve everyone else |
| Fairness (noisy neighbor) | One tenant in a [multi-tenant](/chapters/multi-tenant-architecture) system cannot use 90% of capacity |
| Security | Slow down credential stuffing and OTP brute force on `/login` ([Password Hashing](/chapters/password-hashing)) |
| Cost control | Calls to paid downstreams (SMS, LLM, maps) |
| Monetization | Free plan 60 req/min, Pro 1,000 req/min |
| Back-pressure | Pushes slowness back to producers ([Backpressure](/chapters/backpressure)) |

Where it runs: at the edge (CDN/WAF), at the [API gateway](/chapters/api-gateway) or [load balancer](/chapters/load-balancing), in a service middleware, or as a sidecar in a [service mesh](/chapters/service-mesh). Cheap coarse limits (per IP) go early; precise business limits (per user per endpoint) go where identity is known.

```mermaid
flowchart LR
    C[Client] --> E["Edge / WAF<br/>coarse per-IP limit"]
    E --> G["API gateway<br/>per API key / plan"]
    G --> R[("Redis<br/>shared counters")]
    G --> S["Service<br/>per-endpoint / per-user limits"]
    S --> D["Expensive downstream<br/>own limiter + concurrency cap"]
    G -- over limit --> X["429 Too Many Requests<br/>Retry-After"]
```
*Figure: layered rate limiting. Each layer protects the one behind it; a shared store keeps counters consistent across instances.*

## Choosing the key

- **IP address**: works unauthenticated, but NAT, corporate proxies and mobile carriers put thousands of users behind one IP, and attackers rotate IPs. Behind a proxy use the trusted `X-Forwarded-For` hop only; never trust a client-supplied value blindly.
- **User ID / API key / tenant ID**: the right unit for authenticated APIs ([API Keys](/chapters/api-keys)).
- **Endpoint-specific**: `POST /login` 5/min per account+IP; `GET /search` 100/min; reads and writes often differ.
- **Composite**: `tenant:endpoint` or `ip + username` for login.
- **Cost-weighted**: a request costs N tokens (an export costs 50, a read costs 1). GitHub's GraphQL API computes a "point" cost per query.
- **Concurrency limits** are a complement: "at most 10 in flight per user" bounds expensive long requests that a per-minute rate misses.

## Algorithms

### 1. Fixed window counter

Count requests in each wall-clock window (`minute = floor(now / 60)`); reject when the count exceeds the limit.

- Pros: one counter per key, trivial (`INCR key:minute`, `EXPIRE`).
- Cons: **boundary burst**. With 100/min a client can send 100 at 12:00:59 and 100 at 12:01:00, so 200 in two seconds.

### 2. Sliding window log

Store a timestamp per request in a sorted set; remove those older than the window; allow if the remaining count is below the limit.

- Pros: exact.
- Cons: memory O(limit) per key, and more work per request. Fine for small limits (login attempts), poor for 10,000/min per key.

### 3. Sliding window counter (hybrid)

Keep the current and previous fixed-window counts and weight the previous one by the overlap:

`estimate = current + previous * (1 - elapsedFractionOfCurrentWindow)`

- Pros: two counters per key, smooths the boundary burst. Cloudflare reported this approximation to be very accurate in practice (they cite a very small error rate on a large traffic sample).
- Cons: an approximation that assumes the previous window's requests were evenly spread.

### 4. Token bucket

A bucket holds up to `capacity` tokens and refills at `refillRate` tokens per second. Each request removes a token (or N for cost); if the bucket is empty, reject.

```mermaid
flowchart LR
    R["Refill: r tokens per second<br/>(never above capacity)"] --> B(("Bucket<br/>capacity C"))
    Q[Request] --> D{"tokens >= cost?"}
    B --- D
    D -- yes --> A["Take tokens, allow"]
    D -- no --> X["Reject 429"]
```
*Figure: token bucket. Capacity sets the allowed burst, the refill rate sets the sustained average.*

- Pros: allows **bursts up to capacity** while enforcing a long-run average; O(1) memory (two numbers: `tokens`, `lastRefill`); easy to add per-request cost. Used by Stripe and AWS API Gateway, and described in many cloud docs.
- Cons: two parameters to tune; the burst can still hit a downstream hard.

Lazy refill means no timer: on each request compute `tokens = min(capacity, tokens + (now - last) * rate)`.

### 5. Leaky bucket

Requests enter a queue (the bucket) that drains at a **constant rate**. If the queue is full, new requests are dropped. As a *meter* it is nearly equivalent to token bucket; as a *queue* it **smooths bursts into a steady outflow**, which suits protecting a fragile downstream (nginx's `limit_req` implements this, with `burst` as the queue size and `nodelay` to serve burst immediately).

| Algorithm | Memory per key | Burst behavior | Accuracy | Typical use |
|-----------|----------------|----------------|----------|-------------|
| Fixed window | 1 counter | Up to 2x at boundary | Low | Quick and rough quotas |
| Sliding log | O(limit) | None | Exact | Low limits, security (login) |
| Sliding counter | 2 counters | Smooth, approximate | High | High-volume APIs |
| Token bucket | 2 numbers | Allows bursts to capacity | Exact for the model | Default for public APIs |
| Leaky bucket | queue or 2 numbers | Smoothed | Exact | Protecting fragile backends |

### In-memory token bucket in Node.js

```js
class TokenBucket {
  constructor(capacity, refillPerSec, now = () => Date.now()) {
    this.capacity = capacity; this.rate = refillPerSec; this.now = now;
    this.tokens = capacity; this.last = now();
  }
  take(cost = 1) {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens >= cost) { this.tokens -= cost; return { allowed: true, retryAfterSec: 0 }; }
    return { allowed: false, retryAfterSec: Math.ceil((cost - this.tokens) / this.rate) };
  }
}

const buckets = new Map();   // key -> bucket. Real code needs eviction (see pitfalls)
function limiter(capacity, perSec) {
  return (req, res, next) => {
    const key = req.user?.id ?? req.ip;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = new TokenBucket(capacity, perSec)));
    const r = b.take();
    res.set('RateLimit-Limit', String(capacity));
    if (!r.allowed) {
      res.set('Retry-After', String(r.retryAfterSec));
      return res.status(429).json({ title: 'Too Many Requests', status: 429 });
    }
    next();
  };
}
app.use('/api', limiter(20, 5));   // burst 20, sustained 5 req/s
```

Injecting `now` makes the class unit-testable without sleeping. This works only for **one process**; with several instances each has its own bucket and the effective limit multiplies by the instance count.

## Distributed rate limiting

```mermaid
sequenceDiagram
    participant C as Client
    participant A as App instance
    participant R as Redis
    C->>A: GET /api/items
    A->>R: EVAL token_bucket.lua key capacity rate now cost
    Note over R: read state, refill, decide, write<br/>all inside one atomic script
    R-->>A: allowed=1, remaining=17
    A-->>C: 200 + RateLimit headers
    C->>A: burst of requests
    A->>R: EVAL ...
    R-->>A: allowed=0, retryAfter=3
    A-->>C: 429 + Retry-After: 3
```
*Figure: a shared Redis counter makes the limit global across instances. The Lua script avoids check-then-set races.*

**The race:** `GET count; if count < limit then INCR` lets two concurrent requests both read 99 and both pass. Fixes: use an atomic `INCR` (returns the new value), or a Lua script (Redis runs it atomically on a single thread).

```js
// Fixed-window with INCR: simplest correct distributed limiter
async function allow(redis, key, limit, windowSec) {
  const bucket = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSec)}`;
  const n = await redis.incr(bucket);
  if (n === 1) await redis.expire(bucket, windowSec);   // small gap if we crash between the two calls; Lua closes it
  return n <= limit;
}
```

```lua
-- token bucket in Redis (KEYS[1]=key; ARGV: capacity, ratePerSec, nowMs, cost)
local s = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local cap, rate, now, cost = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local tokens = tonumber(s[1]) or cap
local ts = tonumber(s[2]) or now
tokens = math.min(cap, tokens + math.max(0, now - ts) / 1000 * rate)
local allowed = tokens >= cost
if allowed then tokens = tokens - cost end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(cap / rate * 1000) * 2)   -- idle keys expire
return { allowed and 1 or 0, math.floor(tokens) }
```

Design points for the distributed case:

- **Clock**: use the Redis server clock (`TIME`) or accept small skew; do not trust client clocks.
- **Latency**: one Redis round trip per request adds about a millisecond. Mitigations: **local approximate counters synced periodically** (each node takes a slice of the budget, e.g. leases of tokens), or limit at the edge with a cheap local pre-check.
- **Failure mode**: if Redis is down, **fail open** (allow; protects availability, risks overload) or **fail closed** (reject; protects backend, causes outage). Public APIs usually fail open for availability with a local fallback limiter; security-critical limits (login, OTP) fail closed or fall back to a stricter local limit.
- **Sharding**: hash the limiter key across Redis nodes ([Consistent Hashing](/chapters/consistent-hashing)); hot keys (a single huge tenant) need special handling ([Hot Keys](/chapters/hot-keys)).
- **Accuracy vs cost**: strict global exactness costs coordination; "approximately right, within a few percent" is almost always acceptable.

The complete system-design version of this problem is in [Design a Rate Limiter](/chapters/design-rate-limiter).

## What the client sees

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 30
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 30
Content-Type: application/problem+json

{"title":"Rate limit exceeded","status":429,"detail":"100 requests per minute allowed"}
```

- `Retry-After` is standard (seconds or HTTP date). The `RateLimit-Limit/Remaining/Reset` headers come from an IETF draft (`draft-ietf-httpapi-ratelimit-headers`); older de facto names are `X-RateLimit-*` (GitHub, Twitter). Document whichever you use.
- Return **`429`** for client policy limits and **`503`** for server overload. Some APIs historically used `403` (GitHub's primary limit) but `429` is the right code ([HTTP Methods & Status Codes](/chapters/http-methods-status-codes)).
- Do not count rejected requests against the client indefinitely, or a client can never recover; many designs count them only for abuse detection.

**Client side:** honor `Retry-After`; otherwise exponential backoff with **jitter** (`sleep = random(0, min(cap, base * 2^attempt))`) so synchronized clients do not retry in lockstep (a thundering herd). See [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers). A good client also self-throttles using `RateLimit-Remaining`.

## Related controls

- **Quotas**: long-window allowances (10,000 calls per month), enforced and billed separately from burst limits.
- **Concurrency limits / bulkheads**: cap in-flight work per client or per dependency ([Bulkhead Pattern](/chapters/bulkhead-pattern)).
- **Load shedding & adaptive throttling**: when the whole service is hot, drop low-priority traffic first ([Load Shedding](/chapters/load-shedding)).
- **Request cost accounting**: limit by cost points rather than raw count.
- **Idempotency**: retried requests after a `429` must be safe ([Idempotency](/chapters/idempotency)).
- **Authentication hardening**: progressive delays, CAPTCHA and account lockouts for login.

## Real-world examples

- **Stripe** uses token-bucket style limiters plus separate concurrency and load-shedding limiters ("traffic prioritization": critical requests such as charges survive over lower-priority ones). The live-mode default is 100 operations/second, with a lower limit in test mode.
- **GitHub**: 5,000 requests/hour for authenticated REST users (60/hour unauthenticated), with `X-RateLimit-*` headers, plus secondary limits for bursts and concurrency; GraphQL uses a point cost model.
- **Cloudflare** and **nginx** (`limit_req`, leaky bucket with `burst`) rate limit at the edge; Cloudflare popularized the sliding window counter approximation.
- **AWS API Gateway** has token-bucket account and per-stage/per-key throttles (rate and burst) and usage plans for quotas. DynamoDB uses token buckets for provisioned capacity.
- **Twitter/X** and **Slack** publish per-method tiers; Slack returns `429` with `Retry-After`.

## Trade-offs

- **Burst tolerance vs smoothing**: token bucket permits bursts (good UX for interactive clients, harder on the backend); leaky bucket smooths (kinder to downstreams, adds queueing delay).
- **Accuracy vs cost**: sliding log is exact but memory-hungry; counters are cheap but approximate.
- **Local vs centralized state**: local is fast and resilient but multiplies limits by instance count and is imprecise with load-balancer skew; centralized is accurate but adds latency and a dependency.
- **Fail open vs fail closed**: availability vs protection when the limiter store fails.
- **Strict limits vs user experience**: too tight rejects legitimate spikes (a mobile app reconnecting all at once); too loose protects nothing. Start from observed p99 usage plus headroom.
- **IP-based vs identity-based**: IP works pre-auth and is unfair behind NAT; identity-based is precise but requires authentication first.
- **Reject vs queue vs degrade**: `429` is cheap and honest; queueing smooths but adds latency and memory; degraded responses (cached or partial data) keep users served.
- **Where to enforce**: the gateway is centralized and uniform but only knows coarse context; in-service limits know business context but are spread out and can be inconsistent.

## Common pitfalls

1. **Per-instance in-memory counters behind a load balancer.** The advertised 100/min becomes 100 x N.
2. **Check-then-increment races** instead of an atomic `INCR` or script.
3. **No expiry on counter keys**, so Redis fills with dead keys (or an in-memory `Map` grows forever and leaks memory; evict idle entries or use an LRU, see [Eviction Policies](/chapters/eviction-policies)).
4. **Trusting `X-Forwarded-For` blindly**: attackers set it themselves and get a fresh bucket per request. Only trust headers added by your own proxies.
5. **Limiting by IP only**: blocks whole offices, misses botnets.
6. **Fixed-window boundary bursts** surprising you with 2x the limit.
7. **Not sending `Retry-After`**, so clients retry immediately and make it worse.
8. **Clients retrying without jitter**, amplifying outages into thundering herds.
9. **Counting rejected requests forever** (client can never get back under) or never counting them (a client hammering 429s costs you free CPU; also rate limit the limiter's rejections at the edge).
10. **Treating all endpoints the same**: a cheap `GET /health` and an expensive report export need different costs.
11. **Rate limit applied after expensive work** (parsing a big body, authenticating with bcrypt) instead of before it.
12. **Limiter outage takes the API down** because failure mode was never decided or tested.
13. **No observability**: you cannot tune what you do not measure; export allowed/rejected counts per tier ([Logging, Metrics & Tracing](/chapters/logging-metrics-tracing)).

## Interview questions

**1. Explain the token bucket algorithm. How does it differ from the leaky bucket?**
Tokens accumulate at a fixed rate up to a capacity; each request spends tokens, and an empty bucket rejects. It permits bursts up to capacity while holding the long-term average. A leaky bucket drains a queue at a constant rate, so output is smooth regardless of input bursts; overflow is dropped. Token bucket regulates admission and allows bursts; leaky bucket regulates the outflow rate.

**2. What is wrong with a fixed window counter?**
At the window boundary a client can use the full limit at the end of one window and again at the start of the next, doubling the effective rate for a short period. Sliding window counter or log fixes it.

**3. How would you build a distributed rate limiter?**
Shared store (Redis) keyed by client; atomic update via `INCR` or Lua so concurrent instances do not race; expiry on keys; Redis time or tolerate skew; decide fail-open or closed; optionally local token leases to avoid a network hop per request; shard keys across nodes. Full design: [Design a Rate Limiter](/chapters/design-rate-limiter).

**4. Where do you place the rate limiter?**
Layered: CDN/WAF for volumetric abuse, API gateway for per-key plan limits, service middleware for business-specific or per-endpoint rules, and specific limiters around expensive downstream calls. The earlier it is, the cheaper a rejection.

**5. What do you return when a client is limited?**
`429 Too Many Requests` with `Retry-After` and `RateLimit-*` headers, and a problem-details body. `503` is for server-side overload.

**6. How would you rate-limit login attempts?**
Keyed by `(username)` and `(ip)` separately: for example 5 failures per 15 minutes per account and a larger bound per IP, with progressive delay, CAPTCHA, alerting, and fail closed. Do not reveal whether the account exists in the response. Pair with strong hashing ([Password Hashing](/chapters/password-hashing)).

**7. How do you handle a spike from one big tenant without hurting others?**
Per-tenant limits (and weights by plan), concurrency caps and [bulkheads](/chapters/bulkhead-pattern), plus isolation of their traffic to separate pools if needed. Shed low-priority work first.

**8. Redis is down. What does your limiter do?**
Make it a deliberate choice: fall back to a conservative per-instance local limiter (fail open with protection) for general APIs; fail closed for sensitive endpoints. Alert, and use short Redis timeouts so the limiter does not add its own latency outage.

**9. How would you implement a sliding window limiter in Redis?**
Sorted set per key with timestamps as scores: `ZREMRANGEBYSCORE key 0 (now-window)`, `ZCARD key`, if below limit `ZADD key now member`, `PEXPIRE`; all in a Lua script or `MULTI`. Or two fixed counters with weighting for O(1) memory.

**10. How should clients behave when limited?**
Respect `Retry-After`, otherwise exponential backoff with full jitter, cap retries, spread scheduled jobs randomly, and use `RateLimit-Remaining` to pace calls.

**11. How is rate limiting different from load shedding and circuit breaking?**
Rate limiting enforces a per-caller policy regardless of system health. Load shedding rejects work because the system is overloaded. A circuit breaker is a *client-side* protection that stops calling a failing dependency. They compose. See [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).

## Further reading

- Stripe engineering blog: "Scaling your API with rate limiters".
- Cloudflare blog: "How we built rate limiting capable of scaling to millions of domains" (sliding window counter).
- Redis docs / Redis University: rate limiter patterns with `INCR`, Lua and `redis-cell`.
- IETF draft `draft-ietf-httpapi-ratelimit-headers` (RateLimit header fields) and RFC 6585 (defines 429).
- nginx docs: `ngx_http_limit_req_module`.
- Alex Xu, "System Design Interview", chapter "Design a Rate Limiter".

## Hands-on practice

You will implement a token bucket rate limiter as middleware, return proper `429` responses, and verify its behavior under a burst. This exercises the algorithm, per-key limits and what the client sees.

### Setup

```bash
mkdir ratelimit-lab && cd ratelimit-lab && npm init -y
```

Only Node.js 24 built-ins are needed. The limiter takes the clock as a parameter so it can be tested without sleeping.

### Steps

1. Write `createLimiter({ capacity, refillPerSec, now = Date.now })` returning `take(key)` which gives `{ allowed, remaining, retryAfterSec }`. Store `{ tokens, last }` per key in a `Map` and refill lazily from elapsed time.
2. Write `node:test` tests with a fake clock: a burst of `capacity` requests passes, the next fails, and after the right number of seconds exactly one more passes.
3. Wrap it in a `node:http` server keyed by the `X-Api-Key` header (fall back to the remote IP).
4. On rejection respond `429` with `Retry-After` and a JSON problem body; on every response add `RateLimit-Limit` and `RateLimit-Remaining`.
5. Fire 30 requests in a loop with `fetch` against `capacity: 10, refillPerSec: 5` and print the status sequence.
6. Prevent unbounded memory: evict idle keys with a periodic sweep, and test it.

### Done when

- [ ] The first 10 requests return `200` and the following ones `429` with a sensible `Retry-After`.
- [ ] Two different API keys have independent budgets.
- [ ] Unit tests pass without any real sleeping.
- [ ] The key map does not grow forever under many unique keys.

### Stretch

- Move the state to Redis (`docker run -d -p 6379:6379 redis:7`) using a Lua script so check-and-decrement is atomic across two server processes.
- Implement a sliding window counter and compare boundary behavior with a fixed window.
