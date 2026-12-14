---
title: Design Search Autocomplete / Typeahead
slug: design-search-autocomplete
category: system-design
order: 14
must: false
xp: 10
summary: Design a typeahead that returns the top suggestions for a prefix in tens of milliseconds, built from query logs.
readingMinutes: 12
exercises: []
---

## TL;DR

- Autocomplete returns the **top-k completions for a prefix** (for example 5-10) within roughly **100 ms end to end**, on every keystroke. It is a **read-heavy, latency-critical** system with an offline write path.
- The classic structure is a **trie** where each node stores the **top-k suggestions for its prefix** precomputed, so a lookup is O(length of prefix), not a subtree scan.
- Do not update the trie on every query. Aggregate **query logs** offline (batch or stream), rebuild or incrementally refresh the trie, and swap it in. Suggestions are allowed to be minutes to hours stale.
- Layers of caching dominate real latency: **browser cache, CDN / edge cache keyed by prefix, in-memory trie servers**.
- Shard by **prefix range** with care for skew (the letter `s` is much hotter than `x`), and replicate for read throughput.

## 1. Requirements

**Functional**
- As the user types, return the top-k suggested queries that start with the typed prefix.
- Ranking by popularity (query frequency), optionally boosted by recency and personalization.
- Filter unsafe or unwanted terms.

**Non-functional**
- Very low latency (suggestions must beat typing speed; target p99 under 100 ms).
- High availability; suggestions can degrade (return fewer or none) without breaking search itself.
- Scalable to billions of searches per day.
- Eventual consistency is fine: a new trending query appearing minutes late is acceptable ([Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency)).

Out of scope for a first pass: spell correction, multi-language, semantic suggestions. Mention them as extensions. Frame the discussion using the [System Design Interview Framework](/chapters/system-design-interview-framework).

## 2. Estimates

Apply [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

- 10 million DAU, each performs 10 searches per day: 100 million searches/day.
- Each search of about 20 characters triggers up to ~20 autocomplete requests (fewer with client-side debouncing, say 8): about **800 million requests/day**, about **9,500 QPS** average, **~20,000 QPS** at peak.
- Distinct queries: suppose 5 % of the 100 M daily searches are new, and keep a corpus of, say, 100 million distinct popular queries averaging 30 bytes: about 3 GB of raw strings. Even with trie overhead and top-k lists at every node, a few tens of GB. That fits in memory on a few machines, or partitioned over many.
- Response is tiny (about 10 suggestions, <1 KB), so bandwidth is not a concern; **request rate and latency are**.

## 3. API

```
GET /v1/suggest?q=how%20to&limit=8&lang=en
200 OK
Cache-Control: public, max-age=300
{ "q": "how to", "suggestions": ["how to tie a tie", "how to screenshot on mac", ...] }
```

- A `GET` with the prefix in the URL makes responses cacheable by browser and CDN ([HTTP Caching](/chapters/http-caching)).
- The client **debounces** (wait ~100-200 ms after the last keystroke) and **cancels** in-flight requests when a new key is typed. It also reuses results: if `how t` was fetched, the response for `how to` can often be filtered locally.
- Pagination is not needed. See [REST API Design](/chapters/rest-api-design) for general conventions.

## 4. Data model

Two separate worlds:

1. **Query log (write path, raw)**: append-only events `(timestamp, user/session, query)` into a log such as Kafka, landed in object storage.
2. **Aggregated frequency table**: `(query, count, window)`, produced by the offline job.
3. **Serving structure**: the trie (or an equivalent prefix-to-top-k map), built from the aggregates and loaded in memory.

Simple alternative to a trie: a key-value store (Redis, DynamoDB) mapping `prefix -> [top-k suggestions]` for every prefix up to a length limit. It trades memory for simplicity and is what many systems actually do. A trie compresses shared prefixes; a hash map duplicates them but is trivial to shard and cache.

## 5. High-level design

```mermaid
flowchart LR
    U[Browser] --> CDN[CDN / edge cache<br/>keyed by prefix]
    CDN --> LB[Load balancer]
    LB --> S1[Suggest server<br/>in-memory trie shard]
    LB --> S2[Suggest server<br/>in-memory trie shard]
    subgraph Offline path
      Search[Search service] --> Log[(Query log<br/>Kafka)]
      Log --> Agg[Aggregation job<br/>batch / stream]
      Agg --> Build[Trie builder<br/>top-k per node]
      Build --> Snap[(Trie snapshot<br/>object storage)]
    end
    Snap -. load and swap .-> S1
    Snap -. load and swap .-> S2
```
*Figure: the online read path (top) is only cache plus in-memory lookups; the offline path (bottom) turns query logs into trie snapshots that servers load.*

**Read path**: browser cache, then CDN, then a suggest server which walks the trie to the prefix node and returns its stored top-k. No database call on the hot path.

**Write path**: the search service emits each submitted query to a log. An aggregation job counts queries per window, applies filters, and a builder produces a new trie. Servers load the snapshot and **atomically swap** it in (build the new structure beside the old one, then switch a pointer), so no lock is held during reads.

## 6. Deep dives

### 6.1 The trie with precomputed top-k

A plain trie with counts at terminal nodes forces a subtree traversal to find the best completions: for the prefix `a`, that is most of the trie. The fix is to **store the top-k at every node**, computed at build time.

```mermaid
flowchart TB
    R((root)) --> B((b))
    R --> C((c))
    B --> BE((be))
    BE --> BEE((bee<br/>5k))
    BE --> BES((bes))
    BES --> BEST((best<br/>9k))
    BES --> BESTB((best buy<br/>7k))
    C --> CA((ca))
    CA --> CAR((car<br/>8k))
    note["Node be stores: best 9k, best buy 7k, bee 5k<br/>Node b stores the top-k over all b... queries"]
    BE -.-> note
```
*Figure: each node keeps its own sorted top-k list, so answering a prefix is a walk down plus a copy of a short list.*

Lookup: O(L) to walk L characters, O(k) to return. Cost: memory (k pointers per node) and a build step. You can reduce the memory by storing **query IDs** rather than strings, and by cutting the trie at a max prefix length (say 20-50 chars) and not indexing very rare queries.

```js
class TrieNode { constructor() { this.next = new Map(); this.top = []; } }

class Typeahead {
  constructor(k = 5) { this.root = new TrieNode(); this.k = k; }
  // Offline build: insert (query, count) and maintain top-k on every node on the path.
  add(query, count) {
    let n = this.root;
    for (const ch of query) {
      if (!n.next.has(ch)) n.next.set(ch, new TrieNode());
      n = n.next.get(ch);
      n.top.push({ query, count });
      n.top.sort((a, b) => b.count - a.count || (a.query < b.query ? -1 : 1));
      if (n.top.length > this.k) n.top.pop();
    }
  }
  suggest(prefix) {
    let n = this.root;
    for (const ch of prefix) { n = n.next.get(ch); if (!n) return []; }
    return n.top.map((e) => e.query);
  }
}

const t = new Typeahead(2);
[["best", 9], ["best buy", 7], ["bee", 5], ["car", 8]].forEach(([q, c]) => t.add(q, c));
console.log(t.suggest("be")); // [ 'best', 'best buy' ]
console.log(t.suggest("x"));  // []
```
The per-node sort here is fine for an offline build of a small set; at scale, use a bounded min-heap per node (the top-k pattern from [Heap Basics and Top-K](/chapters/heap-basics-top-k)) and build bottom-up. The data structure itself is covered in [Trie Basics](/chapters/trie-basics).

### 6.2 Keeping it fresh

- **Batch (daily/hourly)**: MapReduce or Spark counts queries over a window (often weighted so recent days count more), the builder emits a snapshot. Simple and cheap, but misses breaking news.
- **Streaming**: a stream processor ([Stream Processing](/chapters/stream-processing)) keeps sliding-window counts and publishes deltas for **trending** queries, merged on top of the base trie at query time. Typical design: a large, slow-changing base trie plus a small fast-changing "trending" overlay.
- **Decay**: score = recent_count weighted by exponential decay, so yesterday's viral topic does not stay on top forever.
- Do **not** update the trie synchronously per search. At 1,000s of writes per second it would contend with reads, and individual queries change the top-k very rarely.

### 6.3 Sharding

A single in-memory trie of tens of GB can be replicated (every server holds all of it) as long as it fits; read QPS scales by adding replicas behind a load balancer ([Load Balancing](/chapters/load-balancing)). When it does not fit:

- **Shard by first character(s) / prefix range**: a simple and natural split, since a request needs exactly one shard. Skew is the issue: `s`, `c`, `a` hold far more queries than `x` or `z`. Use a **shard map based on measured query distribution** (for example `a`-`ba` on shard 1, `bb`-`cz` on shard 2), and rebalance as the distribution changes.
- **Hash by prefix of fixed length** (say the first 3 characters) with [consistent hashing](/chapters/consistent-hashing): balances better but loses range locality, which matters little here since each request has a single prefix.
- Short prefixes (1-2 chars) are the hottest and have the fewest distinct values; **precompute and cache them** at the edge, they basically never change.

See [Sharding and Partitioning](/chapters/sharding-partitioning) for the general trade-offs.

### 6.4 Caching

- **Browser**: `Cache-Control: max-age` of a few minutes; the user retyping a prefix is free.
- **CDN/edge**: cache key is the normalized prefix (lowercased, trimmed). Hit rate is very high because prefixes repeat across all users; the top 1-3 character prefixes cover a large share of traffic. TTL of minutes accepts the freshness lag. See [CDN and Object Storage](/chapters/cdn-object-storage).
- **Server**: the in-memory trie *is* the cache. A small LRU for hot prefixes saves the walk.

### 6.5 Ranking, personalization and filtering

- Base score: frequency. Mix in recency (decay), geography/language, and the user's own history (a small per-user overlay merged at request time).
- **Filtering**: remove offensive, legal-takedown and private data (such as personal names or emails) at build time with a blocklist, and re-apply at serve time for urgent removals.
- **Typos**: a fuzzy match (edit distance) over the trie is possible, but expensive; usually delegated to a separate spell-check service.

### 6.6 Availability and failure

If a shard is down, return fewer suggestions or none; search still works ([Graceful Degradation](/chapters/graceful-degradation)). A bad snapshot is rolled back by swapping the pointer to the previous version (keep the last two). Roll out new snapshots to a few servers first (a canary), as in [Canary Releases](/chapters/canary-releases).

## 7. Scaling and bottlenecks

- **Peak QPS**: handled by edge caching plus horizontal replication; the suggest tier is stateless apart from the loaded snapshot.
- **Snapshot size and load time**: compress node structures; load via memory-mapped files so a restart is fast.
- **Hot prefixes**: single-character prefixes will be hit constantly; cache them at all levels.
- **Memory**: cap prefix length, drop long-tail queries (those below a minimum count), store IDs not strings.
- **Observability**: suggestion latency, cache hit ratio at each layer, click-through rate on suggestions (the real quality metric).

## Real-world examples

- **Google Search** and **YouTube** suggest queries from aggregate logs, with strong recency, location and personalization signals, and removal policies for sensitive content.
- **Amazon** uses autocomplete as a product-discovery tool, blending popular queries with catalog categories.
- **Elasticsearch** offers a *completion suggester* built on finite state transducers (FST), an in-memory structure similar to a compressed trie. **Redis** sorted sets are a common quick implementation for smaller datasets.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Top-k per node | Precomputed: O(L) reads, more memory and a build step | Computed at query time: less memory, slow for short prefixes |
| Structure | Trie: compact, shared prefixes | Prefix-to-list hash map: trivial sharding and caching, more memory |
| Freshness | Batch rebuild: simple, stale for hours | Streaming overlay: fresh trends, more moving parts |
| Sharding | By prefix range: locality, skew | By hash of prefix: balanced, no range locality |
| Personalization | Global only: highly cacheable | Per-user: relevant, kills CDN caching |

## Common pitfalls

- Updating the trie on every search: write contention and almost no ranking benefit.
- Ignoring skew in prefix sharding, leaving one shard with a third of the traffic.
- Not debouncing on the client, multiplying QPS by 3-5x and showing out-of-order results. Always discard responses for stale prefixes.
- Making the CDN cache key include user-specific data, which destroys hit rate.
- Forgetting content filtering until a screenshot of an offensive suggestion goes viral.
- Using SQL `LIKE 'prefix%'` at scale: it works with an index for small data but cannot rank by popularity within a prefix efficiently or meet a 100 ms budget across billions of rows.

## Interview questions

### Q: Why store top-k at every trie node instead of computing it on demand?

Without it, answering a short prefix means scanning the whole subtree below it, potentially millions of nodes, per keystroke. Precomputing makes a query O(prefix length + k). The price is memory and a heavier build, which is acceptable because the trie is built offline and queries vastly outnumber updates.

### Q: How do you update the trie when new queries come in?

Not in the request path. Log queries to Kafka, aggregate offline over a time window (with recency decay), build a new trie snapshot and swap it in atomically. For trending topics, add a small streaming overlay merged at read time.

### Q: How would you shard the trie?

By prefix, since a request targets one prefix. Use a shard map derived from measured query distribution to avoid skew, replicate each shard for read throughput, and treat the shortest prefixes as edge-cached constants. Hash-based sharding of a fixed-length prefix is an alternative that balances more evenly.

### Q: How do you get latency under 100 ms?

Layered caching (browser, CDN by prefix, in-memory), no database on the hot path, a small response, client debouncing and request cancellation, and servers placed near users.

### Q: How do you handle trending or breaking queries?

A streaming job computes short-window counts and pushes a small overlay of rising queries; the suggest server merges overlay results with the base trie results. Time-decayed scoring makes recent spikes outrank stale popular queries.

### Q: How would you add typo tolerance?

Run a separate spell-correction stage (edit distance against a vocabulary or a noisy-channel model trained on query logs and "did you mean" clicks), then look up the corrected prefix in the trie as well. Doing a fuzzy trie walk per keystroke is usually too costly.

### Q: What metrics prove it works?

Latency percentiles per layer, cache hit rates, the fraction of searches that begin from a clicked suggestion, keystrokes saved per search, and suggestion zero-result rate.

## Further reading

- Alex Xu, *System Design Interview*, chapter "Design a Search Autocomplete System".
- Elasticsearch documentation, "Completion suggester".
- Manning, Raghavan and Schutze, *Introduction to Information Retrieval*, chapters on dictionaries and tolerant retrieval.
- Redis documentation on sorted sets (`ZRANGEBYLEX`, `ZADD`).

## Hands-on practice

Build a trie-based autocomplete with top-K suggestions per prefix and frequency updates. It exercises the chapter's trie with precomputed top-K, and the offline versus online update trade-off.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `ac.mjs` with a trie node `{children: Map, top: []}` where `top` stores the best K `[term, count]` pairs.
2. Implement `insert(term, count)` that walks the term and updates every node's `top` list (keep it sorted and capped at K=5).
3. Implement `suggest(prefix)` that walks to the prefix node and returns its `top` in O(prefix length).
4. Load at least 50000 terms (generate from combinations of words, with Zipf-like counts) and time 10000 `suggest` calls.
5. Compare with a naive version that scans all terms with `startsWith` and sorts; print both timings.
6. Implement `bump(term)` to increment a count; observe the cost, then batch updates: collect counts for 10 seconds and rebuild offline, and describe the staleness trade-off in `design.md`.
7. Estimate memory with `process.memoryUsage()` before and after loading and extrapolate to 100M queries.

### Done when

- [ ] `suggest` results match the naive scan for 20 random prefixes.
- [ ] The trie is at least 50x faster than the scan at 50k terms.
- [ ] Results are ordered by count and capped at K.
- [ ] `design.md` explains how to shard the trie (by first characters) and how often to rebuild.

### Stretch

- Add typo tolerance for one edit using a bounded edit-distance search.
- Add a per-user recent-searches boost.
