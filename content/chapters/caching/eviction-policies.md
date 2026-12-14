---
title: Eviction Policies (LRU, LFU)
slug: eviction-policies
category: caching
order: 3
must: true
xp: 20
summary: What a full cache throws away to make room, how LRU, LFU, FIFO and friends work, how to build an O(1) LRU, and how Redis approximates them at scale.
readingMinutes: 20
exercises: []
---

## TL;DR

- Memory is finite. When a cache is full and a new entry arrives, the **eviction policy** picks a victim. The goal is to evict what will be needed **furthest in the future** (Belady's optimal policy, which needs a crystal ball), so real policies guess from the past.
- **LRU** (least recently used) evicts the entry untouched for the longest time; it bets on **recency**. **LFU** (least frequently used) evicts the one with the fewest accesses; it bets on **frequency**. **FIFO** evicts the oldest inserted. **Random** is surprisingly competitive.
- An O(1) LRU is a **hash map plus a doubly linked list**; it is the classic interview exercise ([Linked List Merging & LRU Cache Design](/chapters/linked-list-merge-and-lru)).
- LRU is weak against **scans** (one pass over a big dataset flushes the hot set); LFU is weak against **changing popularity** (old favourites hold on forever). Modern designs (**2Q, ARC, SLRU, TinyLFU/W-TinyLFU**) combine both.
- Eviction is **not** expiry: expiry removes entries because their TTL elapsed ([Cache Invalidation & TTL](/chapters/cache-invalidation-ttl)); eviction removes valid entries because memory ran out. Redis exposes the policy through `maxmemory` and `maxmemory-policy`, and uses **approximate** LRU/LFU via sampling.

## Eviction vs expiry vs invalidation

Three different ways an entry leaves a cache:

| Mechanism | Trigger | Entry was still valid? |
|-----------|---------|------------------------|
| Invalidation | Source data changed | No, it was stale |
| Expiry (TTL) | Time elapsed | Probably no |
| Eviction | Cache is full | **Yes**, removed to make space |

A high **eviction rate** with entries that are re-requested soon after (they come back as misses) is the signature of an undersized cache or a wrong policy. Track `evicted_keys` in Redis and the miss ratio together.

## Belady's optimum and why we approximate

The theoretically best policy evicts the entry whose next use is farthest in the future. It cannot be implemented online because it needs future knowledge, but it is the **benchmark** for simulation: a policy's quality is its hit ratio relative to Belady on the same trace. Practical policies exploit **temporal locality** (what was used recently is likely used soon) and **frequency skew** (a few keys get most traffic, a Zipf-like distribution).

## The policies

### FIFO

A queue: evict the oldest inserted, ignoring use. Trivial and cheap, but a hot item inserted early gets evicted just because it is old. Rarely the right choice for caches; CLOCK-style variants improve it.

### Random

Evict a random entry. Zero bookkeeping, no metadata, and performance is often within a few percent of LRU on many workloads. Used where metadata cost matters (some CPU caches, Redis `allkeys-random`).

### LRU (least recently used)

On every access, mark the entry as most recently used; evict from the least-recent end.

```mermaid
flowchart LR
    H[HEAD: most recent] --> A[C] --> B[A] --> D[D] --> T[TAIL: least recent]
    T -. evict when full .-> X((removed))
    G[get A] -. move to head .-> H
```
*Figure: LRU as an ordered list. Every access moves the entry to the head; eviction removes the tail.*

Strengths: great when recent use predicts near-future use (sessions, user profiles, most web content). Simple to reason about.

Weaknesses:
- **Scan pollution**: a batch job that reads 10 million rows once pushes out the whole hot set, and none of the scanned rows are reused.
- Ignores frequency: a key requested 1,000 times an hour loses to a key requested once a second ago.
- Strict LRU needs a **lock-protected list update on every read**, which becomes a contention point in multithreaded caches (hence approximations, sampling and buffered updates).

#### O(1) LRU: hash map + doubly linked list

The map gives O(1) lookup of the node; the list gives O(1) move-to-front and evict-tail because a doubly linked node can be unlinked given just its pointer.

```mermaid
flowchart TD
    subgraph Map[Hash map: key to node]
        k1[key a] --> n1
        k2[key b] --> n2
        k3[key c] --> n3
    end
    subgraph List[Doubly linked list, most recent first]
        n3[c] <--> n1[a] <--> n2[b]
    end
```
*Figure: the two structures that make get, put and evict all O(1).*

JavaScript's `Map` preserves insertion order, which gives a compact LRU without writing a linked list:

```js
class LRUCache {
  constructor(capacity) {
    this.capacity = capacity;
    this.map = new Map(); // iteration order = insertion order, oldest first
  }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);      // re-insert to mark as most recent
    this.map.set(key, value);
    return value;
  }
  put(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value; // least recently used
      this.map.delete(oldest);
    }
    this.map.set(key, value);
  }
}
```

Interviewers often want the explicit version: a `Node {key, value, prev, next}` class, sentinel `head` and `tail` nodes (so no null checks), `remove(node)`, `addToFront(node)`, and the map storing `key -> node`. Store the **key inside the node** so that when you evict the tail you can delete it from the map. Common bugs: forgetting to update the map on eviction, forgetting to move the node on `put` of an existing key, `capacity = 0`.

### LFU (least frequently used)

Keep an access counter per entry; evict the lowest. Good for **stable popularity** (a catalogue's best sellers, popular images) because it resists scans: a one-time scanned item has count 1 and is evicted first.

Weaknesses:
- **Stale popularity (cache pollution by history)**: an item that was hugely popular last week keeps a big count and sits in the cache after it stopped being requested. Fixes: **aging/decay** (periodically halve counters).
- A brand-new item starts at count 1 and is the **first victim** even if it is about to become hot (the "new item problem"). Fixes: admission windows (TinyLFU).
- Naive implementation: a heap is O(log n). The **O(1) LFU** uses a map of `key -> node` plus a map of `frequency -> doubly linked list of keys` and a `minFreq` pointer (the classic LeetCode 460).

```js
// Outline of O(1) LFU
// keyMap:  key -> { value, freq }
// freqMap: freq -> Set of keys (insertion ordered, so ties break by LRU)
// minFreq: smallest freq with a non-empty set
// get(k):  freq++ ; move k from freqMap[f] to freqMap[f+1]; if freqMap[minFreq] empty, minFreq++
// put(k):  if full, evict first key of freqMap[minFreq]; insert with freq 1; minFreq = 1
```

### Hybrids that fix both weaknesses

| Policy | Idea |
|--------|------|
| **LRU-K / 2Q / SLRU** | Require an item to be hit **twice** before it enters the protected main area; one-shot scans live and die in a small probation queue and never touch the hot set. |
| **ARC** (Adaptive Replacement Cache) | Keeps a recency list and a frequency list and **adapts** their sizes using ghost lists of recently evicted keys. Patent-encumbered (IBM), used in ZFS. |
| **TinyLFU / W-TinyLFU** | A compact frequency sketch (Count-Min) estimates popularity; a new entry is **admitted** only if it is more popular than the victim it would replace. Plus a small LRU "window" so new items get a chance. Used by Caffeine (Java); near-optimal on many traces. |
| **CLOCK** | Approximates LRU with a circular buffer and a "referenced" bit; cheap, used in OS page replacement. |
| **SIEVE / S3-FIFO** | Recent FIFO-based designs with simple, lock-friendly operations and strong hit ratios. |

At interview level know LRU and LFU in depth, and be able to name 2Q/ARC/TinyLFU and say what problem they solve.

```mermaid
flowchart TD
    Q{Workload shape}
    Q -->|Recency matters, general web/session data| L[LRU]
    Q -->|Stable skewed popularity, scans exist| F[LFU or TinyLFU]
    Q -->|Mix, unknown| M[W-TinyLFU / ARC / 2Q]
    Q -->|Need zero bookkeeping| R[Random or CLOCK]
```
*Figure: choosing a policy from the access pattern. In doubt, measure on a real trace.*

## Policy selection in practice: measure

The right policy is a property of **your access pattern**, not a general truth. Record a sample of production keys (a few hours of `GET` keys), replay them through a simulator (Caffeine's simulator, or a few lines of code) with different sizes and policies, and look at the hit ratio curve. Often the **cache size** moves the ratio far more than the policy.

## Redis eviction

Redis evicts only when `maxmemory` is set (default 0 = unlimited on 64-bit, and Redis will then grow until the OS kills it or `OOM` errors). When used memory exceeds the limit, `maxmemory-policy` decides:

| Policy | Candidates | Rule |
|--------|-----------|------|
| `noeviction` (default) | none | Writes return errors when full; reads continue. Right for a primary datastore, wrong for a cache. |
| `allkeys-lru` | all keys | Evict least recently used. The standard choice for a pure cache. |
| `allkeys-lfu` | all keys | Evict least frequently used (Redis 4.0+). |
| `allkeys-random` | all keys | Random. |
| `volatile-lru` / `volatile-lfu` / `volatile-random` | only keys **with a TTL** | If no key has a TTL, behaves like `noeviction`. |
| `volatile-ttl` | keys with TTL | Evict those nearest to expiry. |

Operational notes:
- Redis LRU/LFU are **approximate**. It samples `maxmemory-samples` keys (default 5; 10 gives close to true LRU) and evicts the best candidate among the sample, avoiding a global list and its memory overhead. LRU timestamps are stored in a 24-bit field in each object.
- **LFU in Redis** uses a probabilistic logarithmic counter (8 bits) with a decay time (`lfu-decay-time`) and a tunable growth rate (`lfu-log-factor`), implementing aging.
- Use `volatile-*` policies only if you deliberately mix cache entries (with TTLs) and non-evictable data (without) in one instance; many teams run **separate instances** for caching and for durable data instead.
- Watch `INFO stats`: `evicted_keys`, `keyspace_hits/misses`, and `INFO memory`: `used_memory`, `maxmemory`, `mem_fragmentation_ratio`. Memory accounting includes client buffers and replication backlog, so set `maxmemory` below the machine's RAM (leave headroom, often 20-30%, more if fork-based persistence is on).
- Memcached uses a segmented LRU per slab class; the slab allocator means memory can be locked into the wrong size class (see [Redis vs Memcached](/chapters/redis-vs-memcached)).

## Eviction in other places

- **CPU caches and the OS page cache**: pseudo-LRU, CLOCK variants; databases keep their own **buffer pool** with LRU-like policies and scan-resistance tricks (InnoDB splits its LRU into young and old sublists precisely to stop table scans polluting the pool; Postgres uses a clock-sweep).
- **Browser and CDN**: size-limited with LRU-style removal of unpopular objects in addition to TTLs.
- **In-process Node.js caches**: `lru-cache` supports `max` (entry count), `maxSize` with `sizeCalculation` (bytes), `ttl`, and `allowStale`. Always bound caches by something: an unbounded `Map` used as a cache is a **memory leak**.

```js
import { LRUCache } from 'lru-cache';
const cache = new LRUCache({
  maxSize: 50 * 1024 * 1024,                    // 50 MB
  sizeCalculation: (v) => Buffer.byteLength(JSON.stringify(v)),
  ttl: 60_000,
});
```

## Real-world examples

- **Redis as an application cache**: `maxmemory 2gb` + `maxmemory-policy allkeys-lru` (or `allkeys-lfu` for skewed catalogues) is the standard deployment; the same Redis used as a queue or session store must not evict, so teams separate instances.
- **Caffeine (Java) and its W-TinyLFU** are the in-process default in Spring and many JVM stacks because of hit ratios near the optimal on real traces.
- **InnoDB buffer pool**: a midpoint-insertion LRU, a hybrid designed so full table scans do not wipe the hot pages.
- **CDNs**: edge nodes evict the least valuable objects to fit disks; large rarely-hit "long tail" video chunks and hot objects compete, so cache-admission filters (do not cache on first request, only on the second) are common, effectively 2Q at CDN scale.
- **Operating systems**: Linux's page cache uses an active/inactive two-list approach (a 2Q relative), for the same scan-resistance reason.

## Trade-offs

- **Recency vs frequency**: LRU adapts quickly to shifts but is scan-fragile; LFU is stable but slow to forget and unkind to newcomers. Hybrids pay with complexity and metadata.
- **Accuracy vs overhead**: exact LRU needs a shared ordered structure and a lock per access; sampled/approximate or CLOCK variants cut cost with a small hit-ratio loss.
- **Metadata memory**: tracking per-entry counters/timestamps costs bytes per key; with millions of tiny entries the overhead is significant (sketches like TinyLFU keep it fixed).
- **Size vs policy**: doubling the cache usually beats clever policy tuning; but money is finite, hence the policy matters at the margin.
- **Eviction can hide design problems**: if you rely on eviction to keep the cache bounded while the key space is unbounded, hit ratio will be poor.

## Common pitfalls

- **Unbounded in-process caches** (a plain `Map` or object) that grow until the Node process runs out of heap.
- **`noeviction` on a cache Redis**: when memory fills, every write fails with `OOM command not allowed`, which usually surfaces as an outage.
- **`volatile-lru` when keys have no TTL**: nothing is evictable and it behaves like `noeviction`.
- **Not setting `maxmemory`** on a shared host so Redis competes with the app and gets OOM-killed; or setting it to 100% of RAM and ignoring buffers and fork copy-on-write.
- **Scan pollution**: analytics or backfill jobs that read through the cache and flush it; use a separate cache path or bypass.
- **LFU without decay** in a changing catalogue: last season's top sellers squat in memory.
- **Wrong LRU implementation in interviews**: O(n) via an array, missing the update on `put` of an existing key, not deleting the evicted key from the map, off-by-one on capacity.
- **Evicting hot keys during bursts** because the size is a count of entries while values vary 1 KB to 1 MB; bound by bytes.

## Interview questions

### Q: Implement an LRU cache with O(1) get and put.

Use a hash map from key to node and a doubly linked list ordered from most to least recent, with sentinel head/tail. `get` looks up the node, moves it to the head and returns the value. `put` updates and moves an existing node, or inserts a new node at the head; if over capacity, remove the node before the tail and delete its key from the map (so nodes store their keys). All operations are O(1). In JavaScript, a `Map` keeps insertion order, so delete-and-reinsert on access and `map.keys().next().value` for the oldest entry gives a short version, which is also O(1) amortized.

### Q: LRU vs LFU: when does each win and fail?

LRU wins when recent access predicts future access and popularity drifts, but one large scan evicts the entire hot set. LFU wins on stable, skewed popularity and resists scans, but historical favourites linger without aging and new items are evicted before they can build a count. Hybrids (2Q, ARC, W-TinyLFU) get recency adaptivity and frequency resistance.

### Q: How do you make LFU O(1)?

Keep `key -> (value, freq)`, and `freq -> ordered set of keys`, plus a `minFreq`. An access moves the key from bucket f to f+1 and bumps `minFreq` if its old bucket emptied. Eviction removes the oldest key in the `minFreq` bucket (LRU tie-break). Insertion resets `minFreq` to 1.

### Q: How does Redis implement LRU, and why not exact LRU?

It samples a small number of random keys (`maxmemory-samples`, default 5) and evicts the least recently used among them, with a timestamp stored in each object. An exact LRU would need a global linked list with extra pointers per key and updates on every read, costing memory and CPU; sampling gets close to true LRU at a fraction of the cost, and increasing samples to 10 narrows the gap.

### Q: Your Redis cache is returning `OOM command not allowed`. What happened?

`maxmemory` was reached while the policy is `noeviction` (the default), or a `volatile-*` policy found no keys with TTLs to evict. Fix: for a cache, use `allkeys-lru`/`allkeys-lfu`; give keys TTLs; right-size memory; find big keys. Also check whether fragmentation or client buffers are inflating used memory.

### Q: A nightly report job makes the app slow every morning. How could the cache be involved?

The job scans lots of data through the cache and evicts the hot working set (scan pollution, LRU's weak spot); in the morning the hit ratio is low and the database takes the load. Fixes: bypass the cache for the job, use a scan-resistant policy (LFU/TinyLFU/2Q) or a separate cache, and pre-warm the hot keys.

### Q: What is the difference between eviction and expiry?

Expiry removes entries whose TTL elapsed; the entry is presumed stale. Eviction removes entries that may well still be valid because the cache needs room. Expiry is about correctness and eviction about capacity, and both reduce the hit ratio in different ways.

### Q: What is cache admission and why does TinyLFU use it?

Admission decides whether a new entry should enter the cache at all, rather than only deciding whom to evict. TinyLFU compares an estimated frequency (from a compact Count-Min sketch) of the candidate to the would-be victim and admits it only if it is more popular, so one-hit wonders never displace valuable entries.

## Further reading

- Gil Einziger, Roy Friedman, Ben Manes, "TinyLFU: A Highly Efficient Cache Admission Policy".
- Nimrod Megiddo and Dharmendra Modha, "ARC: A Self-Tuning, Low Overhead Replacement Cache".
- Redis documentation, "Key eviction" and "Using Redis as an LRU cache".
- Caffeine wiki, "Efficiency" and "Simulator".
- Belady, "A study of replacement algorithms for a virtual-storage computer" (1966).
- LeetCode 146 (LRU Cache) and 460 (LFU Cache).

## Hands-on practice

Implement LRU and LFU caches and compare hit ratios on a skewed workload, then see Redis do it for real. This exercises the chapter's core idea: the eviction policy decides which entries survive when the cache is full.

### Setup

Node.js 24. For the Redis part: `docker run -d --name redis -p 6379:6379 redis:7`.

### Steps

1. Implement an LRU class with `get(k)` and `set(k, v)` using a `Map` (re-insert on access, delete the first key when over capacity).
2. Implement a FIFO and a simple LFU (a Map of key to count plus a scan for the minimum) with the same interface.
3. Generate 100000 requests over 1000 keys using a Zipf-like distribution (for example `Math.floor(1000 * Math.random() ** 3)`), plus a scan phase that touches every key once.
4. Run each policy at capacity 100 and print the hit ratio.
5. In Redis, run `CONFIG SET maxmemory 1mb` and `CONFIG SET maxmemory-policy allkeys-lru`, load keys until memory is full, and check `INFO stats` for `evicted_keys`.
6. Switch to `noeviction`, repeat, and record the error when writing.

### Done when

- [ ] All three policies share one interface and pass a small `node:test` check.
- [ ] You have a table of hit ratios and can explain why LRU or LFU wins on your workload.
- [ ] The scan phase visibly hurts LRU more than LFU.
- [ ] Redis reports a non-zero `evicted_keys` with an LRU policy and an `OOM` error with `noeviction`.

### Stretch

- Add Redis's `allkeys-lfu` policy and compare with your LFU.
- Implement approximate LRU by sampling 5 random keys.
