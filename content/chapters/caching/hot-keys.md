---
title: Hot Keys
slug: hot-keys
category: caching
order: 9
must: false
xp: 10
summary: One key that receives a disproportionate share of traffic can overload a single cache or database node; detect it, then replicate, split or locally cache it.
readingMinutes: 11
exercises: []
---

## TL;DR

- A **hot key** is a key (a celebrity profile, a viral post, a flash-sale item, a global counter) that gets far more traffic than average. Real access patterns are skewed, roughly Zipfian, so some hot keys always exist.
- Sharding spreads *keys* evenly, not *requests*. A key lives on exactly one shard, so one hot key means one overloaded node while the rest of the cluster idles. Adding nodes does not help.
- Fix the read side by **making more copies**: a small in-process (L1) cache, replicas, or key replication under suffixed names (`item:7#0..#N`).
- Fix the write side (hot counters, hot rows) by **splitting the key** into sub-keys and aggregating, or by batching.
- First **detect** it: per-key metrics, `redis-cli --hotkeys` (needs an LFU policy), proxy sampling, client-side counters.

## Why hot keys break sharding

In a [sharded or distributed cache](/chapters/distributed-caching), a hash of the key picks the node (see [Consistent Hashing](/chapters/consistent-hashing)). That balances the *number of keys* per node. It says nothing about the *request rate* per key.

```mermaid
flowchart LR
    subgraph Clients
        A1["App 1"]
        A2["App 2"]
        A3["App 3"]
    end
    A1 -- "1% of traffic" --> N1["Cache node 1"]
    A2 -- "80% of traffic: GET celeb:42" --> N2["Cache node 2 (saturated)"]
    A3 -- "1% of traffic" --> N3["Cache node 3"]
    A3 -- "18% of traffic" --> N1
```
*Figure: the hot key's node hits its CPU, NIC or single-thread limit while the other nodes sit mostly idle.*

Redis executes commands on one main thread per instance, so a single node tops out around 100k simple ops per second on typical hardware, and a hot key also saturates the network card with large values. Horizontal scaling only helps if load can be split, and one key cannot be split by hashing.

The same problem exists at the database level: a **hot row** (a counter, an inventory row) or a **hot partition** in DynamoDB/Cassandra throttles because the key's partition has a fixed throughput ceiling, no matter how big the table is.

## Detecting hot keys

You cannot fix what you cannot see. Options:

- **Redis**: `redis-cli --hotkeys` (requires `maxmemory-policy` set to an LFU policy), `OBJECT FREQ key`, `MONITOR` (expensive, never leave it on in production), `redis-cli --bigkeys` for size rather than traffic.
- **Client-side**: the cache client counts accesses per key in a small sliding window and reports the top K. This is cheap and the approach large systems use; a count-min sketch keeps memory bounded.
- **Proxy-level**: a proxy such as Twemproxy or Envoy samples requests.
- **Cloud**: DynamoDB Contributor Insights, ElastiCache and Memorystore metrics.
- **Signals**: one node with much higher CPU/network/ops than its peers, p99 latency spiking on one shard, rate-limited or throttled partitions.

Hot keys are often **predictable**: a product on a billboard campaign, a ticket on-sale, a live match. Plan for them rather than discovering them at 2 am.

## Read-heavy hot keys: make more copies

### 1. Local (L1) cache in the application

A tiny in-process cache with a **short TTL** (1 to 10 seconds) in front of Redis. Each app server fetches the hot key from Redis at most once per TTL, so Redis sees `servers / TTL` requests per second instead of every user request.

```js
const { LRUCache } = require('lru-cache');
const l1 = new LRUCache({ max: 1000, ttl: 5_000 }); // hot keys only, 5 s

async function getUser(id) {
  const key = `user:${id}`;
  const local = l1.get(key);
  if (local !== undefined) return local;
  const value = JSON.parse(await redis.get(key)) ?? (await loadFromDb(id));
  l1.set(key, value);
  return value;
}
```

Cost: **staleness up to the L1 TTL** and per-process memory. Often you enable L1 only for keys detected as hot, via a dynamic hot-key list.

### 2. Key replication ("salting" reads)

Store the same value under N names and read from a random one. The hash sends each copy to a different node.

```js
const COPIES = 8;
const readKey = (k) => `${k}#${Math.floor(Math.random() * COPIES)}`;

async function writeHot(k, value) {
  await Promise.all(Array.from({ length: COPIES }, (_, i) =>
    redis.set(`${k}#${i}`, value, 'EX', 30)));
}
const getHot = (k) => redis.get(readKey(k));
```

Writes now cost N times as much and the copies can briefly disagree, so this suits read-mostly values.

### 3. Read replicas and CDN

Route reads for hot data to replicas ([Replication](/chapters/replication)), or push public hot content to a [CDN](/chapters/cdn-object-storage) or set HTTP cache headers ([HTTP Caching](/chapters/http-caching)), so requests never reach your backend at all.

## Write-heavy hot keys: split the key

Examples: a global like counter, a live-stream viewer count, a "stock remaining" row. Many writers contend on a single key or row.

**Sharded counter.** Write to one of N sub-counters, read by summing them.

```js
const SHARDS = 16;

async function incr(counter) {
  const shard = Math.floor(Math.random() * SHARDS);
  await redis.incr(`${counter}:${shard}`);
}

async function total(counter) {
  const keys = Array.from({ length: SHARDS }, (_, i) => `${counter}:${i}`);
  const vals = await redis.mget(keys);
  return vals.reduce((s, v) => s + Number(v ?? 0), 0);
}
```

Other write-side tools: **batch in memory** and flush every second (`+137` instead of 137 writes), buffer through a [queue](/chapters/message-queues-kafka-basics), accept **approximate counts** (a viral post does not need an exact count), and for inventory use pre-allocated chunks per server. Strict stock decrement is a correctness problem as well, see [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking).

```mermaid
flowchart TD
    H["Hot key detected"] --> Q{"Mostly reads or writes?"}
    Q -- "reads" --> R1["Local L1 cache with 1-10 s TTL"]
    R1 --> R2["Replicate key under suffixed names or add read replicas"]
    R2 --> R3["Push public content to CDN"]
    Q -- "writes" --> W1["Shard into N sub-keys and aggregate on read"]
    W1 --> W2["Batch or buffer writes, allow approximate values"]
    R3 --> S["Add rate limiting / load shedding as backstop"]
    W2 --> S
```
*Figure: a decision path from detection to mitigation, ending with a safety net.*

## Interaction with stampede

A hot key that expires is the worst case for a [cache stampede](/chapters/cache-stampede): the load is enormous *and* concentrated. Combine measures: never let hot keys expire naively (refresh-ahead or soft TTL), keep L1 copies, and coalesce recomputation.

## Real-world examples

- **Twitter/X and Instagram**: celebrity accounts and viral tweets make a few keys account for a large fraction of reads. Strategies include heavy in-process caching and replicating hot items across cache nodes. See also [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull), where celebrities are the classic exception.
- **DynamoDB**: partitions have throughput limits; AWS documents write sharding (appending a random suffix to the partition key) for hot partition keys, and adaptive capacity helps but does not remove the limit.
- **Facebook's Memcache**: replicates very hot keys across multiple clusters and uses regional pools to avoid concentrating load (NSDI 2013).
- **Flash sales**: the sale item's stock key is the hottest key of the year; typical designs queue purchase requests and decrement in controlled batches.

## Trade-offs

| Technique | Helps | Cost |
|-----------|-------|------|
| L1 in-process cache | Massive read relief, zero network | Staleness up to TTL, memory per process, invalidation is hard |
| Key replication | Spreads reads over N nodes | N times write cost, brief inconsistency |
| Read replicas | Scales reads generally | Replication lag |
| Sharded counters | Scales writes | Reads need aggregation, no atomic exact total |
| Batching / approximate | Cuts write volume | Less precise, delayed visibility |

## Common pitfalls

- Assuming consistent hashing solves hot spots. It balances keys, not load.
- Adding cache nodes in response; the hot key still lands on one node.
- L1 TTL too long on data that must be fresh (prices, permissions).
- Replicating with a random suffix but invalidating only one copy, leaving stale copies.
- Running `MONITOR` on a loaded production Redis to hunt for hot keys.
- Big values on hot keys: a 1 MB hot value saturates the NIC long before the CPU. Compress or split it.
- Ignoring hot **rows and partitions** in the database behind the cache.

## Interview questions

### Q: What is a hot key and why doesn't sharding fix it?
It is a key receiving a disproportionate share of requests. Sharding assigns each key to exactly one node, so the node that owns the hot key carries that load regardless of cluster size. Sharding balances key counts, not request rates.

### Q: How would you detect hot keys in production?
Per-node metrics showing skew (CPU, network, ops/sec), `redis-cli --hotkeys` with an LFU policy, client-side top-K counters with a count-min sketch, proxy sampling, and database partition metrics. Look at skew between nodes first, then drill into keys.

### Q: A single Redis key gets 200k reads per second. What do you do?
Add a short-TTL local cache in each app server so Redis sees at most servers/TTL requests per second; additionally replicate the key under several suffixed names or serve it through a CDN if public. Accept a few seconds of staleness if the product allows, and keep a stampede guard on refresh.

### Q: How do you handle a hot counter that many users increment?
Split it into N sub-counters, increment a random one, and sum on read; or buffer increments in memory and flush periodically; or use approximate counts. This turns one contended key into N keys spread over nodes.

### Q: What are the downsides of key replication?
Writes cost N times more, copies can disagree briefly, invalidation must touch all copies, and it uses more memory. It fits read-mostly data.

## Further reading

- Nishtala et al., "Scaling Memcache at Facebook" (NSDI 2013).
- AWS DynamoDB docs: "Designing partition keys to distribute your workload evenly" and write sharding.
- Redis docs: `--hotkeys`, `OBJECT FREQ`, LFU eviction.
- Related chapters: [Eviction Policies](/chapters/eviction-policies), [Sharding & Partitioning](/chapters/sharding-partitioning), [Load Balancing](/chapters/load-balancing).

## Hands-on practice

Create a hot key in a sharded cache, measure the skew, then spread it across replicas. This exercises the chapter's core idea: one key can overload one shard no matter how many shards you add.

### Setup

Node.js 24 only. Simulate 4 shards as 4 `Map`s plus per-shard request counters, using hash-mod routing (`hash(key) % 4`).

### Steps

1. Implement `route(key)` with a simple string hash and 4 shard counters.
2. Generate 100000 requests where 30 percent hit `product:42` and the rest are spread over 10000 keys.
3. Print per-shard request counts and the max/mean ratio.
4. Add key splitting: for the hot key, read from `product:42#0..#7` chosen at random (writes go to all replicas).
5. Re-run and print the new per-shard counts.
6. Add a small in-process L1 cache with a 1 s TTL in front of the shards and print how many requests still reach shards.

### Done when

- [ ] Step 3 clearly shows one shard with far more traffic than the others.
- [ ] After key splitting, the max/mean ratio drops close to 1.
- [ ] A write to the hot key updates every replica, verified by reading each one.
- [ ] You can name the trade-off (extra memory and write fan-out versus balanced reads).

### Stretch

- Detect hot keys automatically with a sliding count and split only those.
- Explain what breaks if replica suffixes aren't invalidated together.
