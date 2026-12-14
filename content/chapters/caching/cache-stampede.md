---
title: Cache Stampede
slug: cache-stampede
category: caching
order: 8
must: false
xp: 10
summary: When a hot cache entry expires, thousands of requests miss at once and hammer the database; coalescing, locking and jittered TTLs prevent it.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **cache stampede** (a.k.a. thundering herd, dogpile) happens when a popular key expires or is evicted and many concurrent requests all miss, all recompute the value, and all hit the database together.
- The database is usually sized for the **miss rate under normal cache hit ratios**, not for the full request rate. A stampede can take it down, and then nothing can refill the cache: a feedback loop.
- Three families of fixes: **coalesce** (only one caller recomputes, the others wait), **refresh early** (recompute before expiry, or serve stale while refreshing), and **spread out expiry** (TTL jitter so keys do not expire together).
- The mass-expiry variant, where many keys share one TTL (for example after a cache restart or a batch load), is called a **cache avalanche**.
- Related but distinct: **cache penetration** (requests for keys that do not exist miss every time) is solved with negative caching or Bloom filters.

## Anatomy of a stampede

Cache-aside code ([Caching Strategies](/chapters/caching-strategies)) looks harmless:

```js
async function getProduct(id) {
  const cached = await redis.get(`product:${id}`);
  if (cached) return JSON.parse(cached);
  const row = await db.query('SELECT * FROM products WHERE id = $1', [id]); // 200 ms
  await redis.set(`product:${id}`, JSON.stringify(row), 'EX', 60);
  return row;
}
```

Nothing coordinates concurrent callers. If the key serves 5,000 requests per second and recomputation takes 200 ms, then during that window about 1,000 requests all find the key missing and all run the expensive query.

```mermaid
sequenceDiagram
    autonumber
    participant R1 as Request 1
    participant R2 as Request 2
    participant RN as Requests 3..N
    participant C as Cache
    participant D as Database
    Note over C: key product:7 expires
    R1->>C: GET product:7
    C-->>R1: miss
    R2->>C: GET product:7
    C-->>R2: miss
    RN->>C: GET product:7
    C-->>RN: miss
    R1->>D: expensive query
    R2->>D: expensive query
    RN->>D: expensive query x N
    Note over D: load spike, latency rises, queries time out
    D-->>R1: slow response
    R1->>C: SET product:7
```
*Figure: every request that arrives between expiry and the first refill goes to the database.*

The danger is the loop: a slow database makes recomputation take longer, so the miss window widens, so more requests pile in. Latency climbs, connection pools exhaust ([Connection Pooling](/chapters/connection-pooling)), timeouts trigger retries, and the origin never recovers on its own.

## Fix 1: request coalescing (single flight)

Within one process, keep a map of in-flight computations. A second caller for the same key awaits the first caller's promise.

```js
const inflight = new Map();

function singleFlight(key, compute) {
  if (inflight.has(key)) return inflight.get(key);
  const p = compute().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function getProduct(id) {
  const key = `product:${id}`;
  const cached = await redis.get(key);
  if (cached) return JSON.parse(cached);
  return singleFlight(key, async () => {
    const row = await db.query('SELECT * FROM products WHERE id = $1', [id]);
    await redis.set(key, JSON.stringify(row), 'EX', 60);
    return row;
  });
}
```

This collapses N requests per process into 1. With 50 app servers you still get up to 50 queries, which is typically fine. Go's `singleflight` package is the same idea.

## Fix 2: distributed lock (mutex) on recompute

To get one recompute across the whole fleet, take a short lock in the cache itself. `SET key value NX PX ttl` is atomic: it only succeeds if the key does not exist.

```js
async function getWithLock(key, compute, ttlSec = 60) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cached = await redis.get(key);
    if (cached) return JSON.parse(cached);

    const token = crypto.randomUUID();
    const got = await redis.set(`lock:${key}`, token, 'PX', 5000, 'NX');
    if (got === 'OK') {
      try {
        const value = await compute();
        await redis.set(key, JSON.stringify(value), 'EX', ttlSec);
        return value;
      } finally {
        // release only if we still own it (compare-and-delete must be atomic)
        await redis.eval(
          `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end`,
          1, `lock:${key}`, token);
      }
    }
    await sleep(50 + Math.random() * 50); // losers back off, then re-check the cache
  }
  return compute(); // fallback: do not fail the request because of lock trouble
}
```

Points that matter in interviews:

- The lock needs its **own TTL**, or a crashed holder blocks everyone forever.
- Release with a **compare-and-delete** so you never delete someone else's lock after yours expired. See [Distributed Locking](/chapters/distributed-locking).
- Waiters should **poll the cache**, not spin on the lock, and cap their wait, then fall back.
- It is a performance lock, not a correctness lock, so a rare double recompute is acceptable.

## Fix 3: refresh before expiry (stale-while-revalidate)

Make expiry non-blocking. Store the value with a **soft TTL** inside the payload and a longer **hard TTL** on the key. After the soft TTL, the first caller kicks off a background refresh while everyone, including that caller, is served the stale value.

```js
async function getSWR(key, compute, softSec = 60, hardSec = 600) {
  const raw = await redis.get(key);
  if (raw) {
    const { value, expiresAt } = JSON.parse(raw);
    if (Date.now() > expiresAt) {
      // refresh in the background, guarded by a lock so only one does it
      refreshOnce(key, compute, softSec, hardSec).catch(console.error);
    }
    return value; // possibly stale, never blocks
  }
  return refreshOnce(key, compute, softSec, hardSec); // cold miss
}
```

Users trade a little staleness for stable latency and a flat database load. This pattern mirrors HTTP's `stale-while-revalidate` ([Client-Side / HTTP Caching](/chapters/http-caching)).

### Probabilistic early expiration

A lock-free variant ("XFetch"): each reader, as the entry nears expiry, recomputes early with a probability that rises as the expiry approaches, weighted by how long recomputation takes. Different readers decide independently, so typically one recomputes before the TTL hits and the herd never forms.

```js
// recompute if: now - delta * beta * ln(rand) >= expiry   (ln(rand) is negative)
function shouldRefreshEarly(expiryMs, deltaMs, beta = 1) {
  return Date.now() - deltaMs * beta * Math.log(Math.random()) >= expiryMs;
}
```

`delta` is the measured recompute time. It needs no lock and no coordination, at the cost of slightly wasted work.

## Fix 4: spread out expiry (avalanche)

If you warm 100,000 keys at startup with `EX 3600`, they all expire in the same second one hour later. Add **jitter**:

```js
const ttl = 3600 + Math.floor(Math.random() * 600); // 3600..4199 s
```

Also stagger cache warmups, and prefer a rolling restart of cache nodes over a flush of everything. If the whole cache tier fails, you want the database protected by [load shedding](/chapters/load-shedding) and rate limits rather than by hope.

```mermaid
flowchart TD
    A["Request: key missing or soft-expired"] --> B{"Stale copy available?"}
    B -- "yes" --> C["Return stale immediately"]
    C --> D{"Refresh lock acquired?"}
    D -- "yes" --> E["Background refresh, write new value"]
    D -- "no" --> F["Skip, someone else is refreshing"]
    B -- "no" --> G{"Lock acquired?"}
    G -- "yes" --> H["Compute, write cache, release lock"]
    G -- "no" --> I["Wait briefly, re-check cache, then fall back"]
```
*Figure: a combined defence: serve stale when possible, otherwise let exactly one caller recompute.*

## Related problems

| Problem | Cause | Fix |
|---------|-------|-----|
| Stampede / dogpile | One hot key expires | Single flight, lock, SWR, early refresh |
| Avalanche | Many keys expire together, or the cache tier dies | TTL jitter, staggered warmup, replicas, shed load |
| Penetration | Queries for keys that never exist | Cache the "not found" briefly, Bloom filter, input validation |
| Hot key overload | One key exceeds a node's capacity even when cached | See [Hot Keys](/chapters/hot-keys) |

## Real-world examples

- **Facebook** described leases in its Memcached deployment: a miss hands one client a lease token to repopulate the key, and others are told to retry shortly, which prevents herds and also stale sets (NSDI 2013, "Scaling Memcache at Facebook").
- **Go's `singleflight`** (`golang.org/x/sync`) is used inside many caches and DNS clients for exactly this.
- **CDNs** offer "request collapsing": N simultaneous misses for one URL become one origin fetch.
- **Cold deploys**: a new region or restarted Redis starts empty, so everything misses; teams pre-warm hot keys or ramp traffic gradually.

## Trade-offs

| Approach | Gain | Cost |
|----------|------|------|
| In-process single flight | Trivial, no network | One query per process, not per fleet |
| Distributed lock | One recompute fleet-wide | Extra round trips, lock TTL and failure handling, waiters add latency |
| Stale-while-revalidate | Flat latency and load | Serves stale data; needs a soft/hard TTL design |
| Probabilistic early refresh | No coordination | Some duplicate work, needs recompute-time measurement |
| TTL jitter | One line of code | Does not help a single hot key |

## Common pitfalls

- Lock without TTL, so a crashed process blocks the key forever.
- Deleting a lock by key without checking the token, releasing another holder's lock.
- Waiters that spin on the lock at full speed, turning the herd against the cache instead.
- Failing requests when the lock cannot be obtained instead of falling back to computing.
- Using the same fixed TTL for a bulk-loaded keyspace.
- Not caching errors or empty results at all, so a failing dependency is hit by every request. A short negative TTL (a few seconds) protects it.
- Testing with low concurrency: stampedes only show up under load ([Load Testing](/chapters/load-testing)).

## Interview questions

### Q: What is a cache stampede and why is it dangerous?
When a hot key expires, all concurrent requests miss and recompute the value together, sending a burst of identical expensive queries to the database. The database slows, recomputation takes longer, the miss window grows, and the system can enter a failure loop where the cache never gets refilled.

### Q: How would you prevent it for a single very hot key?
Coalesce recomputation. In-process single flight collapses per-process duplicates; a Redis `SET NX PX` lock with a TTL lets one fleet-wide caller recompute while others briefly wait or serve stale. Better still, avoid the miss with soft TTL plus background refresh so readers always get an answer from cache.

### Q: What is the difference between stampede and avalanche?
A stampede is many requests for one key. An avalanche is many keys expiring at the same moment (identical TTLs, or the cache layer being lost), so the overall miss rate spikes. Jittered TTLs and staggered warmup address avalanche; coalescing addresses stampede.

### Q: What can go wrong with a Redis-based mutex here?
No lock TTL leaves a permanent lock after a crash; releasing without verifying ownership can delete another holder's lock; waiters can spin; and if the computation outlasts the lock TTL, two processes recompute. Since this is an optimisation lock, tolerating a rare duplicate is fine; just avoid failures and deadlocks.

### Q: What is cache penetration and how is it different?
Requests for keys that do not exist in the database either, so the cache never holds anything and every request reaches the database; often an attack or a bug. Fix with negative caching of "not found" for a short TTL, a Bloom filter of valid IDs in front of the cache, and validating input.

### Q: Why add jitter to TTLs?
So keys written at the same time do not all expire at the same time. A random spread (for example plus or minus 10%) turns a synchronised wave of misses into a smooth trickle.

## Further reading

- Vattani, Chierichetti, Lowenstein, "Optimal Probabilistic Cache Stampede Prevention" (VLDB 2015), the XFetch paper.
- Nishtala et al., "Scaling Memcache at Facebook" (NSDI 2013), the lease mechanism.
- Redis docs: `SET` with `NX`/`PX`, and the distributed locks pattern.
- Related chapters: [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl), [Hot Keys](/chapters/hot-keys), [Distributed Caching](/chapters/distributed-caching), [Redis Basics & Data Structures](/chapters/redis-basics).

## Hands-on practice

Trigger a cache stampede on an expiring hot key and fix it with request coalescing. This exercises the chapter's core idea: when a hot key expires, many concurrent misses must not all hit the database.

### Setup

Node.js 24 only. Simulate the database with an async function that takes 200 ms and increments a counter.

### Steps

1. Write `slowQuery()` that sleeps 200 ms and increments `dbCalls`.
2. Write a `Map`-based cache-aside `get(key)` with a 1 s TTL.
3. Fire 200 concurrent `get('hot')` calls with `Promise.all` on a cold cache and print `dbCalls` (expect close to 200).
4. Add single-flight: keep a `Map<string, Promise>` of in-flight loads so concurrent misses share one promise, and delete the entry in `finally`.
5. Repeat step 3 and confirm `dbCalls` is 1.
6. Add stale-while-revalidate: serve the expired value immediately and refresh in the background; measure p99 latency across the expiry boundary.

### Done when

- [ ] The naive version makes roughly as many DB calls as requests.
- [ ] The single-flight version makes exactly one call for 200 concurrent requests.
- [ ] A failed load is not cached forever (the in-flight entry is removed on rejection).
- [ ] You can explain why in-process coalescing doesn't solve it across multiple servers.

### Stretch

- Replace coalescing with a Redis lock (`SET lock:hot 1 NX PX 5000`) and test with two Node processes.
- Add TTL jitter and show spread expiries for 1000 keys.
