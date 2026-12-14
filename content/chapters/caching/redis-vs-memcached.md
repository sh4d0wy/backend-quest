---
title: Redis vs Memcached
slug: redis-vs-memcached
category: caching
order: 11
must: false
xp: 10
summary: "Compare the two dominant in-memory stores: Memcached as a simple multi-threaded cache, Redis as a data-structure server with persistence, replication and clustering."
readingMinutes: 11
exercises: []
---

## TL;DR

- **Memcached**: a minimal, multi-threaded, in-memory key-value cache. Values are opaque blobs (up to 1 MB by default), no persistence, no replication in the server, sharding done by the **client**.
- **Redis**: an in-memory **data-structure server** (strings, hashes, lists, sets, sorted sets, streams, bitmaps, HyperLogLog, geospatial) with optional persistence (RDB snapshots, AOF), replication, Sentinel for failover, Redis Cluster for sharding, Lua scripting, pub/sub, and transactions.
- Choose **Memcached** for a plain, large, horizontally scaled object cache where simplicity and multi-core efficiency matter. Choose **Redis** when you need anything beyond get/set: counters, leaderboards, queues, locks, rate limiting, sessions, persistence, or high availability.
- In practice most new systems pick Redis (or a compatible fork such as Valkey) because it covers both the cache and a growing list of other uses; Memcached remains in production at very large scale for pure caching.
- Neither is a database of record. Treat both as losable unless you have designed durability explicitly.

## The two designs

```mermaid
flowchart TB
    subgraph M["Memcached"]
        MC["Client library: consistent hashing over servers"]
        MC --> M1["Node 1 (multi-threaded)"]
        MC --> M2["Node 2 (multi-threaded)"]
        MC --> M3["Node 3 (multi-threaded)"]
    end
    subgraph R["Redis Cluster"]
        RC["Client: hash slot map"]
        RC --> P1["Primary: slots 0-5460"]
        RC --> P2["Primary: slots 5461-10922"]
        RC --> P3["Primary: slots 10923-16383"]
        P1 --> S1["Replica"]
        P2 --> S2["Replica"]
        P3 --> S3["Replica"]
    end
```
*Figure: Memcached nodes know nothing about each other; Redis Cluster nodes shard by hash slot and carry replicas for failover.*

**Memcached nodes are independent.** The client library hashes the key (typically with [consistent hashing](/chapters/consistent-hashing)) to choose a node. A node dying just loses its keys (a miss rate bump). There is no replication, no failover protocol, and no cross-node operations.

**Redis nodes can cooperate.** Redis Cluster splits the keyspace into 16384 hash slots across primaries, each with replicas that are promoted on failure. Multi-key operations work only if the keys share a slot (use hash tags such as `{user:7}:cart`). Redis can also run as a single primary with replicas and Sentinel, which is simpler and enough for many workloads.

## Feature comparison

| Aspect | Memcached | Redis |
|--------|-----------|-------|
| Data model | Opaque string/blob values | Strings, hashes, lists, sets, sorted sets, streams, bitmaps, HyperLogLog, geo |
| Operations | get, set, add, replace, incr/decr, cas, touch | 200+ commands including atomic operations on structures, Lua scripts, transactions (`MULTI`/`EXEC`) |
| Max value size | 1 MB default (configurable) | 512 MB per string (do not go anywhere near it) |
| Threading | Multi-threaded: scales across cores in one process | Command execution on a single main thread; I/O threads since Redis 6; scale across cores by running more instances or using Cluster |
| Persistence | None | RDB snapshots, AOF log, or both |
| Replication / HA | None built in (client-side tricks, or proxies) | Primary-replica, Sentinel, Cluster failover |
| Sharding | Client-side | Redis Cluster (server-assisted) or client-side |
| Eviction | LRU per slab class | Configurable: `noeviction`, `allkeys-lru`, `allkeys-lfu`, `volatile-*`, random, TTL ([Eviction Policies](/chapters/eviction-policies)) |
| Expiry | Per-key TTL | Per-key TTL, plus keyspace notifications |
| Pub/sub, streams | No | Yes |
| Memory efficiency for plain blobs | Very good: slab allocator, low per-item overhead | Slightly higher per-key overhead; good with compact encodings for small hashes |
| Operational model | Trivially simple | More moving parts (persistence, replicas, failover, cluster) |

### Threading in more detail

Memcached's worker threads let one big server (say 32 cores, 100+ GB RAM) saturate the machine on pure gets and sets, so you can run fewer, larger nodes. Redis's single-threaded command execution gives simple atomicity (every command, and every Lua script, is atomic with no locks) but caps throughput per instance; large deployments run many instances per host or use Cluster. Since Redis 6, optional I/O threads offload network reads and writes, not command execution.

### Memory management

Memcached uses a **slab allocator**: memory is pre-divided into size classes, which avoids fragmentation but can waste space when value sizes shift ("slab calcification") unless rebalancing is enabled. Redis uses `jemalloc` and can fragment under churn; `INFO memory` reports `mem_fragmentation_ratio`, and active defragmentation can help. Redis needs headroom for fork-based persistence (copy-on-write during RDB snapshot or AOF rewrite can temporarily raise memory use).

## When each wins: examples in code

Memcached-appropriate: caching rendered HTML fragments or serialised API responses.

```js
// plain object cache: Redis or Memcached both fit
await cache.set(`page:${slug}`, html, { ttl: 300 });
```

Redis-only features:

```js
// Leaderboard (sorted set): atomic, ranked, O(log N)
await redis.zadd('lb:weekly', score, userId);
const top10 = await redis.zrevrange('lb:weekly', 0, 9, 'WITHSCORES');

// Rate limit with an atomic counter and expiry
const n = await redis.incr(`rl:${ip}:${minute}`);
if (n === 1) await redis.expire(`rl:${ip}:${minute}`, 60);

// Lock and queue primitives
await redis.set('lock:report', token, 'NX', 'PX', 30000);
await redis.lpush('jobs', JSON.stringify(job));
```

See [Redis Basics & Data Structures](/chapters/redis-basics) for these types, and [Rate Limiting](/chapters/rate-limiting) and [Distributed Locking](/chapters/distributed-locking) for patterns built on them.

```mermaid
flowchart TD
    A["Need an in-memory store"] --> B{"Need structures, atomic ops, pub/sub, or persistence?"}
    B -- "yes" --> R["Redis (or Valkey)"]
    B -- "no" --> C{"Need HA / replicas built in?"}
    C -- "yes" --> R
    C -- "no" --> D{"Huge, simple object cache, multi-core nodes, minimal ops?"}
    D -- "yes" --> M["Memcached"]
    D -- "no" --> R
```
*Figure: a pragmatic decision path; the default answer is Redis unless the workload is a pure, simple cache.*

## Durability and high availability

Redis persistence is **not** a database's durability promise:

- **RDB** snapshots at intervals: compact, fast restarts, but you lose everything since the last snapshot.
- **AOF** logs every write; with `appendfsync everysec` you lose at most about a second, with `always` almost nothing but slower.
- Replication is **asynchronous** by default, so a failover can lose recently acknowledged writes (`WAIT` can reduce but not eliminate this).

For a pure cache you can turn persistence off and treat a restart as a cold cache (mind the [stampede](/chapters/cache-stampede) when it comes back empty). Memcached has no persistence, so a restart is always cold; some deployments use extstore (flash-backed items) to hold larger datasets, but it is still a cache.

## Licensing note

Redis changed its license in 2024 (away from BSD, later adding an AGPL option in Redis 8). The Linux Foundation forked the last BSD version as **Valkey**, which AWS ElastiCache and others support. The commands and client protocol are the same for interview purposes; check the license and managed-service options when choosing.

## Real-world examples

- **Facebook** built its large-scale caching tier on Memcached (the "Scaling Memcache" paper), adding its own lease, mcrouter and regional pool layers.
- **Twitter** ran large Memcached and Redis fleets (Twemcache, Twemproxy) for timelines and counters.
- **GitHub, Stack Overflow, Instagram** use Redis for caching plus queues, counters and rate limits.
- **Session stores and leaderboards** are classic Redis uses; **page and fragment caches** run on either.
- **AWS ElastiCache and GCP Memorystore** offer both engines as managed services; choosing is mostly about the feature checklist above.

## Trade-offs

| Choose | When | Cost |
|--------|------|------|
| Memcached | Pure object cache, very high throughput per big multi-core box, you want the simplest operations and tolerate losing a node's keys | No structures, no persistence, no replication, client-side sharding, 1 MB values |
| Redis | You need structures, atomic server-side ops, persistence, replicas/failover, pub/sub, or one tool for many jobs | Single-threaded per instance, more tuning and failure modes, a hot big-key command (`KEYS *`, a huge `SMEMBERS`) blocks everyone |

Also consider the cost of using one Redis for everything: a cache that evicts and a queue or lock service that must not lose data have different requirements. Separate instances (or at least separate databases and policies) are common.

## Common pitfalls

- Treating Redis as a durable primary database with default settings and async replication.
- Running slow O(N) commands (`KEYS`, `SMEMBERS` on a huge set, `FLUSHALL`) on a shared primary; use `SCAN` and bounded structures.
- Setting `noeviction` on a cache (writes start failing when memory fills) or an eviction policy on an instance that holds data you cannot lose.
- Putting caches and job queues in the same Redis with an `allkeys-*` eviction policy, so queued jobs get evicted.
- Large values and big keys that block the event loop or saturate the network.
- Using Memcached and expecting failover or atomic multi-key operations.
- Not sizing memory for persistence fork overhead.
- Choosing by benchmark headlines: both exceed the throughput most applications need; the feature fit and operations matter more.

## Interview questions

### Q: What are the main differences between Redis and Memcached?
Memcached is a simple, multi-threaded blob cache with client-side sharding and no persistence or replication. Redis offers rich data structures, atomic operations, scripting, pub/sub, persistence (RDB/AOF), replication, Sentinel and Cluster, but executes commands on a single thread per instance.

### Q: When would you still choose Memcached?
For a large, simple object/fragment cache where all you need is get/set with TTL, you want to use all cores of big machines with minimal operations, and losing a node's contents only costs some cache misses.

### Q: Redis is single-threaded. How is it so fast, and how do you scale it?
Everything is in memory, commands are mostly O(1) or O(log N), there is no lock contention, and an event loop with I/O multiplexing handles many connections. To scale: add replicas for reads, shard with Redis Cluster or client-side hashing for writes and memory, and use I/O threads or multiple instances per host to use multiple cores. Beware one slow command blocking all clients.

### Q: How does Redis persistence work, and would you rely on it?
RDB takes point-in-time snapshots; AOF logs each write and replays it on restart; both can be combined. With async replication and `everysec` fsync you can lose recent writes, so Redis is acceptable for data that can be rebuilt or tolerates small loss, but not as the sole store for critical records without careful design.

### Q: How is sharding different in the two systems?
Memcached: the client maps keys to nodes (consistent hashing); adding or removing a node remaps only a fraction of keys, but nodes are unaware of each other. Redis Cluster: 16384 hash slots are assigned to primaries, the cluster tracks slot ownership and fails over replicas, and clients follow `MOVED` redirects; multi-key commands require keys in the same slot.

### Q: Which would you use for rate limiting and why?
Redis: atomic `INCR` plus `EXPIRE` (or a Lua script / sorted set for sliding windows) gives correct, shared counters across all app servers. Memcached has `incr`, but without scripts or structures the sliding-window and token-bucket variants are awkward and racy.

## Further reading

- Redis documentation: persistence, replication, Cluster specification, eviction.
- Memcached wiki: "Overview", slab allocator and extstore notes.
- Nishtala et al., "Scaling Memcache at Facebook" (NSDI 2013).
- Related chapters: [Redis Basics & Data Structures](/chapters/redis-basics), [Distributed Caching](/chapters/distributed-caching), [Hot Keys](/chapters/hot-keys), [Caching Strategies](/chapters/caching-strategies).

## Hands-on practice

Run Redis and Memcached side by side and compare what each can express. This exercises the chapter's core trade-off: Memcached is a simple, multithreaded string cache, while Redis offers rich types, persistence and replication.

### Setup

Docker and Node.js 24. Run `docker run -d --name redis -p 6379:6379 redis:7` and `docker run -d --name memcached -p 11211:11211 memcached:1.6`. Talk to Memcached with `printf 'stats\r\nquit\r\n' | nc localhost 11211`.

### Steps

1. In Memcached, run `printf 'set a 0 30 5\r\nhello\r\nget a\r\nquit\r\n' | nc localhost 11211` and read the reply.
2. Do the same in Redis: `SET a hello EX 30` and `GET a`.
3. Try to store a leaderboard in each: Redis with `ZADD`, Memcached by serializing a JSON blob into one key.
4. Update one member's score in both and note what you had to read and write back in Memcached (read-modify-write, race-prone).
5. Restart both containers (`docker restart ...`) and check which still has the key after enabling `--appendonly yes` on Redis.
6. Write a one-page table: features you needed (types, persistence, atomic ops, eviction, multithreading) versus which store supplied them.

### Done when

- [ ] You ran the same get/set flow against both stores.
- [ ] You demonstrated a Redis-only capability (sorted set, atomic `INCR` on a hash field, or persistence).
- [ ] Your table ends with a recommendation for one concrete workload (for example, session store versus HTML fragment cache).

### Stretch

- Use `memcached` `incr` and compare its atomicity with Redis `INCR`.
- Benchmark with `redis-benchmark -t set,get -n 100000`.
