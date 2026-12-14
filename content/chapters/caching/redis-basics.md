---
title: Redis Basics & Data Structures
slug: redis-basics
category: caching
order: 4
must: true
xp: 20
summary: What Redis is, why a single-threaded in-memory server is so fast, its core data structures and what each is used for, plus expiry, persistence, atomicity and replication basics.
readingMinutes: 22
exercises: []
---

## TL;DR

- **Redis** is an in-memory **data structure server**: a key-value store whose values are strings, hashes, lists, sets, sorted sets, streams, bitmaps, HyperLogLogs and more, each with atomic server-side commands.
- It is fast (sub-millisecond, 100k+ ops/s per node) because data lives in RAM, the protocol is simple, I/O is multiplexed with an event loop, and **command execution is single-threaded**, so there are no locks.
- Single-threaded execution means every command is **atomic**, and also that one slow command (`KEYS *`, a huge `SMEMBERS`, a long Lua script) blocks everyone.
- Pick the data structure to fit the access pattern: **string** for cached blobs and counters, **hash** for objects, **list** for queues, **set** for uniqueness, **sorted set** for leaderboards and rate limiting, **stream** for durable logs, **HyperLogLog** for approximate unique counts.
- Redis is a cache first but can be a primary store: it offers persistence (**RDB** snapshots, **AOF** log), replication, Sentinel and Cluster. Know the durability trade-offs before trusting it with data you cannot rebuild.

## What Redis is and is not

Redis (REmote DIctionary Server) keeps the whole dataset in memory and talks a simple text protocol (RESP) over TCP. Clients send commands such as `SET`, `INCR`, `ZADD`; the server executes them and replies.

It is commonly used as:

- a **cache** in front of a database ([Caching Strategies](/chapters/caching-strategies)),
- a **session store**,
- a **rate limiter** ([Rate Limiting](/chapters/rate-limiting)),
- a **leaderboard** and counter service,
- a lightweight **queue** or **stream** processor,
- a **pub/sub** broker ([Pub/Sub Pattern](/chapters/pub-sub-pattern)),
- a building block for **distributed locks** ([Distributed Locking](/chapters/distributed-locking)).

It is not a replacement for a relational database: no joins, limited query model (you access by key), data must fit in RAM (cost), and durability is configurable but weaker than a transactional database by default.

## Why it is fast

```mermaid
flowchart LR
    C1[Client 1] --> EL
    C2[Client 2] --> EL
    C3[Client N] --> EL
    subgraph Redis server
        EL[Event loop: epoll/kqueue multiplexing] --> Q[Command queue]
        Q --> X[Single thread executes commands one at a time]
        X --> M[(In-memory data structures)]
    end
    X -. optional .-> IO[I/O threads for socket reads and writes]
    X -. fork or background .-> P[Persistence: RDB snapshot / AOF fsync]
```
*Figure: one event loop executes commands serially. That is why commands are atomic and why one slow command stalls all clients.*

1. **In memory**: no disk seek on the read path.
2. **Efficient structures**: hash tables, skip lists, compact encodings (listpack, intset) for small collections.
3. **Event loop, no locking**: one thread executes commands, so no mutex contention or context switches.
4. **Simple protocol**, **pipelining** (send many commands without waiting) and, since Redis 6, optional **I/O threads** for network reads/writes. Command execution stays single-threaded.

Consequence: Redis scales **up** by memory and a single core's speed per shard, and **out** by sharding (Cluster). Network round trip, not CPU, is usually the cost, so batch with pipelines.

## Data structures and when to use them

### Strings

The base type: binary-safe bytes, up to 512 MB. Used for cached JSON, tokens, counters.

```
SET user:42:name "Ada" EX 300       # with TTL
GET user:42:name
INCR page:views                      # atomic counter
INCRBY cart:42:total 1999
SET lock:order:7 token NX PX 10000   # set only if not exists, with expiry (lock primitive)
MSET a 1 b 2                         # multi-set
```

`INCR` is atomic, so concurrent increments never lose updates, which is why Redis is popular for counters.

### Hashes

A map of field to value under one key; ideal for objects, because you can read or update one field without rewriting the blob.

```
HSET user:42 name Ada plan pro logins 0
HGET user:42 plan
HINCRBY user:42 logins 1
HGETALL user:42
```

Small hashes use a compact encoding and are very memory-efficient: many small hashes beat many separate string keys. Note: you can set a TTL on the whole key; per-field expiry exists only in Redis 7.4+ (`HEXPIRE`).

### Lists

A linked list of strings (quicklist). O(1) push/pop at both ends.

```
LPUSH queue:emails job1
RPOP queue:emails
BRPOP queue:emails 5      # blocking pop, up to 5 s: a simple work queue
LRANGE timeline:42 0 49   # latest 50
LTRIM timeline:42 0 999   # cap length
```

Good for simple queues and capped "latest N" feeds. For reliable processing with acknowledgements and consumer groups use **Streams** (or a real broker, see [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs)). A plain `RPOP` loses the job if the worker crashes after popping.

### Sets

Unordered unique members, with O(1) add/remove/membership and set algebra.

```
SADD post:9:likers 42 77
SISMEMBER post:9:likers 42
SCARD post:9:likers
SINTER user:1:friends user:2:friends   # mutual friends
```

Use for tags, unique visitors, relationships. Beware `SMEMBERS` and `SINTER` on huge sets: O(N) and blocking. Prefer `SSCAN`.

### Sorted sets (ZSET)

Unique members each with a numeric **score**, kept ordered (skip list + hash). Lookups by member and by rank/score range are O(log N).

```
ZADD leaderboard 1500 ada 1320 bob
ZINCRBY leaderboard 25 bob
ZREVRANGE leaderboard 0 9 WITHSCORES   # top 10
ZRANK leaderboard ada
ZRANGEBYSCORE events 1700000000 1700000600
```

The workhorse for leaderboards, priority queues, **sliding-window rate limiters** (score = timestamp), delayed jobs (score = run-at time), and time-ordered indexes.

### Streams

An append-only log with IDs (`1700000000000-0`), **consumer groups**, per-consumer pending lists and acknowledgements (`XADD`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM`). Kafka-like semantics at small scale: replay, multiple consumer groups, at-least-once delivery. Cap with `MAXLEN`.

### Other structures

| Type | Use |
|------|-----|
| **Bitmap** (`SETBIT`, `BITCOUNT`) | Daily active flags per user id: 1 bit per user. |
| **HyperLogLog** (`PFADD`, `PFCOUNT`) | Approximate distinct count in ~12 KB with ~0.81% error, regardless of cardinality. |
| **Geo** (`GEOADD`, `GEOSEARCH`) | Nearby-point queries (built on sorted sets). |
| **Pub/Sub** (`PUBLISH`, `SUBSCRIBE`) | Fire-and-forget messaging; no persistence, messages are lost for disconnected subscribers. |
| **JSON, Search, TimeSeries, Bloom** | Redis Stack / modules for document, full-text, time-series and probabilistic filters. |

### Choosing a structure

| Need | Structure | Why |
|------|-----------|-----|
| Cache a rendered page or JSON blob | String | Single get/set, TTL |
| Store an object with partial updates | Hash | Per-field read/write |
| Atomic counter | String + `INCR` | Atomic, O(1) |
| Unique visitors (exact) | Set | Membership, `SCARD` |
| Unique visitors (approximate, huge) | HyperLogLog | 12 KB constant |
| Top-N leaderboard | Sorted set | Ordered by score |
| Work queue, simple | List with `BRPOP` | Cheap; no acks |
| Work queue, reliable | Stream + consumer group | Acks, redelivery |
| Sliding-window rate limit | Sorted set (timestamps) or Lua | Range delete + count |
| Session | Hash or string with TTL | Expiry |

## Keys, naming and TTLs

Use a consistent scheme: `service:entity:id:field`, e.g. `shop:cart:42`. Keep keys short enough but readable; millions of keys pay for the key bytes too. Every cache key should have a TTL.

```
EXPIRE key 60        TTL key         PERSIST key
SET key v EX 60      # set and expire atomically
```

Expiry is **lazy** (checked on access) plus **active** (a background sampler removes expired keys), so expired keys may linger briefly in memory. `SET` on an existing key clears its TTL unless you use `KEEPTTL`. See [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl) and, for what happens when memory is full, [Eviction Policies](/chapters/eviction-policies).

Never use `KEYS pattern` in production (O(N), blocks). Use `SCAN` with a cursor, which returns batches and may return a key more than once.

## Atomicity: transactions, Lua and pipelines

Because execution is single-threaded, each command is atomic. Multi-step logic needs more:

- **Pipelining**: send many commands in one round trip. Faster, but **not atomic**; other clients' commands can interleave.
- **`MULTI` / `EXEC`**: queue commands and execute them back-to-back without interleaving. There is **no rollback**: a command that fails at runtime does not undo earlier ones (syntax errors abort the whole transaction).
- **`WATCH`**: optimistic locking; `EXEC` fails if a watched key changed (compare [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking)).
- **Lua scripts / functions** (`EVAL`, `FUNCTION`): run atomically on the server; the standard way to implement read-modify-write logic such as rate limiters and safe lock release.

```js
// Token-bucket-ish fixed window limiter with an atomic Lua script (node-redis)
const script = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return c`;
async function allow(userId, limit = 100, windowMs = 60_000) {
  const count = await redis.eval(script, { keys: [`rl:${userId}`], arguments: [String(windowMs)] });
  return count <= limit;
}
```

Why the script? `INCR` then `PEXPIRE` as two commands could crash between them and leave a counter that never expires. A script makes them one atomic step.

```js
// Safe lock release: only delete if the token is still mine
const unlock = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;
```

## Persistence

Redis can lose data on restart unless configured otherwise.

```mermaid
flowchart TD
    W[Write command] --> M[(Memory)]
    M -->|RDB: fork + snapshot every N seconds / M changes| R[dump.rdb file]
    W -->|AOF: append each write| A[appendonly.aof]
    A -->|fsync policy| D[(Disk)]
    R --> RS[Restart: load RDB or replay AOF]
    D --> RS
```
*Figure: the two persistence mechanisms. Use both for the best durability, or neither for a pure cache.*

| Mode | How | Durability | Cost |
|------|-----|------------|------|
| None | Memory only | Everything lost on restart | Fastest; right for pure caches |
| **RDB** | Periodic point-in-time snapshot via `fork()` (copy-on-write) | Lose everything since the last snapshot (minutes) | Compact, fast restart; fork can stall on huge datasets |
| **AOF** | Append every write to a log; `appendfsync always / everysec / no` | `everysec` loses up to ~1 s; `always` is safest but slow | Larger files, rewritten in the background |
| RDB + AOF | Both; AOF used at restart | Best | More I/O |

Even `appendfsync always` does not make Redis a fully ACID database; writes are acknowledged by one node, and replicas are asynchronous.

## Replication, Sentinel, Cluster

```mermaid
flowchart LR
    App --> P[(Primary)]
    P -->|async replication| R1[(Replica 1)]
    P -->|async replication| R2[(Replica 2)]
    S1[Sentinel] -. monitor / failover .-> P
    S2[Sentinel] -. monitor .-> R1
    S3[Sentinel] -. monitor .-> R2
```
*Figure: primary with replicas, supervised by Sentinels that detect failure and promote a replica.*

- **Replication**: one primary, many replicas, **asynchronous**. A failover can lose the last acknowledged writes (`WAIT` can reduce but not eliminate that). Reading from replicas gives stale reads ([Replication](/chapters/replication)).
- **Sentinel**: monitors, elects a new primary by quorum, and tells clients where it is. High availability without sharding.
- **Cluster**: shards the keyspace into **16384 hash slots** (`CRC16(key) mod 16384`) spread over nodes, each with replicas. Multi-key commands must touch keys in the same slot; force this with hash tags: `{user:42}:cart` and `{user:42}:profile` share a slot. Details in [Distributed Caching](/chapters/distributed-caching) and [Sharding & Partitioning](/chapters/sharding-partitioning).
- Managed offerings (AWS ElastiCache, Azure Cache, Upstash, Redis Cloud) handle this for you. Note the licensing history: Redis moved from BSD to source-available licensing in 2024 and added AGPL as an option again in Redis 8; the open-source fork **Valkey** (Linux Foundation) is the drop-in alternative used by AWS and others.

## Using Redis from Node.js

```js
import { createClient } from 'redis';
const redis = createClient({ url: process.env.REDIS_URL });
redis.on('error', (e) => console.error('redis', e)); // required: unhandled error events crash the process
await redis.connect();

await redis.set('greeting', 'hello', { EX: 60 });
console.log(await redis.get('greeting'));

// pipeline: one round trip
const [a, b] = await redis.multi().incr('hits').expire('hits', 60).exec();
```

Practices: one shared client (connections are expensive), set command and connect timeouts, bounded reconnect with backoff, handle `null` replies, and use `ioredis` or `node-redis` consistently across the team. `BLPOP`/`SUBSCRIBE` need dedicated connections because they occupy the connection.

## Real-world examples

- **Twitter** kept home timelines as Redis lists per user, fanned out on write.
- **GitHub, Stack Overflow, Pinterest**: Redis for caching, queues (Resque/Sidekiq store jobs in Redis lists) and counters.
- **Leaderboards** in games: one sorted set, `ZINCRBY` per score and `ZREVRANGE` for the top N.
- **API gateways and rate limiters** (Stripe-like) use Lua scripts over counters and sorted sets.
- **Session stores** for web apps: `sess:<id>` with a sliding TTL ([Session vs JWT Authentication](/chapters/session-vs-jwt)).
- **Uniqueness at scale**: HyperLogLog for unique visitors per day across millions of pages.

## Trade-offs

- **Speed vs capacity and cost**: RAM is 10-100x pricier per GB than disk; keep only the hot set and use compact encodings.
- **Simplicity vs durability**: no persistence is fastest but loses everything on restart; AOF `always` is safest and much slower.
- **Single thread vs hot commands**: no locking, atomic commands, but one `O(N)` command or big value delays every client.
- **Async replication vs consistency**: replicas are cheap read capacity but stale and may lose acknowledged writes on failover (see [CAP Theorem](/chapters/cap-theorem)).
- **Cluster vs simplicity**: scale beyond one node costs multi-key limitations and resharding complexity.
- **Redis vs other tools**: for an exact, durable queue use a broker; for complex queries use a database; Redis shines at small, hot, structured data with atomic operations. See [Redis vs Memcached](/chapters/redis-vs-memcached).

## Common pitfalls

- **`KEYS *`, `SMEMBERS` on million-member sets, `FLUSHALL`** and long Lua scripts blocking the server. Use `SCAN` family, `UNLINK`.
- **No `maxmemory` / wrong policy** on a cache instance (see [Eviction Policies](/chapters/eviction-policies)).
- **Big keys and hot keys**: a 100 MB hash or one key taking most traffic bottlenecks a shard ([Hot Keys](/chapters/hot-keys)).
- **Treating pipelines or `MULTI` as transactions with rollback.**
- **Relying on Pub/Sub for reliable messaging** (it is at-most-once).
- **Lock without token or TTL** (`SET NX` with no expiry deadlocks on a crash; `DEL` without checking the token releases someone else's lock).
- **Unhandled client `error` event or no timeouts** so a Redis blip hangs or crashes the Node process.
- **Cross-slot operations in Cluster** (`CROSSSLOT` errors); design keys with hash tags.
- **Exposed to the internet without auth/TLS**: Redis has been the target of countless attacks; bind to private interfaces, require ACL users, enable TLS.
- **Persistence surprises**: snapshots via `fork()` can double memory use under write load; leave headroom.

## Interview questions

### Q: Why is Redis so fast if it is single-threaded?

Data is in RAM, the structures are efficient, the protocol is simple, I/O is multiplexed by an event loop so one thread handles thousands of connections, and executing commands serially removes lock contention and context switches. The bottleneck is usually the network, not the CPU. Newer versions add I/O threads for sockets, but command execution is still single-threaded, which also makes every command atomic.

### Q: Which Redis data structure would you use for a leaderboard, and why?

A sorted set: `ZADD`/`ZINCRBY` update scores in O(log N), `ZREVRANGE 0 9` returns the top ten, `ZRANK` gives a user's position. A relational `ORDER BY score LIMIT` would sort or scan on every request.

### Q: How would you implement a rate limiter with Redis?

Fixed window: `INCR rl:{user}:{window}` and `EXPIRE` on the first hit, done atomically in a Lua script. Sliding window log: a sorted set of request timestamps; remove entries older than the window (`ZREMRANGEBYSCORE`), add the new one, `ZCARD` to count. Token bucket: store tokens and last refill time in a hash and update in a Lua script. Scripts are needed so read-modify-write is atomic across many app servers. See [Rate Limiting](/chapters/rate-limiting).

### Q: RDB vs AOF?

RDB is a periodic compact snapshot (fast restarts, small files, but you lose writes since the last snapshot and `fork` can pause on large heaps). AOF logs every write (with `everysec`, lose about a second; `always`, almost nothing, slower) and is rewritten to stay small. Many deployments enable both. A pure cache can disable persistence.

### Q: Is Redis durable? Can it lose acknowledged writes?

Yes, it can: with `everysec` fsync a crash loses up to about a second; replication is asynchronous so a failover can lose writes the old primary acknowledged; with no persistence a restart loses everything. Treat it as a cache or derived store unless you have designed for these gaps.

### Q: How does Redis Cluster distribute keys? What are hash tags?

The keyspace is divided into 16384 slots by `CRC16(key) mod 16384`, each owned by a primary node. Clients cache the slot map and follow `MOVED`/`ASK` redirects while slots migrate. Multi-key operations must be in one slot; a hash tag, the substring in `{}`, is the only part hashed, so `{user:42}:cart` and `{user:42}:orders` colocate. It is slot-based hashing rather than classic [consistent hashing](/chapters/consistent-hashing), which makes resharding explicit.

### Q: Pipeline vs MULTI/EXEC vs Lua?

A pipeline batches commands to save round trips with no atomicity. `MULTI/EXEC` runs queued commands without interleaving but cannot branch on intermediate results and does not roll back. Lua runs arbitrary logic atomically on the server and can branch on reads, which is why it is used for limiters and safe lock release.

### Q: Pub/Sub or Streams for messaging?

Pub/Sub is fire-and-forget: no storage, no acks, offline subscribers miss messages. Streams persist entries, support consumer groups, acknowledgements and replay, so they suit reliable processing. For large-scale durable messaging use Kafka or a broker.

## Further reading

- Redis documentation: "Data types", "Persistence", "Replication", "Redis Cluster specification", "Transactions", "Scripting with Lua".
- Salvatore Sanfilippo (antirez), "Redis persistence demystified" and "Distributed locks with Redis" discussions (including Martin Kleppmann's critique of Redlock).
- Josiah Carlson, *Redis in Action*.
- Redis University (free courses: RU101, RU102JS for Node.js).
- Valkey project documentation (valkey.io).

## Hands-on practice

Use Redis as a real cache, queue and counter from `redis-cli`, then observe expiry and memory behavior. This exercises the core idea of the chapter: Redis data structures (strings, hashes, lists, sorted sets) and TTLs are chosen per use case.

### Setup

Docker and Node.js 24. Run `docker run -d --name redis -p 6379:6379 redis:7`, then open a shell with `docker exec -it redis redis-cli`.

### Steps

1. Cache a value with `SET user:1 '{"name":"Ada"}' EX 10` and watch `TTL user:1` count down; confirm `GET user:1` returns nil after expiry.
2. Build a counter with `INCR hits:home` and show it is atomic by running `redis-cli INCR hits:home` from two terminals in a loop.
3. Store a user as a hash (`HSET user:2 name Ada plan pro`) and read one field with `HGET`.
4. Build a leaderboard with `ZADD board 120 ada 90 bob`, then `ZREVRANGE board 0 2 WITHSCORES`.
5. Build a simple queue with `LPUSH jobs a b c` and `BRPOP jobs 0` from a second terminal.
6. Run `INFO memory` and `CONFIG SET maxmemory 2mb`, then fill keys with a loop until `INFO stats` shows `evicted_keys` or errors appear (set `maxmemory-policy allkeys-lru` first).

### Done when

- [ ] A key with `EX 10` disappears after 10 seconds and `TTL` returns `-2`.
- [ ] Two concurrent `INCR` loops of 1000 each end at exactly 2000.
- [ ] The sorted set returns members in descending score order.
- [ ] You can explain why the queue used `BRPOP` instead of polling.

### Stretch

- Use `SCAN 0 MATCH user:* COUNT 100` instead of `KEYS` and explain why.
- Persist with `appendonly yes`, restart the container, and check the data survived.
