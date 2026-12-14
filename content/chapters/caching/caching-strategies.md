---
title: Caching Strategies (Cache-Aside, Write-Through, Write-Back)
slug: caching-strategies
category: caching
order: 1
must: true
xp: 20
summary: The read and write patterns that decide who talks to the cache and who talks to the database, and what each one costs in latency, consistency and durability.
readingMinutes: 22
exercises: []
---

## TL;DR

- A **cache** is a small, fast copy of data that lives somewhere cheaper to reach than the source of truth. It works because real traffic is skewed: a small fraction of keys gets most of the reads (the hot set).
- A caching **strategy** answers two questions: on a *read miss*, who loads the value (the application or the cache)? On a *write*, where does it go first (database, cache, or both) and does the caller wait?
- **Cache-aside (lazy loading)** is the default: the application checks the cache, on a miss reads the database and fills the cache. Simple, resilient, but the first request is slow and stale data is possible.
- **Read-through** moves the miss handling into the cache layer. **Write-through** writes to the cache and the database synchronously. **Write-back (write-behind)** writes to the cache and flushes to the database later, which is fast but can lose data. **Write-around** writes to the database only and lets the cache fill on reads.
- The database stays the **source of truth** in almost every design. Whatever strategy you choose, you are trading latency and load against **consistency** and **durability**.

## Why cache at all

Latency numbers differ by orders of magnitude:

| Operation | Typical order of magnitude |
|-----------|----------------------------|
| In-process memory read | 100 ns |
| Redis/Memcached on the same network | 0.2 - 1 ms |
| Indexed SQL query (warm) | 1 - 10 ms |
| Complex join / aggregate | 50 ms - seconds |
| Cross-region call | 50 - 200 ms |

Caching buys you three things:

1. **Lower latency**: serving a product page from memory instead of a five-table join.
2. **Lower load on the database**: the database is usually the hardest component to scale (it holds state), so absorbing 90% of reads in front of it is the cheapest capacity you can add.
3. **Resilience to spikes**: a cache hides short bursts and sometimes short database outages.

It costs you **complexity and staleness**. Phil Karlton's joke ("there are only two hard things in computer science: cache invalidation and naming things") is the reason this whole category exists: see [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl) and [Cache Consistency](/chapters/cache-consistency).

### The hit ratio is the only number that matters

```
hit ratio = hits / (hits + misses)
average latency = hit_ratio * t_cache + (1 - hit_ratio) * (t_cache + t_db)
```

With `t_cache = 1 ms` and `t_db = 20 ms`: 50% hit ratio gives ~11 ms, 90% gives ~3 ms, 99% gives ~1.2 ms. Going from 90% to 99% cuts database load by **10x** (10% of reads reach it vs 1%). That is why teams obsess over the last few points of hit ratio, and why a cache with a poor ratio is mostly extra latency and an extra thing to break.

Hit ratio depends on **working-set size vs cache size**, on **key cardinality** (caching per-user, per-query results with many parameters gives a long tail of keys read once), and on **TTL and eviction** ([Eviction Policies](/chapters/eviction-policies)).

### What is worth caching

- Read-heavy, write-light data (product catalogue, user profile, configuration).
- Expensive computations (aggregates, rendered fragments, ML scores).
- Data that tolerates some staleness (follower counts, view counters).
- Results of slow or rate-limited external calls.

Poor candidates: data that changes on almost every read, data that must always be exact (account balances used for authorization), and tiny datasets that the database already serves from its own buffer pool.

## The five patterns

The terminology is used loosely in the wild. The definitions below are the ones interviewers expect.

### 1. Cache-aside (lazy loading)

The **application** owns all the logic. The cache is a dumb key-value store next to the database.

```mermaid
sequenceDiagram
    autonumber
    participant App as Application
    participant C as Cache (Redis)
    participant DB as Database
    App->>C: GET user:42
    alt cache hit
        C-->>App: value
    else cache miss
        C-->>App: nil
        App->>DB: SELECT * FROM users WHERE id = 42
        DB-->>App: row
        App->>C: SET user:42 value EX 300
    end
    Note over App: Writes: update DB, then DELETE user:42 from the cache
```
*Figure: cache-aside read path. The application checks the cache first and fills it on a miss.*

```js
// Cache-aside with node-redis and a Postgres pool
async function getUser(id) {
  const key = `user:${id}`;
  const cached = await redis.get(key);
  if (cached !== null) return JSON.parse(cached);

  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
  const user = rows[0] ?? null;
  // cache null results too (short TTL) to stop repeated misses for missing ids
  await redis.set(key, JSON.stringify(user), { EX: user ? 300 : 30 });
  return user;
}

async function updateUser(id, patch) {
  await pool.query('UPDATE users SET name = $2 WHERE id = $1', [id, patch.name]);
  await redis.del(`user:${id}`); // invalidate, do not try to update the cache
}
```

Why **delete** rather than update the cached value on writes? Two concurrent writers can interleave "update DB, update cache" in different orders and leave the cache permanently holding the older value. A delete is idempotent and order-insensitive: the next read repopulates from the database. (A subtle race still exists, covered in [Cache Consistency](/chapters/cache-consistency).)

**Pros**
- Only data that is actually requested is cached (memory is used on the hot set).
- Resilient: if the cache dies, the app still works, just slower, because it falls back to the database.
- The cache and the database may use completely different data shapes (the cached value can be a pre-rendered JSON blob).

**Cons**
- Every cold key pays a **miss penalty** (cache round trip + DB + cache write). After a deploy or a flush the system sees a thundering herd of misses: [Cache Stampede](/chapters/cache-stampede).
- Data can be stale between a database write and the invalidation, or forever if the invalidation is lost.
- Cache logic is scattered through application code unless you wrap it.

### 2. Read-through

Same idea as cache-aside, but the **cache layer itself** loads from the database on a miss. The application only ever talks to the cache. This needs a cache that knows how to reach the source: a caching library with a loader function (Caffeine, Guava `LoadingCache`, node `lru-cache` with `fetchMethod`), a managed service (DynamoDB DAX, AWS ElastiCache with a plugin), or a CDN (a CDN is a read-through cache in front of an origin).

```js
// Read-through in-process, using lru-cache's fetchMethod
import { LRUCache } from 'lru-cache';

const users = new LRUCache({
  max: 5000,
  ttl: 60_000,
  fetchMethod: async (id) => {
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0];
  },
});

const user = await users.fetch('42'); // callers never see the loader
```

The big practical win is that the loader is **centralized**, so the library can also **coalesce concurrent misses** for the same key into one database call (single-flight), which is the first line of defence against stampedes. The cost is a tighter coupling between the cache component and the data source.

### 3. Write-through

Every write goes to the **cache and the database synchronously** as one logical operation, through the cache layer. The write is acknowledged only when both succeeded.

```mermaid
sequenceDiagram
    autonumber
    participant App as Application
    participant C as Cache layer
    participant DB as Database
    App->>C: write(user:42, value)
    C->>DB: UPDATE users ...
    DB-->>C: committed
    C->>C: store user:42 = value
    C-->>App: ack
    Note over C,DB: Reads of user:42 now always hit and are fresh
```
*Figure: write-through. The caller waits for both the database and the cache.*

**Pros**: the cache is never stale with respect to writes that went through this path, so reads are consistently fast; no data-loss window, because the database already has the write.

**Cons**:
- **Write latency** is the sum of both stores.
- You cache data that may **never be read** (write-heavy, read-rarely data wastes memory); often combined with a TTL or with cache-aside reads.
- It is not atomic across two systems: if the cache write fails after the database commit, you have an inconsistency and must retry or invalidate. True atomicity needs either a single component doing the dual write with retry, or a different mechanism ([Cache Consistency](/chapters/cache-consistency)).

### 4. Write-back (write-behind)

The write goes to the **cache only** and is acknowledged immediately. The cache **asynchronously** flushes dirty entries to the database later, usually batched.

```mermaid
flowchart LR
    A[Application] -->|1. write, ack immediately| C[(Cache with dirty entries)]
    C -->|2. batched, async flush| Q[Write queue]
    Q -->|3. bulk UPDATE every N ms| DB[(Database)]
    C -. crash before flush .-> X[Data lost]
```
*Figure: write-back. Fast writes and batching, paid for with a durability window.*

**Pros**
- Very low write latency and high write throughput.
- **Write coalescing**: 1,000 increments of the same counter become one `UPDATE`, protecting the database.
- Absorbs write spikes and short database outages.

**Cons**
- **Durability risk**: acknowledged writes that have not been flushed are lost if the cache node dies. A Redis node with AOF every second can still lose up to ~1 second; a cache without persistence loses everything dirty.
- The database is **behind** the cache, so any other reader of the database (reporting, other services, a migration) sees stale data.
- Ordering and failure handling of the flush are your problem (what if the flush fails halfway?).

Real use: CPU write-back caches and OS page caches (the file system flushes later and you `fsync` when you need durability), storage controllers with battery-backed cache, view counters and "likes" aggregated in Redis and flushed to the database every few seconds, and gaming leaderboards. Use it for data where losing a few seconds is acceptable, **never for money or orders** unless the cache itself is durable and replicated.

### 5. Write-around

Writes go **directly to the database**, bypassing the cache. The cache is filled only by later reads (cache-aside or read-through). Combine it with invalidation of the old entry.

Useful when written data is rarely read soon after (logs, bulk imports, archives): it avoids flooding the cache with entries that would evict hotter ones. The trade-off is that the first read after a write is always a miss.

## Comparing them

| Strategy | Read path | Write path | Consistency | Write latency | Data-loss risk | Typical use |
|----------|-----------|------------|-------------|---------------|----------------|-------------|
| Cache-aside | App checks cache, then DB, then fills cache | DB, then invalidate cache | Eventual (stale window) | DB only | None | General purpose, default choice |
| Read-through | Cache loads from DB itself | Usually combined with another write strategy | Same as cache-aside | n/a | None | Libraries with loaders, CDNs |
| Write-through | Always a hit for written keys | DB + cache, synchronous | Strong for this path | DB + cache | None | Read-after-write sensitive data |
| Write-back | Hit | Cache, flush later | Cache ahead of DB | Cache only (fast) | **Yes**, until flush | Counters, analytics, high write rate |
| Write-around | Miss on first read | DB only | Eventual | DB only | None | Write-once / read-rarely data |

Strategies combine. A very common production setup is **cache-aside reads with write-around + invalidation on writes**, which is exactly the code shown earlier. Another is **read-through + write-through** for a caching tier that is a full "data front".

```mermaid
flowchart TD
    S{What does the data need?}
    S -->|Reads dominate, some staleness is fine| A[Cache-aside + TTL]
    S -->|Must read own writes immediately| B[Write-through or invalidate on write]
    S -->|Huge write rate on hot keys, loss of seconds is ok| C[Write-back with batching]
    S -->|Written once, read rarely| D[Write-around]
    S -->|Same hot key requested by thousands at once| E[Read-through with request coalescing]
```
*Figure: a rough decision guide for picking a strategy.*

## Where the cache lives

The strategy is independent of the **topology**:

- **In-process** (a `Map` or `lru-cache` inside each Node.js process): zero network hop, nanoseconds, but every instance has its own copy, they drift apart, and memory is bounded by the process heap. Good for tiny, rarely changing data (feature flags, config) and as an L1 in front of Redis.
- **Out-of-process shared** (Redis, Memcached): one copy all instances see, survives app restarts, costs a network round trip. See [Redis Basics & Data Structures](/chapters/redis-basics) and [Distributed Caching](/chapters/distributed-caching).
- **Edge** (CDN, browser): closest to the user, covered in [CDN & Object Storage](/chapters/cdn-object-storage) and [Client-Side / HTTP Caching](/chapters/http-caching).
- **Database-internal** (buffer pool, query cache): invisible, but it is the reason a "slow" query is fast the second time.

A multi-level setup (L1 in-process with a 5-30 second TTL, L2 Redis, then the database) multiplies the hit ratio but multiplies the staleness and invalidation problems too: invalidating L2 does nothing to L1 in other instances unless you broadcast (pub/sub).

## What to cache and how to key it

- **Key design**: `entity:id` or `entity:id:variant` (`user:42:profile`). Include a **version or schema number** (`v3:user:42`) so a deploy that changes the value shape never reads old-shape data; bumping the version is also a cheap bulk invalidation.
- **Serialization**: JSON is readable and fine; MessagePack/Protobuf are smaller and faster for large values. Keep values small (kilobytes, not megabytes): large values block a single-threaded Redis and waste network.
- **Negative caching**: remember "this does not exist" with a short TTL, otherwise requests for missing ids go to the database every time. This also helps against **cache penetration** attacks (spamming random nonexistent ids). A Bloom filter in front can reject ids that provably do not exist.
- **Cache what you serve**: cache the final, joined, rendered object rather than raw rows, so a hit avoids the work, not just the query.
- **Never cache per-user secrets under a shared key**, and be careful with authorization: a cached response computed for user A must not be served to user B (include the identity or role in the key, or do not cache).

## Real-world examples

- **Facebook/Memcache**: the well-known "Scaling Memcache at Facebook" paper describes a **look-aside (cache-aside)** architecture: reads check memcache then MySQL and fill; writes update MySQL and **delete** the key (not update it), with leases to prevent stampedes and stale sets.
- **Twitter/X timelines**: the home timeline is precomputed (fan-out on write) and stored in Redis, an application-level write-through of timeline entries into per-user lists.
- **Stripe, Shopify and most SaaS APIs**: cache-aside Redis in front of Postgres/MySQL for hot reads (accounts, settings, rate-limit counters) with short TTLs plus explicit deletes on update.
- **DynamoDB DAX and similar**: a read-through and write-through cache that speaks the same API as the database, so the application code does not change.
- **Operating systems and databases**: the Linux page cache is write-back (dirty pages flushed later, durable only after `fsync`); Postgres `shared_buffers` and InnoDB's buffer pool are read-through caches with write-back flushing guarded by the write-ahead log, which is exactly how write-back is made durable in practice.
- **CDNs**: Cloudflare, CloudFront and Fastly are read-through caches in front of your origin.

## Trade-offs

- **Latency vs consistency**: every strategy that makes writes faster or reads cheaper widens the window in which readers see old data, or acknowledged data can be lost.
- **Simplicity vs control**: cache-aside is a few lines and resilient but leaves coherence to you. Read-/write-through hides logic in the cache layer but ties you to a product or library.
- **Memory efficiency vs hit ratio**: write-through caches everything written; cache-aside caches only what is read; a bigger cache raises the ratio but costs money and increases invalidation scope.
- **Availability**: cache-aside degrades gracefully when the cache is down (but the database must survive the whole load, see stampede), whereas a design where the cache is the primary write path (write-back) makes the cache a critical dependency.
- **Operational cost**: another cluster to size, monitor (hit ratio, evictions, memory, latency), upgrade and secure.

## Common pitfalls

- **Treating the cache as a database**: no persistence guarantee means it must be possible to rebuild any entry from the source. If you cannot lose it, it does not belong only in a cache.
- **Update-then-set races**: updating the cache value on write instead of deleting it. Prefer delete (invalidate) and let reads repopulate.
- **No TTL**: if an invalidation is ever missed, the entry is wrong forever. A TTL is your safety net; see [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl).
- **Cache stampede and cold starts**: a flushed or restarted cache sends the entire read load to the database at once.
- **Caching nulls and errors badly**: not caching "not found" (hammers the DB) or, worse, caching a transient error for the full TTL.
- **Unbounded keys**: per-search-query or per-user-per-filter keys that are read once fill memory with garbage and evict the useful hot set.
- **Large values and hot keys**: a single 5 MB value or one key receiving 100k requests per second becomes a bottleneck ([Hot Keys](/chapters/hot-keys)).
- **Ignoring serialization drift**: a deploy changes the shape of the cached object and old entries crash the new code. Version your keys.
- **Not measuring**: ship hit ratio, miss latency and eviction metrics from day one; a cache you do not measure is a guess.

## Interview questions

### Q: Explain cache-aside. Why is it the most common pattern?

The application checks the cache; on a hit it returns, on a miss it reads the database, writes the value to the cache with a TTL and returns it. On writes it updates the database and invalidates (deletes) the cache entry. It is popular because it needs only a dumb key-value store, caches only data that is actually requested, and fails soft: if the cache is down the app still works through the database. The downsides are the miss penalty, a stale window between the database write and the invalidation, and cold-start stampedes.

### Q: Cache-aside vs read-through?

Both fill the cache lazily on a miss. In cache-aside the *application* contains the miss logic; in read-through the *cache layer* does, via a configured loader. Read-through centralizes loading and makes it easy to coalesce concurrent misses; cache-aside gives the application full control (different shapes, conditional caching) and works with any plain cache.

### Q: Write-through vs write-back? When would you choose each?

Write-through writes to the cache and the database synchronously: no data-loss window and fresh reads, but write latency is the sum of both and you may cache data nobody reads. Write-back acknowledges after writing to the cache and flushes later: lowest latency, write coalescing, protection for the database, but acknowledged writes can be lost if the cache fails before flushing and the database lags. Choose write-through when correctness and read-after-write matter (profiles, settings), write-back for loss-tolerant, write-heavy data (counters, metrics, view counts), and make it durable (replication, AOF, a queue) if loss is not acceptable at all.

### Q: Why delete the cache entry on write instead of updating it?

Two concurrent writers can apply their DB updates in one order and their cache updates in the opposite order, leaving the cache holding the older value indefinitely. Deleting is idempotent and order-independent; the next read fills from the source of truth. There is still a narrow race (a reader loads the old row, a writer updates and deletes, then the reader sets the old value), mitigated by short TTLs, versioned writes, leases, or delayed double-delete.

### Q: Your cache hit ratio is 60% and the database is overloaded. What do you do?

First find out why the ratio is low. Candidates: cache too small for the working set (high eviction rate), TTL too short, keys too fine-grained (per-user-per-filter), missing negative caching, non-cacheable access pattern (scans), or a recent flush. Check eviction and miss metrics per key prefix. Then fix the cause: bigger cache or better eviction policy, longer TTL with explicit invalidation, coarser keys, cache nulls, pre-warm after deploys. Also add request coalescing so concurrent misses make one database query.

### Q: What is cache penetration, and how do you prevent it?

Requests for keys that do not exist anywhere (random ids, attacks) always miss the cache and hit the database. Mitigations: cache the "not found" result with a short TTL, validate ids before querying, put a Bloom filter of valid ids in front, and rate-limit abusive clients.

### Q: Is a write-back cache safe for payments?

No, not by itself. Acknowledging before the data reaches durable storage violates durability. If you must use the pattern, the cache needs to be durable and replicated (a write-ahead log, quorum replication), which is really a database. Payments should be written to the system of record in a transaction, and the cache should only hold derived read models.

## Further reading

- Rajesh Nishtala et al., "Scaling Memcache at Facebook" (NSDI 2013).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 1 and 3 (derived data, caches and indexes).
- AWS Whitepaper, "Database Caching Strategies Using Redis" (lazy loading and write-through).
- Redis documentation, "Client-side caching" and "Using Redis as an LRU cache".
- Microsoft Azure Architecture Center, "Cache-Aside pattern".

## Hands-on practice

Implement cache-aside and write-through over a slow fake database and measure the difference. This exercises the chapter's core idea: where the cache sits and who is responsible for filling and updating it.

### Setup

Node.js 24 only. Use a `Map` as the cache and `setTimeout`-based `slowDb` (100 ms per read/write) so no services are required.

### Steps

1. Write `slowDb.get(id)` and `slowDb.set(id, value)` with a 100 ms delay and a call counter.
2. Implement cache-aside: `async function getUser(id)` checks the Map, falls back to `slowDb.get`, then fills the Map with a TTL.
3. Replay 1000 reads with a skewed key distribution (for example 80 percent on 10 hot keys) and print hit ratio and total DB calls.
4. Implement write-through: `updateUser(id, v)` writes the DB and the cache together; confirm the next read is a hit.
5. Implement write-behind with a queue flushed every 500 ms and show writes are batched but lost if you kill the process before a flush.
6. Print a small table of hit ratio, p50 latency and DB calls for each strategy.

### Done when

- [ ] Cache-aside reduces DB reads by well over 50 percent on the skewed workload.
- [ ] After `updateUser`, `getUser` under write-through returns the new value without a DB read.
- [ ] You can demonstrate data loss in write-behind by exiting before a flush.
- [ ] You can state which strategy you'd pick for a read-heavy profile service and why.

### Stretch

- Add negative caching for missing ids and show the effect.
- Add read-through by moving the loader into a `Cache` class.
