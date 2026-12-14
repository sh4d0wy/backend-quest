---
title: Distributed Caching
slug: distributed-caching
category: caching
order: 5
must: false
xp: 10
summary: "How a cache spans many nodes: partitioning keys with consistent hashing or hash slots, replicating for availability, layering local and remote caches, and what breaks when nodes come and go."
readingMinutes: 14
exercises: []
---

## TL;DR

- One cache node is limited by RAM, CPU and network, and is a single point of failure. A **distributed cache** spreads the keyspace over many nodes to get more capacity, throughput and availability.
- The core problem is **routing**: which node owns key `k`? Naive `hash(k) % N` remaps almost every key when `N` changes. **Consistent hashing** (Memcached clients, Dynamo-style systems) or **fixed hash slots** (Redis Cluster) remap only a small fraction.
- Distribution adds **replication** (for availability and read scale), **rebalancing** when nodes join or leave, and new failure modes: partitions, split brain, thundering herds on node loss, hot shards.
- Common topologies: **client-side sharding**, **proxy-based** (Twemproxy, Envoy, mcrouter), and **server-side cluster** (Redis Cluster). Often fronted by a small **in-process L1** cache.
- A cache is allowed to lose data, so designs favour **availability and speed over strict consistency**; the database remains the source of truth.

## Why distribute

| Driver | Single node limit | Distributed answer |
|--------|-------------------|--------------------|
| Capacity | RAM of one machine (e.g. 64-256 GB) | Partition: each node holds a slice |
| Throughput | One core for command execution (Redis) | More shards, more cores |
| Availability | Node dies, cache is gone, database is flooded | Replicas, many small nodes so a loss hurts less |
| Latency | Cross-region is slow | Regional caches near users |

Many small nodes also limit the **blast radius**: losing 1 of 20 nodes drops 5% of the cache, while losing 1 of 2 drops half and can crush the database.

## Partitioning: who owns this key?

### Modulo hashing and why it fails

`node = hash(key) % N` is simple and uniform, but when `N` goes from 4 to 5, about **80%** of keys map to a different node. Those are all misses at once, which overwhelms the database (a stampede, see [Cache Stampede](/chapters/cache-stampede)). Autoscaling a cache with modulo hashing is therefore dangerous.

### Consistent hashing

Place nodes (and many **virtual nodes** per physical node, e.g. 100-200, for even spread) on a hash ring. A key belongs to the first node clockwise from `hash(key)`. Adding or removing a node moves only about `1/N` of the keys. Full treatment in [Consistent Hashing](/chapters/consistent-hashing).

```mermaid
flowchart LR
    subgraph Ring[Hash ring, clockwise]
        direction LR
        N1((node A)) --> K1[key x] --> N2((node B)) --> K2[key y] --> N3((node C)) --> K3[key z] --> N1
    end
    NEW((new node D)) -. takes over only the keys between its predecessor and itself .-> Ring
```
*Figure: with consistent hashing a new node steals one arc of the ring; the rest of the cache stays warm.*

A minimal version in Node.js:

```js
import { createHash } from 'node:crypto';
const h = (s) => parseInt(createHash('md5').update(s).digest('hex').slice(0, 8), 16);

class Ring {
  constructor(nodes, vnodes = 150) {
    this.points = [];                       // sorted [hash, node]
    for (const n of nodes) for (let i = 0; i < vnodes; i++) this.points.push([h(`${n}#${i}`), n]);
    this.points.sort((a, b) => a[0] - b[0]);
  }
  get(key) {
    const x = h(key);
    let lo = 0, hi = this.points.length;    // first point >= x, wrap around
    while (lo < hi) { const m = (lo + hi) >> 1; this.points[m][0] < x ? (lo = m + 1) : (hi = m); }
    return this.points[lo % this.points.length][1];
  }
}
```

### Hash slots (Redis Cluster)

Instead of a ring, the keyspace is cut into a fixed 16384 slots; `slot = CRC16(key) mod 16384`. Each primary owns a set of slots, and resharding moves **slots** (with the keys inside) between nodes explicitly and online, with `MOVED`/`ASK` redirections for clients. Fixed slots make rebalancing precise and operationally simple. Keys that must be used together are co-located with hash tags (`{user:42}:cart`).

### Where the routing logic lives

```mermaid
flowchart TD
    subgraph A[Client-side sharding]
        AC[App with ring] --> AN1[(Node 1)]
        AC --> AN2[(Node 2)]
    end
    subgraph B[Proxy-based]
        BC[App] --> BP[Proxy: mcrouter / Envoy / Twemproxy] --> BN1[(Node 1)]
        BP --> BN2[(Node 2)]
    end
    subgraph C[Cluster-aware client]
        CC[App with slot map] --> CN1[(Primary 1 + replica)]
        CC --> CN2[(Primary 2 + replica)]
    end
```
*Figure: three ways to route requests. Client-side is simplest and fastest but couples every client to the topology; a proxy centralizes it at the cost of an extra hop.*

- **Client-side** (Memcached client libraries with ketama hashing): no extra hop, but every language/client must implement the same ring identically or keys land on different nodes.
- **Proxy** (Twemproxy, mcrouter at Facebook, Envoy, Redis Cluster proxies): thin clients, central place for pooling, replication and failover, extra latency and a component to scale.
- **Cluster-aware server** (Redis Cluster): nodes gossip and agree on the slot map; clients are redirected.

## Replication and availability

Each shard usually has one or more **replicas**. If the primary dies, a replica is promoted (Redis Sentinel or Cluster failover). Replication is asynchronous, so recent writes can be lost; for a cache that is acceptable because entries can be rebuilt from the database.

Options when a node is lost:

1. **Do nothing**: the node's keys become misses and refill from the database (cheap if the shard is small and the database has headroom).
2. **Failover to a replica**: warm data survives.
3. **Replicate each key to 2+ nodes** (mcrouter replicated pools): reads survive a node loss without a miss storm.
4. **Rehash on failure** (consistent hashing automatically moves the dead node's arc to its neighbour), which sends a burst to the successor: add jitter and request coalescing.

Reading from replicas scales reads but adds **stale reads**; acceptable for most cached data.

## Multi-level caches (L1 + L2)

```mermaid
flowchart LR
    R[Request] --> L1{{L1: in-process, seconds TTL}}
    L1 -->|miss| L2{{L2: Redis cluster, minutes TTL}}
    L2 -->|miss| DB[(Database)]
    DB -->|fill| L2 -->|fill| L1
```
*Figure: a tiny local cache absorbs the hottest keys so Redis sees fewer requests; it multiplies the hit ratio but also staleness.*

An L1 `Map`/LRU in each Node process serves the hottest keys in nanoseconds and shields Redis from [hot keys](/chapters/hot-keys). Cost: N copies that go stale independently. Use short L1 TTLs (1-30 s), and broadcast invalidations via Pub/Sub or Redis 6+ **client-side caching** (server-assisted tracking that tells clients which keys changed).

## Problems you meet at scale

- **Rebalancing storms**: adding or removing a node causes a wave of misses for the moved keys. Mitigate by adding nodes gradually, pre-warming, and coalescing misses.
- **Hot shard / hot key**: even with uniform hashing, one popular key overloads its node. Fix by replicating the key with suffixes (`key#0..#k`, random read), L1 caching, or request coalescing.
- **Uneven load**: too few virtual nodes or large values skew memory; monitor per-node memory and ops, not only cluster averages.
- **Network partitions**: clients may see different slot maps or different live nodes, so the same key can briefly live on two nodes and diverge. For a cache, bounded TTL covers it; if you need coordination (locks) a cache is the wrong tool ([Distributed Locking](/chapters/distributed-locking), [CAP Theorem](/chapters/cap-theorem)).
- **Multi-key operations**: transactions, Lua and set operations across shards are limited; design keys so related data shares a slot.
- **Invalidation across nodes and layers**: deletes must reach the right node (and the replicas, and every L1). See [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl).
- **Serialization compatibility** across deploys and languages; version keys.
- **Connection fan-out**: 500 app pods times 20 shards is 10,000 connections; use pooling or proxies.

## Real-world examples

- **Facebook** runs memcached at enormous scale with mcrouter: replicated pools, regional pools, and "gutter" servers that take over for failed nodes to protect the database.
- **Twitter** operated large Redis and Memcached clusters (Twemproxy was open-sourced from there) for timelines.
- **Amazon DynamoDB DAX / ElastiCache**: managed clustered caches; ElastiCache for Redis in cluster mode shards into slots with replicas per shard.
- **Discord** and others use consistent hashing to route requests to the node holding a given user/guild state.
- **CDNs** are a geo-distributed cache, with a hierarchy (edge, regional "shield", origin) that is the same L1/L2 idea at planetary scale ([CDN & Object Storage](/chapters/cdn-object-storage)).

## Trade-offs

- **Capacity and availability vs complexity**: more nodes need routing, monitoring, resharding and failover.
- **Replication vs memory cost**: replicas double RAM spend for the same data but protect the database from a miss storm.
- **Client-side vs proxy routing**: speed and simplicity vs central control and an extra hop.
- **Local L1 vs freshness**: faster and cheaper but multiplies copies that can disagree.
- **Consistency**: you generally give up strict consistency (async replication, stale reads, unreliable invalidation) in exchange for availability and latency; the TTL bounds it.

## Common pitfalls

- **Modulo hashing with autoscaling**: every scale event is an outage-grade miss storm.
- **Different clients hashing differently** (different library, vnode count or hash function), so the same key is stored on multiple nodes.
- **Sizing for average, not for node loss**: if the database cannot survive losing one shard's worth of hits, the cache is a hidden single point of failure.
- **Using the cache for coordination** (locks, leader election) without understanding failover loses locks.
- **Ignoring hot keys** and judging health by cluster-average CPU.
- **Cross-slot / cross-node multi-key commands** in code written against a single node.
- **No failure handling in the client**: a dead cache node must degrade to the database with timeouts and circuit breaking, not hang requests.
- **Treating replica reads as fresh.**

## Interview questions

### Q: Why not just use `hash(key) % N` to pick a cache server?

Because it is not stable under change: when N changes, most keys map to a different node, so nearly the whole cache goes cold at once and the database absorbs the burst. Consistent hashing (or fixed slots) limits the movement to about 1/N of the keys.

### Q: How does consistent hashing work, and what are virtual nodes for?

Nodes and keys are hashed onto a ring and a key belongs to the next node clockwise. Adding or removing a node only affects its neighbouring arc. With few nodes the arcs are uneven, so each physical node gets many virtual points, which evens out load and lets a failed node's load spread over many survivors rather than one neighbour.

### Q: Redis Cluster vs client-side consistent hashing?

Redis Cluster uses 16384 fixed slots assigned to nodes, with built-in replication, failover and online slot migration, and clients are redirected to the right node. Client-side consistent hashing (Memcached style) puts the topology in every client, with no server coordination or built-in failover. The first is more operable, the second simpler and independent of server features.

### Q: A cache node fails during peak traffic. What happens and how do you protect the database?

Its keys become misses, and with consistent hashing the load shifts to the neighbour. Protections: replicas with automatic failover, many small shards, request coalescing so concurrent misses share one DB query, a stale-while-revalidate or gutter pool, rate-limited/circuit-broken database access, and short-lived backoff with jitter. Capacity-plan the database for the loss of a shard.

### Q: How do you handle a hot key in a distributed cache?

Detect it (per-key stats, `redis-cli --hotkeys`, proxy metrics). Mitigate with an in-process L1 for that key, replicating it under several derived keys and reading a random one, or a pre-computed copy at the edge. See [Hot Keys](/chapters/hot-keys).

### Q: Can a distributed cache be strongly consistent?

It can be made stronger (quorum reads/writes, leases, write-through through one owner), but that costs the latency and availability that justified the cache. Most designs accept eventual consistency with TTLs. Per the [CAP Theorem](/chapters/cap-theorem), during a partition you must pick; caches pick availability.

### Q: Where should the multi-level cache invalidation signal come from?

From the write path or the database change stream, published to all instances (Pub/Sub or a stream), with each instance dropping its L1 entry and a TTL as a backstop, plus a flush on reconnect since Pub/Sub messages can be missed.

## Further reading

- Karger et al., "Consistent Hashing and Random Trees" (1997).
- Rajesh Nishtala et al., "Scaling Memcache at Facebook" (regional pools, gutter, mcrouter).
- Redis documentation, "Redis Cluster specification" and "Client-side caching".
- Amazon, "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007).
- Alex Xu, *System Design Interview*, chapter "Design Consistent Hashing".

## Hands-on practice

Compare modulo hashing with consistent hashing when a cache node is added. This exercises the chapter's core idea: how keys are partitioned across nodes decides how much cache is lost on a topology change.

### Setup

Node.js 24 only, using `node:crypto` for hashing. No services needed.

### Steps

1. Generate 10000 keys (`key:0` to `key:9999`).
2. Implement `modRoute(key, nodes)` using the first 4 bytes of `crypto.createHash('md5')` modulo `nodes.length`.
3. Map all keys with 4 nodes, then with 5, and print the percentage of keys that moved.
4. Implement a hash ring with 100 virtual nodes per server: a sorted array of points and a binary search for the first point at or after the key hash (wrapping around).
5. Repeat the 4-to-5 node experiment on the ring and print the percentage moved.
6. Print the key count per node on the ring with 1 versus 100 virtual nodes.

### Done when

- [ ] Modulo hashing moves roughly 80 percent of keys when going 4 to 5 nodes.
- [ ] The ring moves roughly 20 percent (about 1/5).
- [ ] With 100 virtual nodes the load per node is visibly more even than with 1.
- [ ] A `node:test` file asserts the ring routes the same key to the same node repeatedly.

### Stretch

- Remove a node from the ring and verify only that node's keys move.
- Add weighted nodes by giving a larger server more virtual points.
