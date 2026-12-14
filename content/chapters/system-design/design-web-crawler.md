---
title: Design Web Crawler
slug: design-web-crawler
category: system-design
order: 13
must: false
xp: 10
summary: "Design a polite, scalable crawler: URL frontier, per-host politeness, deduplication, and recrawl scheduling."
readingMinutes: 14
exercises: []
---

## TL;DR

- A crawler is a loop: **pick a URL, fetch it, parse it, extract links, store content, enqueue new URLs**. The interesting part is doing this for billions of pages without hammering any single site and without fetching the same page twice.
- The heart of the system is the **URL frontier**: a distributed priority queue with two jobs, *priority* (what is worth crawling first) and *politeness* (never hit one host too fast).
- Two kinds of deduplication matter: **URL dedup** (have I seen this URL? a Bloom filter or key-value set) and **content dedup** (is this page a copy of another? a fingerprint such as SimHash).
- Crawling is network-bound and embarrassingly parallel, so partition work **by host** (consistent hashing) so that each worker owns the politeness state of its hosts.
- Hazards are the interview material: spider traps, robots.txt, DNS latency, duplicate content, freshness, and dynamic (JavaScript) pages.

## 1. Requirements

Start every design with the interview framework in [System Design Interview Framework](/chapters/system-design-interview-framework). Clarify the use case first: a crawler feeding a **search engine index**, a **training-data pipeline**, or a **site-specific monitor** have different freshness and coverage needs. Assume a general search-engine crawler.

**Functional**
- Starting from seed URLs, discover and download web pages (HTML first; images and PDFs are extensions).
- Extract outgoing links and add unseen ones to the crawl.
- Store the raw content for a downstream indexer.
- Re-crawl pages periodically to keep them fresh.

**Non-functional**
- **Scalable**: billions of pages, parallel across many machines.
- **Polite**: obey `robots.txt`, rate-limit per host, identify itself with a User-Agent.
- **Robust**: survive malformed HTML, slow or dead servers, infinite link graphs.
- **Extensible**: new content types, new processing steps, without a rewrite.
- **Efficient**: do not waste bandwidth on duplicates.

## 2. Estimates

Practice the method from [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation). Say we want to crawl **1 billion pages per month**.

- Throughput: 10^9 / (30 x 86,400 s) is about **400 pages/s** on average. Plan for a 2x peak, so about 800/s.
- Page size: average roughly 100 KB of HTML (a figure to state as an assumption). Storage: 10^9 x 100 KB = **100 TB per month** of raw content. Compression (typically 3-5x for HTML) and keeping only recent versions cut that substantially.
- Bandwidth: 400 x 100 KB = 40 MB/s, about 320 Mbit/s inbound. That is a handful of machines' worth of network.
- URL set: each page links to perhaps 50 URLs; a URL is about 100 bytes. Tracking 10^10 distinct URLs exactly is about 1 TB. A Bloom filter at 10 bits per element is about 12 GB.

The conclusion that matters: bandwidth is modest, **storage is large, and the bottleneck is politeness and latency**, not CPU. A fetch spends most of its life waiting for DNS and a slow server, so each worker runs hundreds of concurrent fetches (see [Thread Pools and Non-Blocking I/O](/chapters/thread-pools-non-blocking-io)).

## 3. API

A crawler is mostly an internal pipeline, not a public API. The external surface is small:

```
POST /v1/crawl-jobs        { "seeds": ["https://example.com"], "maxDepth": 5, "allowedDomains": [...] }
GET  /v1/crawl-jobs/{id}   -> status, counts of pages fetched / failed / queued
POST /v1/urls:recrawl      { "url": "..." }   // force a refresh
```

Internally the interesting "APIs" are the contracts between stages: the frontier hands out `(url, host, depth, priority)`, the fetcher emits `(url, status, headers, body)`, the parser emits `(url, text, links[])`.

## 4. Data model

| Store | Content | Access pattern | Fit |
|---|---|---|---|
| URL metadata | url, normalized key, last crawl time, ETag/Last-Modified, content hash, fail count, next-crawl time | Point lookups and range scans by "due time" | Wide-column or key-value store (Cassandra, DynamoDB) |
| Raw content | compressed HTML blob keyed by URL hash and crawl time | Write-once, read by indexer | Object storage (S3, HDFS) |
| Robots cache | host -> parsed robots.txt rules, fetched-at, crawl-delay | Hot, small | In-memory per worker + Redis |
| DNS cache | host -> IP, TTL | Hot | In-process |
| Seen set | URL fingerprints | Membership test | Bloom filter + persistent key-value backing |

No cross-row transactions are needed, which is why a sharded NoSQL store suits the metadata (see [SQL vs NoSQL](/chapters/sql-vs-nosql)).

## 5. High-level design

```mermaid
flowchart LR
    Seeds[Seed URLs] --> Frontier[URL Frontier<br/>priority + politeness]
    Frontier --> Fetchers[Fetcher workers<br/>DNS cache, robots check]
    Fetchers --> Web[(The web)]
    Fetchers --> Store[(Content store<br/>object storage)]
    Fetchers --> Parser[Parser / link extractor]
    Parser --> CDedup{Content seen?<br/>SimHash}
    CDedup -- new --> Store
    Parser --> Norm[URL normalizer + filter]
    Norm --> UDedup{URL seen?<br/>Bloom filter + KV}
    UDedup -- new --> Frontier
    Store --> Indexer[Indexer / downstream consumers]
```
*Figure: the crawl loop. The frontier feeds fetchers; parsed links pass through normalization and URL dedup before re-entering the frontier.*

Stage by stage:

1. **Frontier** hands a worker the next URL that is both high priority and whose host is currently allowed to be hit.
2. **Fetcher** resolves DNS (cached), checks `robots.txt` (cached), then performs an HTTP GET with timeouts and a size cap. It uses conditional requests (`If-None-Match`, `If-Modified-Since`) on re-crawls so unchanged pages cost a 304.
3. **Parser** extracts text and links. Run it in a separate pool (or process) from fetchers, because parsing is CPU-bound and fetching is I/O-bound, and malformed HTML can crash a parser. Connect the stages with a queue ([Message Queues and Kafka Basics](/chapters/message-queues-kafka-basics)) so that a slow parser backs up the queue instead of stalling fetches.
4. **Content dedup** drops pages that are near-copies.
5. **URL normalizer and filter** canonicalize links, drop disallowed schemes and domains.
6. **URL dedup** keeps only unseen URLs, which go to the frontier.

## 6. Deep dives

### 6.1 The URL frontier

A plain FIFO queue gives a **breadth-first crawl**, which is a reasonable default, but it has two problems: it ignores importance, and it will send thousands of consecutive requests to one host (because a page's links are mostly on its own site). The classic fix (the Mercator design) is a two-tier queue structure:

```mermaid
flowchart TB
    In[New URLs] --> Prio[Prioritizer<br/>assigns priority 1..N]
    Prio --> F1[Front queue: high]
    Prio --> F2[Front queue: medium]
    Prio --> F3[Front queue: low]
    F1 & F2 & F3 --> Sel[Biased selector<br/>favors high priority]
    Sel --> Map[Host router<br/>hash host to back queue]
    Map --> B1[Back queue: host A]
    Map --> B2[Back queue: host B]
    Map --> B3[Back queue: host C]
    B1 & B2 & B3 --> Heap[Min-heap keyed by<br/>next-allowed-fetch time]
    Heap --> W[Fetcher worker]
```
*Figure: front queues encode priority; back queues enforce politeness, one queue per host, with a heap telling workers which host is next eligible.*

- **Front queues (priority).** A prioritizer scores each URL: PageRank-like importance, depth, domain authority, how often the page changes. URLs land in one of N queues; a selector picks from higher queues more often.
- **Back queues (politeness).** Each back queue holds URLs for *one host* only. A heap stores, for each back queue, the earliest time the host may be contacted again. A worker pops the host with the smallest time, sleeps until it is due, fetches one URL, then pushes the host back with `now + delay`. The delay is the host's `Crawl-delay` or an adaptive value, for example 10x the last response time, so a slow server automatically gets less load.
- **Persistence.** The frontier is huge, so keep the bulk on disk and a small in-memory buffer at each end. It must survive restarts, so persist it, for example in Kafka topics partitioned by host or in a database.

### 6.2 Partitioning work

Assign each host to exactly one crawler node using [consistent hashing](/chapters/consistent-hashing). That node owns the host's politeness timer, its robots.txt cache and its DNS cache, so no cross-node coordination is needed for politeness. When a node joins or dies, only a fraction of hosts move. Newly discovered links for a host owned by another node are forwarded to that node's frontier (via the queue topic for that partition).

Hot hosts (a giant site with billions of pages) are limited by politeness anyway: even if one host owns 10^8 pages, you may only fetch 1-10 per second from it, so one node is enough. Extremely large sites are crawled slowly by design.

### 6.3 URL deduplication

Before enqueuing, normalize the URL: lowercase scheme and host, remove default ports and fragments (`#section`), resolve `..` and `.` path segments, sort or strip tracking query parameters (`utm_*`), decode unnecessarily escaped characters. Then test membership.

- **Exact set** in a distributed key-value store: correct, but about 1 TB for 10^10 URLs.
- **Bloom filter**: a bit array plus k hash functions; about 10 bits per URL gives roughly a 1% false-positive rate. A false positive means a **new URL is wrongly skipped**; there are never false negatives. For a crawler, losing 1% of pages at the margin is acceptable, which is why Bloom filters are the usual answer. Keep one per partition (hosts are partitioned, so URL sets are too).

```js
// Minimal Bloom filter using two base hashes (double hashing).
const crypto = require("node:crypto");

class Bloom {
  constructor(bits, k) {
    this.bits = bits; this.k = k;
    this.arr = new Uint8Array(Math.ceil(bits / 8));
  }
  _hashes(s) {
    const d = crypto.createHash("sha256").update(s).digest();
    const h1 = d.readUInt32BE(0), h2 = d.readUInt32BE(4);
    return Array.from({ length: this.k }, (_, i) => (h1 + i * h2) % this.bits);
  }
  add(s) { for (const b of this._hashes(s)) this.arr[b >> 3] |= 1 << (b & 7); }
  has(s) { return this._hashes(s).every((b) => this.arr[b >> 3] & (1 << (b & 7))); }
}

const seen = new Bloom(10_000_000, 7);
seen.add("https://example.com/a");
console.log(seen.has("https://example.com/a"), seen.has("https://example.com/b")); // true false (almost surely)
```

### 6.4 Content deduplication

Many distinct URLs serve the same or nearly the same content (mirrors, print views, session IDs in URLs, boilerplate). A cryptographic hash of the body detects *exact* duplicates cheaply. For *near*-duplicates use a **locality-sensitive fingerprint** such as **SimHash**: a 64-bit fingerprint where similar documents have a small Hamming distance. Pages within about 3 bits are treated as duplicates. Store fingerprints in a lookup structure that supports Hamming-distance queries (permuted tables). Skip indexing duplicates; still follow their links.

### 6.5 Politeness and robots.txt

- Fetch `/robots.txt` once per host and cache it (for about 24 hours). Obey `Disallow` and `Crawl-delay`. Re-check it on expiry.
- Send an honest `User-Agent` with a contact URL so site owners can reach you.
- Limit concurrent connections per host (typically 1). Back off exponentially on 429 and 5xx responses, the same way clients do in [Timeouts, Retries and Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).
- A site that returns errors repeatedly gets its priority demoted.

### 6.6 Spider traps and bad pages

- **Infinite traps**: calendars (`?month=next` forever), session IDs, endlessly generated path segments (`/a/b/a/b/...`). Mitigate with a **maximum URL length**, a **maximum depth**, a **cap on pages per host/path pattern**, and detecting repeating path segments.
- **Huge or slow responses**: cap the body size (for example 10 MB), use connect and total timeouts, and a read-idle timeout.
- **Wrong content type**: check `Content-Type` and sniff; skip binaries you do not process.
- **Soft 404s**: pages returning 200 with "not found" text; content fingerprinting catches many of them.

### 6.7 Freshness (recrawl)

The web changes at wildly different rates: a news homepage every minute, an old blog never. Estimate each page's change rate from its history (did the content hash differ at the last N crawls?) and schedule `nextCrawl` accordingly: frequently changing pages get shorter intervals. Use conditional GET to make a no-change recrawl cheap. A scheduler scans the metadata store for `nextCrawl <= now` and feeds the frontier; this is why metadata is indexed by due time.

### 6.8 Dynamic (JavaScript) pages

A plain HTTP fetch sees only the initial HTML. Single-page apps need a headless browser to render, which is 10-100x more expensive. Use a tiered approach: fetch plain HTML first, detect pages that are mostly empty shells, and send only those to a separate, smaller rendering pool.

## 7. Scaling and bottlenecks

- **DNS** is a hidden bottleneck: a synchronous lookup per URL can dominate latency. Run a local caching resolver, cache aggressively, and do lookups asynchronously.
- **Frontier throughput**: partition by host, batch operations, keep hot sections in memory.
- **Storage growth**: compress, store only changed versions, and tier old data to cold storage ([CDN and Object Storage](/chapters/cdn-object-storage)).
- **Failures**: workers are stateless except for the frontier and politeness timers, so a dead node's hosts are reassigned through the consistent-hash ring; the frontier is persisted, so work is not lost. Treat the fetch as at-least-once and make storing a page idempotent (key by URL hash plus content hash; see [Idempotency](/chapters/idempotency)).
- **Monitoring**: pages/s, error rate by class, queue depth per partition, per-host latency, duplicate rate (see [Logging, Metrics and Tracing](/chapters/logging-metrics-tracing)).

## Real-world examples

- **Googlebot** and **Bingbot** crawl adaptively: crawl rate adjusts to server health, and site owners can request limits through webmaster tools.
- **Common Crawl** publishes open monthly crawls of billions of pages as WARC files on object storage; many LLM training sets derive from it.
- **Mercator** (Heydon and Najork, 1999) introduced the front/back-queue frontier, still the template for textbook answers.
- **Apache Nutch** is an open-source crawler on Hadoop; **Scrapy** (Python) and **Heritrix** (Internet Archive) are other widely used ones.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Traversal | BFS: broad, simple, finds important pages early | Priority/focused crawl: better value per fetch, more scoring work |
| URL dedup | Exact set: no false positives, 100x the memory | Bloom filter: tiny, may skip ~1% of new URLs |
| Content dedup | Exact hash: cheap, misses near-copies | SimHash: catches near-dupes, costlier lookup |
| Coordination | Central frontier: simple, becomes a bottleneck | Host-partitioned frontier: scales, needs forwarding of links |
| Rendering | HTTP only: cheap, misses SPA content | Headless browser: complete, very expensive |
| Freshness | Uniform recrawl: simple, wastes bandwidth | Adaptive recrawl: efficient, needs change history |

## Common pitfalls

- Ignoring `robots.txt` or politeness: gets you blocked or sued, and can take small sites down.
- Not normalizing URLs, so `/a`, `/a/`, `/a#x` and `/a?utm_source=x` are crawled as four pages.
- No spider-trap defenses: one calendar page can fill the frontier forever.
- Blocking DNS resolution on the event loop or a small thread pool.
- Putting fetch and parse in the same process and pool, so a CPU-heavy parse stalls I/O.
- Treating the frontier as only a queue and forgetting persistence, so a restart loses the crawl.
- Using a Bloom filter that cannot be resized: size it for the expected URL count up front, or use a scalable variant.

## Interview questions

### Q: How do you make sure the crawler does not overload a single website?

Per-host back queues plus a heap of next-allowed-fetch times. Each host maps to one back queue owned by one worker (via consistent hashing), so the worker can enforce a minimum delay between requests to that host, honoring `Crawl-delay` and adapting to response times. Limit to one concurrent connection per host.

### Q: How do you avoid crawling the same URL twice at billion scale?

Normalize URLs, then check a Bloom filter (about 10 bits per URL, ~1% false positives) backed by a persistent key-value store for confirmation or periodic rebuild. Partition the filter by host hash so each node holds only its slice. The false positives cost a tiny fraction of coverage; false negatives never occur.

### Q: How would you detect near-duplicate pages?

Compute a SimHash of the page's shingles or tokens, a 64-bit fingerprint where similar texts differ in few bits. Treat pages within a small Hamming distance (such as 3) as duplicates. Exact duplicates can use a plain SHA-256 of the body first because it is cheaper.

### Q: Why partition by host rather than by URL hash?

Politeness state (timers, robots rules, DNS entry, connection pool) is per host. If URLs of one host were spread over all nodes, they would need distributed coordination to honor rate limits. Host partitioning keeps that state local and also improves connection reuse.

### Q: DFS or BFS?

BFS (or best-first by priority), because DFS can descend into one site's deep link chain or a trap, and it gives poor coverage per unit time. BFS tends to find high-quality pages early since important pages are close to the seeds.

### Q: How do you handle a worker crashing mid-crawl?

The frontier is persistent and a URL is only removed after the fetch result is recorded (lease and acknowledge, as with a queue's visibility timeout). On a crash the lease expires and the URL is retried. Processing is idempotent by URL key, so a duplicate fetch only wastes bandwidth. The consistent-hash ring reassigns the dead node's hosts.

### Q: How do you keep content fresh without recrawling everything?

Track each URL's observed change frequency and schedule the next crawl proportionally, use conditional GET so unchanged pages cost a 304, and prioritize important pages (news, high-traffic) for shorter intervals. Sitemaps and `lastmod` hints can supplement.

### Q: How do you crawl JavaScript-heavy sites?

Detect pages whose raw HTML lacks content and route them to a separate headless-browser pool (such as Chromium via Puppeteer). Keep it small and rate-limited because it is far more expensive per page.

## Further reading

- Heydon and Najork, "Mercator: A Scalable, Extensible Web Crawler" (1999).
- Brin and Page, "The Anatomy of a Large-Scale Hypertextual Web Search Engine" (1998), the crawler section.
- Manku, Jain and Das Sarma, "Detecting Near-Duplicates for Web Crawling" (WWW 2007), SimHash at Google.
- RFC 9309, *Robots Exclusion Protocol*.
- Alex Xu, *System Design Interview*, chapter "Design a Web Crawler".
- Common Crawl documentation (commoncrawl.org).

## Hands-on practice

Write a polite single-machine crawler with a frontier queue, URL normalization, dedup, and per-host rate limiting, and run it against a local fake site. It exercises the chapter's frontier, politeness, and duplicate detection.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `site.mjs`, a local `node:http` server generating 500 pages with random links among them (including duplicates, fragments like `#x`, and a few relative URLs and loops).
2. Create `crawl.mjs` with a frontier array, a `seen` Set, and `normalize(url, base)` that resolves relatives, drops fragments, lowercases the host, and strips trailing slashes.
3. Extract links with a simple regex over `href="..."` and enqueue unseen ones.
4. Implement politeness: a per-host `nextAllowedAt` timestamp so requests to one host are at least 100 ms apart, while hosts are interleaved.
5. Add concurrency of 8 workers using `Promise` loops and a depth limit.
6. Add content dedup: hash each page body with SHA-256 and skip link extraction for duplicate content.
7. Print pages crawled, duplicates skipped, and total time; compute pages/sec and extrapolate to 1 billion pages in `design.md`.

### Done when

- [ ] Every reachable page is fetched exactly once.
- [ ] Loops and fragment variants do not cause refetches.
- [ ] Request spacing per host is at least your configured delay (log timestamps to check).
- [ ] `design.md` explains how to partition the frontier by host across machines.

### Stretch

- Respect `robots.txt` served by your fake site.
- Add a Bloom filter for the `seen` set and measure the false positive rate.
