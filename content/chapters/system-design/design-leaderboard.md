---
title: Design Leaderboard / Top-K
slug: design-leaderboard
category: system-design
order: 17
must: false
xp: 10
summary: "Design a real-time leaderboard and top-K service: Redis sorted sets, ranking queries, sharding, time windows and approximate top-K with sketches."
readingMinutes: 13
exercises: []
---

## TL;DR

- A leaderboard needs four operations fast: **update a score**, **get the top N**, **get a user's rank**, and **get the users around a given user**. A database `ORDER BY score DESC` with `COUNT(*)` for rank does not scale to millions of users updated constantly.
- The standard answer is a **Redis sorted set** (`ZADD`, `ZREVRANGE`, `ZREVRANK`): a skip list plus hash table giving O(log n) update and rank, O(log n + k) range.
- When one sorted set no longer fits or is too hot, **shard** it and merge: a global top-N is the merge of each shard's top-N, but an *exact* global rank needs cross-shard counting (or score-bucket tricks).
- Time-windowed boards (daily, weekly) are separate keys that **expire**; durable truth lives in a database or event log so boards can be rebuilt.
- "Top-K" of unbounded streams (most viewed videos, trending hashtags) uses **heaps, Count-Min Sketch and Space-Saving**: approximate counts in tiny memory.

## 1. Requirements

Two related problems share this chapter. The **game leaderboard** (exact rank of every player, updates on every match) and **top-K heavy hitters** (the most frequent items in a firehose, approximate is acceptable). Clarify which one the interviewer wants; start with the first, then extend. Structure the answer along the [System Design Interview Framework](/chapters/system-design-interview-framework).

**Functional**
- Submit or increment a player's score.
- Get the **top N** players (usually N = 10-100) with scores.
- Get a player's **rank** and score.
- Get a player's **neighbors** (the 5 above and 5 below).
- Boards per scope: global, per region, friends-only, and per time window (daily, weekly, season).

**Non-functional**
- Reads and writes in a few milliseconds; the top-N page is read constantly.
- Near-real-time: a score is reflected within about a second.
- Highly available; some staleness acceptable for the top list, less for "my rank".
- Scales to tens of millions of players, thousands of updates per second.
- Ties broken deterministically (earliest to reach the score ranks higher).

## 2. Estimates

Method in [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

- 50 M monthly players, 5 M DAU. Each plays 10 matches/day: 50 M updates/day, about 600/s average, **~3,000/s peak**.
- Reads: leaderboard views, say 5x writes, so about 15,000/s peak. Reading the same top 100 over and over, so very cacheable.
- Memory: a sorted set entry is the member (an 8-byte ID or short string) plus a score plus skip-list pointers: about 50-100 bytes in Redis. 50 M entries x 100 B = **5 GB**: fits one big Redis instance, and certainly one shard group. Even 500 M players is only 50 GB.

So this problem is rarely about raw capacity; it is about **the right data structure**, correctness of ranks under concurrency, and operating windows and shards.

## 3. API

```
POST /v1/leaderboards/{board}/scores     { "userId": "u42", "delta": 150 }        // or {"score": 9800}
GET  /v1/leaderboards/{board}/top?n=10
GET  /v1/leaderboards/{board}/users/{userId}              -> { "rank": 4321, "score": 9800 }
GET  /v1/leaderboards/{board}/users/{userId}/around?k=5
```

Scores are best written by **trusted servers** (the game server), never by the client, or the board will be full of cheaters. Make updates idempotent by event ID ([Idempotency](/chapters/idempotency)): if a match-result event is delivered twice, the score must not double-count. See [REST API Design](/chapters/rest-api-design).

## 4. Data model

- **Source of truth**: a relational or key-value table `scores(user_id, board, score, updated_at)` or an append-only event log of score changes. Boards are derived from it and can be rebuilt after a failure.
- **Serving structure**: one Redis sorted set per board (`lb:global`, `lb:2026-12-09`, `lb:region:IN`). Member = user ID, score = the numeric score.

Why not just the database? For rank you need `SELECT COUNT(*) FROM scores WHERE score > :mine`: with an index that is an O(n)-ish range count, and sorting or counting millions of rows for each "my rank" request under constant updates is the failure mode. A [B-tree index](/chapters/indexing) can answer the top N quickly but a rank is costly. A sorted set computes rank in O(log n) because the skip list stores span lengths.

## 5. High-level design

```mermaid
flowchart LR
    Game[Game server<br/>trusted writer] --> Q[[Score events<br/>Kafka]]
    Q --> W[Score updater<br/>idempotent consumer]
    W --> DB[(Scores DB<br/>source of truth)]
    W --> R[(Redis sorted sets<br/>per board)]
    C[Client] --> API[Leaderboard API]
    API --> Cache[(Top-N cache<br/>TTL 1-5 s)]
    Cache --> R
    API --> R
    DB -. rebuild .-> R
```
*Figure: scores enter as events, update both the durable store and the Redis sorted set; reads hit a short-TTL cache for the hot top list and Redis directly for personal rank.*

Update path: game server emits an event, a consumer applies it to the DB and `ZADD`/`ZINCRBY`s Redis ([Redis Basics](/chapters/redis-basics)). Read path: top-N from cache (the same data for everyone), personal rank and neighbors straight from Redis. Using a queue smooths write bursts and gives replay, see [Message Queues and Kafka Basics](/chapters/message-queues-kafka-basics) and [Delivery Guarantees and Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

## 6. Deep dives

### 6.1 Redis sorted sets

```js
// Using ioredis
const Redis = require("ioredis");
const redis = new Redis();
const key = "lb:global";

await redis.zincrby(key, 150, "u42");                    // add 150 points (atomic)
await redis.zadd(key, "GT", 9800, "u42");                 // set only if greater (best-score boards)
const top = await redis.zrevrange(key, 0, 9, "WITHSCORES"); // top 10, highest first
const rank0 = await redis.zrevrank(key, "u42");           // 0-based rank, null if absent
const around = await redis.zrevrange(key, Math.max(0, rank0 - 5), rank0 + 5, "WITHSCORES");
```

Complexities (n members, k returned): `ZADD`/`ZINCRBY` O(log n), `ZREVRANK` O(log n), `ZREVRANGE` O(log n + k). Each command is atomic, and Redis executes commands on a single thread, so concurrent increments do not race. A **sorted set is a skip list plus a hash table**: the hash gives O(1) member-to-score lookup, the skip list gives ordered traversal and rank. Redis stores ranks as 0-based; display `rank + 1`.

**Ties**: sorted sets order equal scores lexicographically by member, which is arbitrary for users. To rank "who reached it first" higher, encode time in the score: `score = points * 2^k + (MAX_TS - ts)` as long as the result stays an exactly representable double (53 bits of integer precision). For example, with points up to 10^9 (30 bits) you have 23 bits left for a coarse timestamp; otherwise keep tie-break data in the DB and accept lexicographic ties on the board.

### 6.2 Time windows

Daily/weekly boards: one sorted set per window, named by period (`lb:daily:2026-12-09`), updated alongside the global set. Set an `EXPIRE` of a few days when it is created so old boards disappear without cleanup jobs. A "last 7 days" rolling board can be built by `ZUNIONSTORE` of seven daily sets (cost proportional to total size, so compute it periodically, not per request). Windows also naturally cap memory.

### 6.3 Persistence and recovery

Redis persistence (AOF or RDB) is not a substitute for a source of truth, because failover with asynchronous replication can lose the last writes. Keep scores in the DB or an event log, and be able to **rebuild a board** from it (`ZADD` in bulk through a pipeline; 50 M entries in minutes). Use a replica for failover ([Replication](/chapters/replication), [Fault Tolerance and Failover](/chapters/fault-tolerance-failover)). Because the update consumer is idempotent and events are replayable, a rebuild plus replay from the last offset closes the gap.

### 6.4 Sharding when one node is not enough

When the set is too big or too hot:

- **Shard by user ID** (hash): updates spread evenly. Top-N is the **merge** of each shard's top-N (take the top N from every shard, merge-sort, keep N), which is exact. A user's **exact global rank** needs the count of users with a higher score across *all* shards: sum of `ZCOUNT shard (score +inf` over shards, a scatter-gather that costs one call per shard.
- **Shard by score range**: shard 1 holds scores 0-999, shard 2 holds 1,000-9,999, and so on. Rank = (number of users in higher-range shards, cheap to keep as counters) + (rank inside own shard). Top-N is read from the top shard(s). The problem: skew (most players cluster in low scores) and users moving between shards when their scores change, handled with a delete-and-insert across shards.
- **Approximate ranks for the long tail**: nobody cares whether they are 4,382,101st or 4,382,115th. Show exact ranks for the top 1,000 and a percentile ("top 12%") otherwise, computed from score-bucket histograms (counts of users per score bucket, with a prefix sum). This gives O(buckets) rank with a trivially cheap structure.

See [Sharding and Partitioning](/chapters/sharding-partitioning) and [Consistent Hashing](/chapters/consistent-hashing).

### 6.5 The read path and caching

The global top 100 is the same for everyone and viewed constantly, so compute it once per second and cache it (in-process or a shared cache with 1-5 s TTL); the Redis load becomes independent of viewer count. Personal rank is per user and cheap (O(log n)); skip caching. See [Caching Strategies](/chapters/caching-strategies) and [Cache Stampede](/chapters/cache-stampede) (many viewers hitting an expired top-N key at once).

If the update rate is extreme, **batch** updates: aggregate increments for a user in memory for a second and send one `ZINCRBY`. For push updates ("you moved up to rank 3") use [WebSockets](/chapters/websockets-real-time) or [SSE](/chapters/server-sent-events), published only for users in a visible region.

### 6.6 Top-K over a stream (heavy hitters)

A different problem: "top 10 most-watched videos in the last hour" from billions of events, where one counter per item is too large or the set of items is open-ended.

- **Exact**: per-item counters in a hash map plus a **min-heap of size K** ([Heap Basics and Top-K](/chapters/heap-basics-top-k)). Each update is O(log K). Fine when distinct items fit in memory.
- **Approximate**: a **Count-Min Sketch** (a small d x w matrix of counters; increment one cell per row chosen by d hash functions; estimate = minimum across rows). It never underestimates and overestimates by a bounded error with high probability. Combine with a min-heap of K candidates: update the sketch, estimate the item's count, and keep it in the heap if it beats the smallest. **Space-Saving** (Metwally et al.) keeps only K counters directly and evicts the smallest, with guaranteed error bounds.
- **Distributed**: each node computes a local top-K (or sketch) over its partition; a central aggregator merges. Sketches merge by cell-wise addition, which is why they suit distributed counting. Partition by item key so each item is counted in one place, then merge top lists ([Stream Processing](/chapters/stream-processing)).
- **Windows**: tumbling or sliding windows with per-minute buckets, summed over the last 60, in a stream processor (Flink, Kafka Streams).

```js
// Count-Min Sketch + tiny top-K (illustrative)
const crypto = require("node:crypto");
class CMS {
  constructor(w = 2000, d = 5) { this.w = w; this.d = d; this.t = Array.from({ length: d }, () => new Uint32Array(w)); }
  _idx(item, row) { return crypto.createHash("md5").update(row + ":" + item).digest().readUInt32BE(0) % this.w; }
  add(item, c = 1) { for (let r = 0; r < this.d; r++) this.t[r][this._idx(item, r)] += c; }
  est(item) { let m = Infinity; for (let r = 0; r < this.d; r++) m = Math.min(m, this.t[r][this._idx(item, r)]); return m; }
}
const cms = new CMS();
["a", "b", "a", "c", "a", "b"].forEach((x) => cms.add(x));
console.log(cms.est("a"), cms.est("b"), cms.est("z")); // 3 2 0 (estimates never undercount)
```

## 7. Scaling and bottlenecks

- **One hot board**: all players on one key means one Redis shard takes all writes; at 3,000-50,000 updates/s this is still fine for a single instance, but beyond that use sharding by user with scatter-gather, batching, and score-range shards for the top tail.
- **Memory**: windowed boards with TTL; compact members (integer IDs, not long strings).
- **Large `ZREVRANGE`**: bound `N` (cap page size) and paginate by rank.
- **Failover correctness**: rebuild from the durable source; never trust Redis as the only copy.
- **Anti-cheat**: server-authoritative scores, rate limits on score events ([Rate Limiting](/chapters/rate-limiting)), anomaly detection, and a manual removal path (`ZREM`) with an audit trail.
- **Friends-only boards**: the set of friends is small (hundreds), so compute on read: fetch scores of friend IDs (`ZMSCORE`) and sort in the app, instead of maintaining a board per user.
- **Observability**: update lag (event time vs applied), p99 of rank queries, cache hit ratio ([Logging, Metrics and Tracing](/chapters/logging-metrics-tracing)).

## Real-world examples

- **Gaming** (Xbox Live, Steam, mobile games): a sorted set per season/mode in Redis, a database as record, and batch jobs for end-of-season rewards.
- **Twitter/X trends** and **YouTube trending**: heavy-hitter detection with approximate counting over time windows plus anomaly/velocity scoring rather than raw count.
- **Stack Overflow, Reddit and Hacker News**: "hot" ranking is a score formula (votes and age decay) recomputed periodically, a time-decayed variant of the same top-K idea.
- **Redis** documentation itself lists leaderboards as the canonical sorted-set use case.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Ranking store | Redis sorted set: O(log n) rank and range, memory-bound | SQL `ORDER BY` / `COUNT`: durable and simple, too slow at scale |
| Rank exactness | Exact for all: scatter-gather or big single node | Exact for top-K, percentile for the rest: cheap, less precise |
| Shard key | User hash: even writes, rank is scatter-gather | Score range: cheap rank, skew and user migration |
| Top-K counting | Exact map + heap: precise, memory per distinct item | Count-Min Sketch / Space-Saving: bounded memory, approximate |
| Freshness | Real-time per update: fresh, higher load | Cached top-N (1-5 s): negligible load, slightly stale |
| Windows | Separate keys with TTL: simple and bounded | Single key plus decay: one structure, complex scoring |

## Common pitfalls

- Computing rank with `COUNT(*)` on a hot relational table.
- Treating Redis as the sole source of truth, then losing recent scores on failover.
- Letting clients submit scores, or processing the same match event twice (non-idempotent updates).
- Floating-point scores: very large combined scores (points plus time) lose precision beyond 2^53, silently merging distinct ranks.
- Forgetting ties; with equal scores Redis orders by member lexicographically.
- Unbounded `ZREVRANGE 0 -1` calls that return millions of entries and block the single Redis thread.
- Creating a new sorted set per window with no TTL, leaking memory.
- Claiming exact global top-K from per-shard top-K without taking **the top K from each shard** (the global k-th may be any shard's k-th).

## Interview questions

### Q: Why a sorted set and not a SQL table with an index?

The index gives the top N fast, but a user's rank needs a count of higher scores, O(n) over the index range, and every score change touches the index. A sorted set keeps skip-list span counts, so rank, update and range are O(log n) and in memory. The database remains the durable source of truth.

### Q: How do you get a user's rank and the players around them?

`ZREVRANK key user` returns the 0-based rank; then `ZREVRANGE key rank-5 rank+5 WITHSCORES` returns the neighbors. Both O(log n) plus the size of the page. Clamp the lower bound at 0.

### Q: One Redis instance is not enough. What do you do?

First check whether it is really needed: 100 M entries is about 10 GB. If so, shard by user hash and merge: the global top-N is the merge of each shard's top-N; exact rank is the sum of `ZCOUNT` of higher scores across shards. To avoid scatter-gather, shard by score range and keep per-shard counts, accepting skew. For the long tail, return a percentile instead of an exact rank.

### Q: How do you implement a daily and a weekly leaderboard?

A sorted set per window (`lb:daily:<date>`, `lb:weekly:<isoWeek>`) updated together with the all-time set, each with an `EXPIRE`. On rollover a new key simply starts empty. A rolling 7-day board can be a periodic `ZUNIONSTORE` of the daily sets.

### Q: How do you break ties fairly?

Encode a tie-breaker into the score (for example points multiplied by a power of two plus an inverted timestamp, keeping it under 2^53), or use lexicographic ordering with a composite member, or store tie-break data separately and sort the few tied entries in the application.

### Q: How would you compute the most-viewed items over the last hour from a huge stream?

Partition the stream by item, keep per-minute counts in a stream processor (exact with a hash map if distinct items fit, otherwise a Count-Min Sketch), maintain a min-heap of size K per node, and merge node top-Ks centrally on a schedule. A sliding window sums the last 60 minute buckets.

### Q: What does a Count-Min Sketch guarantee?

Estimates never undercount; with width `w = ceil(e / epsilon)` and depth `d = ceil(ln(1 / delta))`, the overcount is at most `epsilon * N` (N is the total count) with probability at least `1 - delta`. Sketches from different nodes merge by adding cells.

### Q: How do you stop a burst of simultaneous top-100 reads from overloading Redis?

Cache the rendered top list with a TTL of a second or two and use single-flight or request coalescing so only one request refreshes it. The load then does not scale with viewers.

## Further reading

- Redis documentation, "Sorted sets" and the `ZADD`, `ZRANK`, `ZUNIONSTORE` command pages.
- Cormode and Muthukrishnan, "An Improved Data Stream Summary: The Count-Min Sketch and its Applications" (2005).
- Metwally, Agrawal and El Abbadi, "Efficient Computation of Frequent and Top-k Elements in Data Streams" (Space-Saving, 2005).
- William Pugh, "Skip Lists: A Probabilistic Alternative to Balanced Trees" (1990).
- Alex Xu, *System Design Interview Vol. 2*, chapter "Real-time Gaming Leaderboard".

## Hands-on practice

Build a real-time leaderboard with Redis sorted sets: record scores, fetch the top 10 and a player's rank with neighbors. It exercises the chapter's choice of a sorted set over SQL `ORDER BY` for rank queries.

### Setup

```bash
docker run -d --name sd-redis -p 6380:6379 redis:7
mkdir sd-lab && cd sd-lab && npm init -y && npm install redis
```

Node.js 24 is assumed.

### Steps

1. Connect with `createClient({ url: 'redis://localhost:6380' })` from the `redis` package.
2. Seed 100000 players with `ZADD board score player:<i>` using a pipeline or `multi()` in batches of 1000, using random scores.
3. Implement `top(n)` with `ZRANGE board 0 n-1 REV WITHSCORES` and `rank(player)` with `ZREVRANK` (convert to 1-based).
4. Implement `around(player, k)`: get the rank, then `ZRANGE board r-k r+k REV WITHSCORES`, clamping at 0.
5. Implement `addScore(player, delta)` with `ZINCRBY` and time 10000 updates and 10000 rank lookups; print ops/sec.
6. For comparison, create the same data in a Postgres table or a sorted JS array and time rank lookups; write down the difference and why it exists.
7. Add a weekly board: key `board:2026-W50` with `EXPIRE`, and sketch in `design.md` how you would shard by score range or player id for 100M players.

### Done when

- [ ] `top(10)` is sorted descending and ties are deterministic (document how you break them).
- [ ] `rank` and `around` agree with a brute-force sort of the same data.
- [ ] You measured ops/sec for update and rank, and the numbers are in `design.md`.
- [ ] `design.md` includes memory per member (check `MEMORY USAGE board`) and a scaling plan.

### Stretch

- Break ties by earliest achievement by encoding the timestamp into the score fraction.
- Add a friends-only board using `ZINTERSTORE`.
