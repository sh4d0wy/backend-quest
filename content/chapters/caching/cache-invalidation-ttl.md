---
title: Cache Invalidation & TTL
slug: cache-invalidation-ttl
category: caching
order: 2
must: true
xp: 20
summary: "How cached data is kept correct enough: expiry with TTLs, explicit deletes, event-driven and versioned invalidation, and the races that make each of them leak stale data."
readingMinutes: 20
exercises: []
---

## TL;DR

- A cache holds a **copy**. The moment the source changes, the copy is wrong. **Invalidation** is the set of techniques that decide when and how a stale copy is removed or refreshed.
- The four building blocks: **TTL** (time-based expiry), **explicit invalidation** (delete or update on write), **event-driven invalidation** (change events trigger deletes), and **versioned keys** (never invalidate, just stop referencing the old key).
- **TTL is the safety net**, not the plan. It bounds staleness even when an invalidation is missed. Pick it from how stale the business can tolerate, and add **jitter** so keys do not all expire together.
- Invalidation is hard because it is a **distributed-systems problem**: the database write and the cache delete are two operations on two systems that can fail or interleave. Classic races leave a stale value in the cache for a full TTL.
- Rule of thumb: **delete on write, fill on read, always set a TTL**, make deletes retryable (queue or CDC), and design the data so a little staleness is acceptable.

## Why invalidation is hard

Reading a cache is easy. The difficulty is knowing **when a cached value stops being true**:

- One database row may feed dozens of cached values (the user's profile, the user's name inside 500 comment lists, a search index, a rendered page). Which keys depend on which rows is rarely written down.
- The writer and the cache are separate systems with no shared transaction. Any sequence "commit DB, then delete key" can crash between the two steps.
- Multiple cache layers (browser, CDN, Redis, in-process) each hold their own copy.
- Concurrency: reads and writes interleave in orders you did not test.

You cannot make a cache perfectly consistent with a database cheaply. You choose a **staleness budget** (how wrong, for how long, for which data) and build the cheapest mechanism that stays inside it. See [Cache Consistency](/chapters/cache-consistency) for the deeper treatment.

## Technique 1: TTL (time to live)

Every entry expires a fixed time after it was written. In Redis: `SET key value EX 300`.

```js
await redis.set('product:7', JSON.stringify(product), { EX: 300 }); // 5 minutes
```

TTL gives a hard **upper bound on staleness**: whatever else goes wrong, the entry is gone within 300 seconds. It requires no coordination between writer and cache, which is why it is the universal baseline.

How to choose a TTL:

| Data | Tolerable staleness | Typical TTL |
|------|---------------------|-------------|
| Feature flags, config | seconds to minutes | 30 s - 5 min (plus push invalidation) |
| Product catalogue, article body | minutes | 5 - 60 min |
| User profile | minutes | 5 - 15 min + delete on update |
| Trending/leaderboard | tens of seconds | 10 - 60 s |
| Static versioned assets (`app.3f9a.js`) | never changes | 1 year, immutable |
| Prices, stock, balances used for decisions | none | do not cache, or cache only with strict invalidation |
| "Not found" (negative cache) | seconds | 15 - 60 s |

Trade-off: a **short TTL** means fresher data but more misses and more database load; a **long TTL** means higher hit ratio but older data. There is no universally right value, only a business answer to "how stale is acceptable?".

### Expiry variants

- **Absolute TTL**: expires N seconds after being written (`EX`, `PX`). Default.
- **Sliding (idle) TTL**: the clock restarts on each access; good for sessions, bad for data correctness because a hot key might never expire and may stay stale forever.
- **Absolute deadline**: `EXAT`/`PXAT` expire at a specific Unix timestamp, e.g. "end of the day" or "when the sale ends".
- **Soft vs hard TTL**: store the value with a **soft expiry** inside the payload. After the soft expiry, one caller refreshes in the background while others keep getting the old value until the hard expiry. This is "stale-while-revalidate", the same idea HTTP uses ([Client-Side / HTTP Caching](/chapters/http-caching)).

### TTL jitter

If a million keys are all written at startup with `EX 3600`, they all expire in the same second and the database takes the entire load at once (see [Cache Stampede](/chapters/cache-stampede)). Add random jitter:

```js
function ttlWithJitter(baseSeconds, spread = 0.1) {
  const delta = baseSeconds * spread;
  return Math.round(baseSeconds + (Math.random() * 2 - 1) * delta); // +/- 10%
}
await redis.set(key, value, { EX: ttlWithJitter(3600) });
```

### How Redis actually expires keys

Redis does not run a timer per key. It combines **lazy expiration** (a key is checked and removed when accessed) with an **active cycle** that samples keys with TTLs a few times a second and deletes the expired ones, repeating if more than ~25% of the sample was expired. So an expired key is never returned, but it may occupy memory for a short while. Details in [Redis Basics & Data Structures](/chapters/redis-basics).

## Technique 2: explicit invalidation on write

When the application changes data, it removes (or refreshes) the cached copy.

```js
async function updateProduct(id, fields) {
  await db.query('UPDATE products SET name = $2, price = $3 WHERE id = $1', [id, fields.name, fields.price]);
  await redis.del(`product:${id}`);
}
```

Choices:

- **Delete (invalidate)**: next read refills. Safe and simple. Preferred.
- **Update in place (write-through style)**: avoids the next miss but is prone to ordering races and to caching a value the DB later rejected.
- **Invalidate related keys**: updating a product must also clear `category:5:products`, `search:...`, `homepage`. Track dependencies explicitly (a **tag** or **set** per group), otherwise those go stale. A pattern: store keys of a group in a Redis set `tag:category:5` and `DEL` them all on change.

Pitfall: `KEYS product:*` to find keys to delete **blocks Redis** on large keyspaces. Use `SCAN`, or better, tags or versioned keys.

## The races that break "delete on write"

### Race 1: crash between commit and delete

```mermaid
sequenceDiagram
    autonumber
    participant W as Writer
    participant DB as Database
    participant C as Cache
    W->>DB: UPDATE product 7 (price 10 -> 12)
    DB-->>W: committed
    W--xC: process crashes before DEL product:7
    Note over C: Cache still serves price 10 until TTL expires
```
*Figure: the update and the invalidation are two separate operations. Without a TTL, the stale value could live forever.*

Fixes: always keep a TTL; make the delete **reliable** by writing an outbox event in the same database transaction and having a worker perform (and retry) the delete (see [Transactional Outbox](/chapters/transactional-outbox)), or by deriving invalidations from the database log with [CDC](/chapters/change-data-capture) (below).

### Race 2: the stale refill (read-write interleaving)

```mermaid
sequenceDiagram
    autonumber
    participant R as Reader
    participant W as Writer
    participant DB as Database
    participant C as Cache
    R->>C: GET product:7
    C-->>R: miss
    R->>DB: SELECT product 7 (price 10)
    W->>DB: UPDATE price = 12
    W->>C: DEL product:7
    R->>C: SET product:7 = price 10
    Note over C: Stale value written AFTER the delete. Lives until TTL.
```
*Figure: a slow reader writes an old value into the cache after the writer's invalidation. The classic cache-aside race.*

This needs a reader that is slow enough to straddle a whole write, which is rare but certain at scale. Mitigations:

- **Short TTL** so the damage is bounded (the main defence).
- **Delayed double delete**: delete, wait a short time (longer than a typical read), delete again. Cheap and widely used, not airtight.
- **Versioned writes**: store a version (row `updated_at` or an incrementing counter) with the value and use a compare-and-set (`SET` only if the version is newer, via a Lua script) so an older read cannot overwrite a newer value.
- **Leases** (Facebook memcache): on a miss the cache returns a token; the later `set` only succeeds if the token is still valid, and a delete invalidates outstanding tokens.
- **Read from the primary** for the refill when correctness matters (a replica lagging behind can itself cause a stale refill: the reader fills the cache from a replica that has not applied the write yet).

### Race 3: replica lag

Invalidate, then a reader refills from a **read replica** that is 200 ms behind. The cache now holds pre-write data despite a correct delete. Options: refill from the primary for recently written keys, delay the invalidation until the replica is caught up, or accept the TTL bound.

## Technique 3: event-driven invalidation

Instead of every code path remembering to delete, publish **change events** and let a consumer invalidate.

```mermaid
flowchart LR
    A[Service writes row] --> DB[(Primary database)]
    DB -->|WAL / binlog| CDC[CDC connector, e.g. Debezium]
    CDC --> K[[Event stream, e.g. Kafka]]
    K --> I[Invalidation consumer]
    I -->|DEL / UNLINK keys| R[(Redis)]
    I -->|purge URLs| CDN[CDN]
```
*Figure: change data capture turns every committed database change into an invalidation, so no write path can forget.*

Benefits: writes that bypass your application (a DBA script, a batch job, another service) still invalidate; retries are built into the stream; the consumer can fan out to many caches (Redis, CDN, search index). Costs: more moving parts, and invalidation arrives **after** commit with some lag (typically milliseconds to seconds). Pair with a TTL as a backstop.

For in-process caches across many app instances, broadcast invalidations with **Redis Pub/Sub** (fire-and-forget, may miss while disconnected) or a stream/queue (durable). On reconnect, a subscriber should assume it missed messages and flush its local cache.

```js
// Each instance keeps a tiny L1 cache and drops entries on broadcast
import { LRUCache } from 'lru-cache';
const l1 = new LRUCache({ max: 1000, ttl: 5_000 });
const sub = redis.duplicate(); await sub.connect();
await sub.subscribe('invalidate', (key) => l1.delete(key));
async function invalidate(key) {
  await redis.del(key);
  await redis.publish('invalidate', key);
}
```

## Technique 4: versioned keys (invalidate by never reusing keys)

Embed a version in the key. To invalidate, bump the version; old keys become unreachable and fall out through TTL or eviction.

```js
// Per-entity version
const v = await redis.incr(`ver:product:${id}`);          // on every write
const key = `product:${id}:v${v}`;                         // read: GET ver, then GET key

// Content hash / build hash for static assets
// /static/app.3f9a1c.js can be cached for a year because a change creates a new URL
```

- No race with stale refills, since a refill under an old version key is simply never read again.
- It costs one extra lookup for the version (or you keep the version in the entity row you already load).
- **Namespace versioning** gives O(1) bulk invalidation: `ns:catalog:v12:...`; increment `ns:catalog` to drop everything in the namespace without scanning.
- It is the standard solution for **CDN and browser caches**, which you cannot reach to delete: fingerprinted filenames, with HTML (the entry point) kept short-lived. See [CDN & Object Storage](/chapters/cdn-object-storage).

## Choosing a strategy

| Approach | Staleness bound | Complexity | Good for |
|----------|-----------------|------------|----------|
| TTL only | up to TTL | trivial | Tolerant data, first version of anything |
| TTL + delete on write | short in practice, TTL worst-case | low | Most entity caches (users, products) |
| TTL + outbox/CDC invalidation | seconds | medium | Multi-service systems, writes from many sources |
| Versioned keys | none (new key is used immediately) | medium | Static assets, whole-namespace changes, config |
| Write-through | none for that path | medium | Read-after-write sensitive data ([Caching Strategies](/chapters/caching-strategies)) |

## Invalidating other layers

- **CDN**: purge by URL, by tag/surrogate key (Fastly `Surrogate-Key`, Cloudflare Cache-Tags), or by prefix; purges propagate in seconds but are rate-limited and cost money. Prefer fingerprinted URLs; use `Cache-Control: s-maxage` plus `stale-while-revalidate` for HTML/API.
- **Browser**: cannot be purged. Control with `Cache-Control`, `ETag` and versioned URLs ([Client-Side / HTTP Caching](/chapters/http-caching)).
- **Query/result caches in the database or ORM**: invalidated by the database on table change, which is why coarse query caches (old MySQL query cache) hurt write-heavy workloads and were removed in MySQL 8.

## Real-world examples

- **Facebook** deletes (does not update) memcache keys on write, uses leases to stop stale sets and a daemon (mcsqueal) that tails the MySQL commit log to broadcast invalidations, an early production CDC invalidator.
- **Static assets everywhere**: bundlers emit content-hashed filenames and servers send `Cache-Control: public, max-age=31536000, immutable`; deploys never need purging.
- **Stripe/GitHub style APIs** commonly use short TTL (seconds) for hot read endpoints plus `ETag` revalidation, accepting bounded staleness over complex invalidation.
- **Shopify** uses generational cache keys derived from a record's `updated_at`/version (the "cache key includes the version" approach popularised by Rails' key-based cache expiration), so a changed record simply produces a new key.
- **DNS** is the oldest TTL cache: records are cached by resolvers for the TTL you set, which is why DNS changes "take time to propagate" and why you lower the TTL before a migration.

## Trade-offs

- **Freshness vs hit ratio vs load**: shorter TTL = fresher and costlier. Event-driven invalidation lets you use long TTLs without paying in staleness, at the price of infrastructure.
- **Delete vs update**: delete is safe but causes a miss (and a possible stampede on hot keys); update avoids the miss but can write stale or rejected data.
- **Precision vs simplicity**: precise dependency tracking (tags) clears exactly what changed but must be maintained; namespace versions are coarse and wasteful but cannot be wrong.
- **Reliability of invalidation vs latency of writes**: doing the delete inline is fast but can be lost; routing it through an outbox/CDC is reliable but delayed.
- **Staleness tolerance is a product decision**, so ask what the business tolerates before engineering anything.

## Common pitfalls

- **No TTL** on entries that rely on explicit invalidation: one missed delete and the value is wrong forever.
- **Identical TTLs** that expire simultaneously and cause a stampede; add jitter.
- **Updating the cache instead of deleting it** and losing to a concurrent writer.
- **Forgetting derived keys**: lists, counts, search results and aggregates that embed the changed entity.
- **Invalidating before the commit**: deleting the key inside the transaction means a reader can refill the old value before the commit lands. Delete **after** the commit.
- **Using `KEYS` or `FLUSHALL`** in production to invalidate; both can stall the server. Use `SCAN`, tags, versions, and `UNLINK` (non-blocking delete) for big values.
- **Sliding TTLs on correctness-sensitive data**, where a hot key never expires.
- **Caching errors** for a full TTL (a transient 500 stored as the "value").
- **Assuming a CDN purge is instant or global**; plan for propagation delay and use versioned URLs instead.
- **Ignoring replica lag** when refilling after an invalidation.

## Interview questions

### Q: "There are only two hard things in computer science: cache invalidation and naming things." Why is invalidation hard?

Because the cache and the source of truth are separate systems without a shared transaction. Updating the database and deleting the cached copy are two operations that can fail between each other or interleave with concurrent readers, and one write can affect many derived cached values (lists, aggregates, pages) whose dependencies are not tracked. So you cannot make it perfectly consistent cheaply; you bound staleness with TTLs and make invalidation reliable where it matters.

### Q: Walk through the stale-refill race in cache-aside and how you would defend against it.

A reader misses, reads the old row from the database, and before it writes to the cache a writer updates the row and deletes the key. The reader then sets the old value, which stays until the TTL expires. Defences: a short TTL; delayed double delete; versioned values with compare-and-set; leases/tokens that a delete invalidates; for strict needs, versioned keys or reading the refill from the primary. No option removes it entirely without coordination, which is why the TTL is the backstop.

### Q: How do you choose a TTL?

Start from the business staleness budget per data type, not from the infrastructure. Long TTLs for data that rarely changes or can be invalidated explicitly, short TTLs for fast-changing data, and none for data that must be exact. Add jitter. Revisit it with metrics: hit ratio, database load and complaints about stale data. If a long TTL is wanted, pair it with event-driven invalidation.

### Q: Why delete the key after the database commit, not before?

If you delete before committing, a concurrent reader can miss, read the still-old row (the commit is not visible yet) and refill the cache with the old value after your delete. The new data then commits and the cache is stale. Deleting after the commit shrinks that window to the narrow race described above. The same logic applies to doing it inside the transaction.

### Q: How would you invalidate caches reliably across services?

Publish change events instead of relying on each writer: the transactional outbox pattern or CDC from the database log into a stream, with consumers that delete the keys (idempotent, retryable) and purge CDN entries. Keep a TTL as a backstop, version the keys where possible and broadcast for in-process L1 caches, with a flush-on-reconnect rule for subscribers.

### Q: How do you invalidate a CDN or browser cache you cannot reach?

Do not rely on purging. Use content-hashed (fingerprinted) URLs with a long immutable `max-age` for assets so a new deploy produces new URLs, and keep the HTML or API responses short-lived or revalidated with `ETag`. Use CDN purge by tag or URL only for urgent corrections.

### Q: What is the difference between `DEL` and `UNLINK` in Redis?

`DEL` frees the value synchronously on the main thread, which can block for a long time on a huge hash or list. `UNLINK` removes the key from the keyspace immediately and frees the memory in a background thread. Use `UNLINK` (or lazy-free settings) for big keys.

## Further reading

- Rajesh Nishtala et al., "Scaling Memcache at Facebook" (leases, mcsqueal invalidation daemon).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (derived data, change data capture).
- Redis documentation, "EXPIRE" (how expiry works) and "Keyspace notifications".
- Debezium documentation, "Change data capture for cache invalidation".
- DHH, "How key-based cache expiration works" (37signals).
- RFC 9111, *HTTP Caching*, and RFC 5861 (`stale-while-revalidate`).

## Hands-on practice

Reproduce a stale read caused by TTL-only caching, then fix it with explicit invalidation and versioned keys. This exercises the chapter's core idea: TTL bounds staleness, but only invalidation (or never-reused keys) removes it.

### Setup

Node.js 24 only. Use a `Map` with expiry timestamps as the cache and an in-memory object as the "database".

### Steps

1. Write `cacheGet(key)` and `cacheSet(key, value, ttlMs)` backed by a Map storing `expiresAt`.
2. Write `getProduct(id)` (cache-aside, TTL 5 s) and `updateProduct(id, patch)` that only writes the DB.
3. Update a product and read it immediately; print the stale value and measure how long staleness lasted.
4. Add `cache.delete('product:' + id)` to `updateProduct` and show the stale read is gone.
5. Reproduce the race: a slow reader fetches the old row, an update deletes the key, then the reader sets the old value. Simulate it with `await sleep()` calls in a script.
6. Switch to versioned keys (`product:{id}:v{version}` with the version stored in a separate key) and show the race no longer leaves stale data readable.

### Done when

- [ ] You saw a stale read last up to the TTL with TTL-only caching.
- [ ] Delete-on-write removes the stale read in the sequential case.
- [ ] Your script reproduces the delete-then-set race and prints the stale value.
- [ ] The versioned-key variant never serves the old value after the version bump.

### Stretch

- Add a short TTL as a safety net to the versioned variant and explain why it is still useful.
- Add jitter to the TTLs and chart expiry times for 100 keys.
