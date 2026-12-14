---
title: Cache Consistency
slug: cache-consistency
category: caching
order: 10
must: false
xp: 10
summary: How a cache and its source of truth drift apart, which races cause it, and the patterns (delete-on-write, TTLs, CDC, versioning) that keep staleness bounded.
readingMinutes: 13
exercises: []
---

## TL;DR

- A cache is a **second copy of the truth**. Two copies updated by two separate operations cannot be made perfectly consistent without distributed transactions, so practical systems aim for **bounded staleness**, not zero.
- The standard pattern is cache-aside with **delete-on-write** (update the database, then delete the cache key), plus a **TTL** as a safety net for anything that goes wrong.
- **Delete, don't update** the cache on writes: updating is vulnerable to out-of-order writes that leave a permanently wrong value; deleting is vulnerable to a narrower race.
- The remaining races (a reader populating the cache with an old value after the writer's delete; a failed delete after a successful commit) are fixed with **short TTLs, delayed double delete, versioned values, or change data capture** driving invalidation.
- Know what your product needs: read-your-writes for the user who wrote, eventual for everyone else, is often enough.

## Why caches go stale

The database and the cache are separate systems. A write touches both, but not atomically.

```mermaid
flowchart LR
    W["Writer"] -->|"1. UPDATE"| DB[("Database")]
    W -->|"2. invalidate or update"| C[("Cache")]
    R["Reader"] -->|"read"| C
    C -->|"on miss"| DB
    R2["Another reader"] -->|"populate on miss"| C
```
*Figure: two writers to the cache (the writing path and the read-populate path) race, and neither is atomic with the database.*

Each arrow is a network call that can fail, be delayed or be reordered. Consistency bugs come from interleavings of those calls, which is why they appear only in production under load and are painful to reproduce.

## Strategy 1: update the cache on write (and why it breaks)

Write DB, then `SET` the new value into the cache. Two concurrent writers A and B:

```mermaid
sequenceDiagram
    autonumber
    participant A as Writer A
    participant B as Writer B
    participant DB as Database
    participant C as Cache
    A->>DB: UPDATE x = 1
    B->>DB: UPDATE x = 2
    B->>C: SET x = 2
    A->>C: SET x = 1
    Note over DB,C: DB holds 2, cache holds 1 until TTL (or forever)
```
*Figure: out-of-order cache sets leave a stale value that nothing corrects.*

The database serialises A and B, but the cache sets arrive in the opposite order. Without versioning, the stale value stays until the TTL expires. This is why most systems **invalidate by deleting** on write.

## Strategy 2: delete on write (the standard)

```js
async function updateProduct(id, patch) {
  await db.query('UPDATE products SET name = $2 WHERE id = $1', [id, patch.name]);
  await redis.del(`product:${id}`); // after commit, never before
}
```

The next read misses and refills from the database. Order matters: delete **after** the database commit. If you delete first, a concurrent reader can refill the cache with the old row before your update commits, and the stale value then lives until TTL.

### The remaining race

Even delete-after-commit has a window:

```mermaid
sequenceDiagram
    autonumber
    participant R as Reader
    participant W as Writer
    participant DB as Database
    participant C as Cache
    R->>C: GET x
    C-->>R: miss
    R->>DB: SELECT x (old value v1)
    W->>DB: UPDATE x = v2 (commit)
    W->>C: DEL x
    R->>C: SET x = v1
    Note over C: stale v1 cached until TTL
```
*Figure: a slow reader that read before the commit writes its old value after the writer's delete.*

It needs the reader's database read to be slower than the writer's entire commit plus delete, so it is rare but real, especially with replica lag (the reader reads from a lagging replica). Mitigations:

- **TTL** bounds the damage (the universal fallback).
- **Delayed double delete**: delete again after a short delay (for example 500 ms to a few seconds, longer than typical read latency or replica lag). Cheap and effective, but a heuristic.
- **Versioned values**: store `{version, data}` and only write if the version is newer (a Lua script or compare-and-set). Rows already have a `version` or `updated_at`.
- **Leases** (Facebook's Memcache): a miss returns a token; a delete invalidates outstanding tokens, so the stale `SET` is rejected.

### The failed delete

If the process crashes after the database commit but before `DEL`, the cache is stale until TTL. In-process retry does not survive a crash. Options:

- Rely on a **TTL** (accept bounded staleness).
- Write an **invalidation event** in the same database transaction ([Transactional Outbox](/chapters/transactional-outbox)) and have a worker perform the delete with retries.
- Drive invalidation from the database log with [Change Data Capture](/chapters/change-data-capture). The writer no longer touches the cache at all; a CDC consumer (Debezium reading the Postgres WAL or MySQL binlog) deletes or updates keys. This captures **every** change, including ad hoc SQL and other services, and it applies changes in commit order.

```js
// CDC-driven invalidation worker (sketch)
for await (const change of changeStream('public.products')) {
  await redis.del(`product:${change.after?.id ?? change.before.id}`);
}
```

## Consistency levels you can offer

| Level | Meaning | Typical mechanism |
|-------|---------|-------------------|
| Bounded staleness | Data at most T seconds old | TTL only |
| Eventual | Converges after writes stop | Delete-on-write plus retries / CDC |
| Read-your-writes | A user sees their own update immediately | Bypass or update the cache for that user's session; read from primary for a while after write; sticky routing |
| Monotonic reads | A user never sees time go backwards | Sticky routing to the same cache/replica |
| Strong | Reads always see the latest write | Do not cache, or use write-through with a lock, or a cache that participates in the transaction |

Most product features are fine with eventual consistency plus read-your-writes. See [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency) and [CAP Theorem](/chapters/cap-theorem). Data where staleness is a **correctness** problem (account balances, inventory at checkout, permissions revocation) should be read from the source of truth for the decisive check, even if a cached copy feeds the display.

## Multiple caches and layers

Real systems have several copies: browser, CDN, application L1, Redis, database buffer pool, read replicas. Invalidating one layer leaves the others stale. Each layer should have its own TTL, and the staleness you can promise is the **sum** of layer delays. Replica lag (read-after-write returning old data from a lagging replica, see [Replication](/chapters/replication)) causes cache inconsistency indirectly: the cache refills from a replica that is behind.

## Write-through, write-behind and consistency

- **Write-through** (write cache and DB together) keeps the cache warm but the two writes are still not atomic, and it has the same out-of-order issue under concurrency unless writes to a key are serialised or versioned.
- **Write-behind** (write cache, flush to DB later) makes the cache the temporary truth: reads are fresh, but a cache crash before flush **loses data**. Only suitable when loss is tolerable or the cache is durable and replicated. Details in [Caching Strategies](/chapters/caching-strategies).

## Practical recipe

1. Cache-aside; **delete after commit** on every write path.
2. **Always set a TTL**, sized by how stale the data may be, with jitter ([Cache Stampede](/chapters/cache-stampede)).
3. For critical keys, add versioning or leases; for fleet-wide reliability, invalidate via outbox or CDC.
4. Give the writing user read-your-writes by reading from the primary or skipping the cache briefly.
5. Monitor: sample cache vs database and alert on mismatch rate; measure invalidation lag.

## Real-world examples

- **Facebook Memcache**: invalidations are streamed from MySQL commit logs by a daemon (mcsqueal) rather than issued by web servers, so a failure in a web server cannot skip an invalidation; leases prevent stale sets.
- **Debezium + Redis/Elasticsearch**: many companies keep caches and search indexes in sync using CDC pipelines.
- **E-commerce**: product detail pages tolerate seconds of staleness, but the cart and the checkout price check read the source of truth.
- **Reddit-style vote counts**: shown approximately and eventually fixed, because exactness does not matter to the reader.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Short TTL only | Simple, self-healing | More misses, still stale within TTL |
| Delete on write | Simple, mostly correct | Races, failed-delete window |
| Update on write | No miss after write | Out-of-order stale values |
| Versioning / leases | Closes races | Complexity, extra reads or scripts |
| CDC invalidation | Complete and ordered, decoupled | Extra infrastructure and lag |
| No cache for critical reads | Strong correctness | Gives up the speed-up |

## Common pitfalls

- Deleting the key before committing the database transaction.
- Deleting the key inside a transaction that later rolls back, or before commit is visible to readers.
- Updating the cache with the value computed in application memory instead of what the database committed.
- No TTL, so one lost invalidation is a permanent bug.
- Forgetting write paths: batch jobs, admin scripts, other services and migrations that change rows without touching the cache.
- Cache keys for derived data (lists, aggregates, search results) that depend on many rows; one row change should invalidate them but nothing tracks that. Use tag/version-based keys (`products:v{n}`).
- Refilling the cache from a lagging read replica.

## Interview questions

### Q: Why delete the cache entry on write instead of updating it?
Concurrent writers can apply cache updates in a different order than the database applied the writes, leaving an old value cached indefinitely. Deleting forces the next reader to load the current database state, so an out-of-order delete is harmless. It also avoids caching values that are never read.

### Q: Walk me through a race that still exists with delete-after-commit.
A reader misses, reads the old row from the database, then a writer commits and deletes the key, and finally the reader writes the old value to the cache. The cache is stale until TTL. It is mitigated with TTLs, delayed double delete, versioned writes, or leases.

### Q: The database commit succeeded but the cache delete failed. What now?
The cache is stale until its TTL. To be more robust, record the invalidation in an outbox table in the same transaction and let a worker retry, or invalidate from the database change stream with CDC. Always keep a TTL as the final safety net.

### Q: How do you give a user read-your-writes with a cache and replicas?
After the user writes, route their reads to the primary or bypass the cache for a short window (tracked in the session or by timestamp), or update the cache with the committed value for that user's key. Others can remain eventually consistent.

### Q: When should you not cache?
When stale data causes wrong decisions that cannot be corrected (balances, stock at purchase, authorization checks), when the data is write-heavy so hit rates are low, or when the cost of getting invalidation right exceeds the speed-up.

### Q: What does CDC-based invalidation buy you?
Completeness (every committed change, from any writer, is seen), ordering (commit order), and decoupling (write paths do not need cache code). Costs are extra infrastructure and a small propagation delay.

## Further reading

- Nishtala et al., "Scaling Memcache at Facebook" (NSDI 2013), invalidation and leases.
- Martin Kleppmann, "Designing Data-Intensive Applications", chapters on replication and consistency.
- Debezium documentation on change data capture.
- Related chapters: [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl), [Caching Strategies](/chapters/caching-strategies), [Distributed Caching](/chapters/distributed-caching), [Event-Driven Architecture](/chapters/event-driven-architecture).

## Hands-on practice

Run Postgres and Redis, reproduce a stale-cache race on the database and cache, then fix it with delete-on-write. This exercises the chapter's core idea: the order of the DB write and the cache update decides whether the cache can be wrong.

### Setup

Docker and Node.js 24. Run `docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17` and `docker run -d --name redis -p 6379:6379 redis:7`, then `npm i pg ioredis`. Create `CREATE TABLE items (id int PRIMARY KEY, price int);` and insert row `(1, 100)`.

### Steps

1. Write `readItem(id)` as cache-aside (`GET item:1`, else query Postgres and `SET item:1 ... EX 60`).
2. Write `updateAndSet(id, price)` that updates Postgres then `SET`s the cache.
3. Run two concurrent updates (price 200 and 300) with injected random delays between the DB write and the cache write; loop until the cache and DB disagree and print both.
4. Write `updateAndDelete(id, price)`: update Postgres, then `DEL item:1`.
5. Re-run the loop and show the cache never stays wrong after the readers repopulate it.
6. Reproduce the remaining race (slow reader sets an old value after the delete) with a forced delay, and add a short TTL as the safety net.

### Done when

- [ ] You reproduced a permanent mismatch between Postgres and Redis with update-then-set.
- [ ] Delete-on-write left no permanent mismatch in 1000 loop runs.
- [ ] You can show the delete-then-stale-set race and how the TTL bounds it.
- [ ] You can explain why "update the cache" is harder than "delete the cache".

### Stretch

- Implement delayed double-delete and measure whether the race window closes.
- Compare with a version column checked in a Lua script before `SET`.
