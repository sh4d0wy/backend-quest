---
title: Back-of-the-Envelope Estimation
slug: back-of-the-envelope-estimation
category: system-design
order: 2
must: true
xp: 20
summary: Turn users and features into QPS, storage and bandwidth in two minutes, so that numbers, not guesses, choose your architecture.
readingMinutes: 17
exercises: []
---

## TL;DR

- Estimation answers one question: **"is this a one-box problem or a distributed problem?"** You are after the order of magnitude, not the third digit.
- Memorise a few anchors: **86,400 seconds per day (call it 100K)**, powers of two and ten for bytes, and the rough **latency numbers** (RAM about 100 ns, SSD about 100 microseconds, datacenter round trip about 0.5 ms, cross-continent about 150 ms).
- The core pipeline: **users, then actions per user per day, then QPS (average and peak), then bytes per action, then storage per day/year and bandwidth**.
- Use **round numbers** (1M, 10K, 100 bytes) and say your assumptions out loud. Use powers of ten to keep arithmetic painless.
- Always **end with a decision**: "5K write QPS fits one primary; 200 TB in 5 years needs sharding."
- Rules of thumb: peak is 2 to 5 times average; a single well-tuned relational DB handles on the order of **thousands to low tens of thousands of simple queries per second**; Redis handles on the order of **100K ops/s per node**; one commodity server holds a few TB on disk.

## Why estimate at all

Without numbers, architecture is superstition. Consider two designs for "store 1M URL mappings": both are correct. But "store 1 trillion mappings at 100K writes per second" needs partitioning, and a 10 TB working set will not fit a single cache. The estimate separates the designs.

In interviews, estimation also shows you have **quantitative judgment**: you can find which resource will saturate first (CPU, memory, disk, network or database connections), which is the skill needed in capacity planning in real jobs. See how it slots into the overall flow in [System Design Interview Framework](/chapters/system-design-interview-framework).

## Numbers to memorise

### Time

| Unit | Value | Handy approximation |
|------|-------|---------------------|
| 1 day | 86,400 s | about 10^5 s |
| 1 month | about 2.6 million s | about 2.5 x 10^6 s |
| 1 year | about 31.5 million s | about 3 x 10^7 s |

So **1M events per day is about 12 per second** (10^6 / 10^5 = 10, rounding up gives 12). 100M per day is about 1,200 per second. 1B per day is about 12,000 per second.

### Data sizes

| Power | Exact (binary) | Approx | Name |
|-------|----------------|--------|------|
| 2^10 | 1,024 | 10^3 | KB |
| 2^20 | 1,048,576 | 10^6 | MB |
| 2^30 | about 1.07 x 10^9 | 10^9 | GB |
| 2^40 | about 1.1 x 10^12 | 10^12 | TB |
| 2^50 | about 1.13 x 10^15 | 10^15 | PB |

Typical object sizes to anchor on:

| Thing | Rough size |
|-------|-----------|
| A char in ASCII / UTF-8 (English) | 1 byte |
| A 64-bit integer, timestamp | 8 bytes |
| A UUID (binary / text) | 16 bytes / 36 bytes |
| A tweet-like text post, metadata included | 300 bytes to 1 KB |
| A database row for a simple entity | 100 bytes to 1 KB |
| A web page HTML | about 100 KB |
| A compressed photo (phone, resized) | 200 KB to 2 MB |
| 1 minute of video at 1080p, compressed | about 50 to 100 MB (5 to 10 Mbps) |
| 1 minute of 128 kbps audio | about 1 MB |

### Latency numbers

Popularised by Jeff Dean and Peter Norvig. Exact values drift with hardware, so remember the **ratios**:

| Operation | Approximate time |
|-----------|------------------|
| L1 cache reference | 1 ns |
| Main memory reference | 100 ns |
| Compress 1 KB with a fast codec | a few microseconds |
| Read 1 MB sequentially from RAM | tens of microseconds |
| SSD random read | 10 to 100 microseconds |
| Round trip inside a datacenter | about 0.5 ms |
| Read 1 MB sequentially from SSD | about 100 to 200 microseconds (NVMe) up to 1 ms (SATA) |
| HDD seek | about 5 to 10 ms |
| Round trip California to Netherlands | about 150 ms |

Takeaways: memory is roughly 1000x faster than SSD for random access, SSD is about 100x faster than spinning disk seeks, and the network round trip between continents dwarfs everything. This is why we cache ([Caching Strategies](/chapters/caching-strategies)), keep data close to users ([CDN and Object Storage](/chapters/cdn-object-storage)), and avoid chatty cross-region calls.

### Where the time goes

```mermaid
flowchart LR
    R[Request] -->|0.5 ms| A[App server]
    A -->|0.1 ms| C[(Redis cache)]
    A -->|1-5 ms| D[(Database, SSD)]
    A -->|150 ms| X[Other region]
    C -.->|hit ratio decides| D
```
*Figure: a cache hit costs about a tenth of a millisecond, a database query a few milliseconds and a cross-region call about 150 ms, so cutting hops matters more than micro-optimising code.*

### Availability

| Availability | Downtime per year | Per month |
|--------------|-------------------|-----------|
| 99% | 3.65 days | 7.3 hours |
| 99.9% | 8.76 hours | 43.8 minutes |
| 99.99% | 52.6 minutes | 4.4 minutes |
| 99.999% | 5.26 minutes | 26 seconds |

## The estimation pipeline

```mermaid
flowchart TD
    A[Total users<br/>and daily active users] --> B[Actions per DAU per day<br/>reads and writes separately]
    B --> C[Requests per day]
    C --> D[Average QPS<br/>= per day / 86,400]
    D --> E[Peak QPS<br/>= average x 2 to 5]
    C --> F[Bytes per request<br/>or per stored item]
    F --> G[Storage per day / year<br/>x replication factor]
    F --> H[Bandwidth<br/>= peak QPS x bytes]
    E --> I{Decision}
    G --> I
    H --> I
    I --> J[One node? Replicas? Shard? CDN? Cache?]
```
*Figure: from user counts to an architecture decision. Every branch ends in the decision node.*

### Step by step

1. **Pin the user numbers.** Total registered users vs **daily active users (DAU)**. A common assumption is DAU = 10 to 50% of registered users, depending on product stickiness.
2. **Split actions into reads and writes.** Social products are read-heavy (reads outnumber writes by 10x to 1000x); logging and metrics ingestion are write-heavy.
3. **Convert to QPS.** Requests per day divided by 86,400; use 100,000 for easy mental maths and be explicit that it rounds.
4. **Apply a peak factor.** Traffic is not uniform. Evenings, sale events and launches spike. 2x to 3x is a typical daily peak; special events (a cricket final, Black Friday) can be 10x or more, which is a capacity planning conversation in itself.
5. **Estimate bytes per item** and multiply for storage. Include **metadata, indexes and replication**: 3 replicas triple raw storage; indexes add 20 to 100% in a relational DB.
6. **Estimate bandwidth** as bytes per second at peak, both ingress and egress. Egress is usually what you pay for.
7. **Estimate memory for caches** using the 80/20 rule: if 20% of the items serve 80% of reads, cache that 20% of daily-accessed data.
8. **Conclude** with an architecture consequence.

## Worked example 1: URL shortener

Assumptions (state them!): 100M new URLs per month, read:write = 100:1, 5-year retention, 500 bytes per record (code, long URL, timestamps, owner).

**Writes**
- 100M / month, with 1 month = 2.5M seconds gives about **40 writes/s** average. Peak at 3x is about 120 writes/s.

**Reads**
- 100 x 40 = **4,000 reads/s** average; peak 3x = about **12,000 reads/s**.

**Storage**
- 100M x 12 months x 5 years = 6B records.
- 6B x 500 bytes = 3 x 10^12 bytes = **3 TB**. Even with 3x replication, that is 9 TB: fits a handful of nodes.

**Cache**
- 80/20: if each day sees about 4,000 x 86,400 = 350M reads, and say 20% of URLs are hot, cache the hot slice. If a hot URL is looked up a lot, the working set is far smaller than the full 3 TB. A single Redis node with 64 GB RAM is plausible.

**Bandwidth**
- Response is a redirect of about 500 bytes. 12,000/s x 500 B = 6 MB/s: nothing.

**Conclusion:** QPS is small, storage is small. One primary plus replicas and a cache is enough. The interesting problems are **unique ID generation** and **availability**, not raw scale. Full design in [Design URL Shortener](/chapters/design-url-shortener).

## Worked example 2: photo-sharing feed

Assumptions: 500M registered users, 100M DAU, each uploads 0.1 photos per day on average (10M uploads/day) and views 100 photos/day (10B views/day). Average photo after resizing: 300 KB, plus 3 resized variants totalling 200 KB more, so 500 KB per upload.

**Upload QPS:** 10M / 10^5 = **100/s** average, peak about 300/s.

**View QPS:** 10B / 10^5 = **100,000/s** average, peak about 300,000/s. These requests are served mostly by the CDN.

**Storage per day:** 10M x 500 KB = 5 TB/day. Per year: about **1.8 PB**. With 3x replication (or about 1.5x with erasure coding): 5 to 5.4 PB/year. That is object-storage territory, not a database.

**Egress bandwidth at peak:** 300K views/s x 200 KB average delivered size = 60 GB/s = about 480 Gbps. No origin server farm handles that economically; the **CDN** must absorb the vast majority.

**Metadata:** 10M rows/day x 1 KB = 10 GB/day = 3.6 TB/year in the database: manageable with sharding after a couple of years.

**Conclusion:** Blobs in object storage plus CDN. Metadata in a sharded DB. The feed itself becomes the expensive part (see [Design News Feed](/chapters/design-news-feed)).

## Worked example 3: chat system

Assumptions: 500M DAU, 40 messages sent per user per day, average message 100 bytes, 1 year of retention in hot storage.

- Messages per day: 500M x 40 = 20B. QPS: 20B / 10^5 = **200,000/s** average; peak about 500,000/s.
- Storage: 20B x 100 B = 2 TB/day, about **730 TB/year** before replication; about 2.2 PB with 3 replicas.
- Concurrent connections: if 10% of DAU are online at once = 50M WebSocket connections. At about 100K connections per well-tuned server (memory and file-descriptor limits), that is **500 chat servers** just for connection holding. Memory: 50M connections x 10 KB = 500 GB across the fleet.

**Conclusion:** the connection layer is a first-class scaling problem, and the message store needs a write-optimised, horizontally partitioned database. See [Design Chat System](/chapters/design-chat-system).

## A small calculator in Node.js

Practice with a script so that you internalise the pipeline. This one takes the inputs and prints the key outputs:

```js
// estimate.js: run with: node estimate.js
const SECONDS_PER_DAY = 86_400;

function estimate({ dau, readsPerUser, writesPerUser, bytesPerWrite, retentionYears, peakFactor = 3, replication = 3 }) {
  const writesPerDay = dau * writesPerUser;
  const readsPerDay = dau * readsPerUser;
  const avgWriteQps = writesPerDay / SECONDS_PER_DAY;
  const avgReadQps = readsPerDay / SECONDS_PER_DAY;
  const bytesPerDay = writesPerDay * bytesPerWrite;
  const rawStorage = bytesPerDay * 365 * retentionYears;
  return {
    avgWriteQps: Math.round(avgWriteQps),
    peakWriteQps: Math.round(avgWriteQps * peakFactor),
    avgReadQps: Math.round(avgReadQps),
    peakReadQps: Math.round(avgReadQps * peakFactor),
    storageTB: +(rawStorage / 1e12).toFixed(1),
    storageTBReplicated: +((rawStorage * replication) / 1e12).toFixed(1),
    ingressMBpsPeak: +((avgWriteQps * peakFactor * bytesPerWrite) / 1e6).toFixed(2),
  };
}

console.log(estimate({ dau: 100e6, readsPerUser: 100, writesPerUser: 0.1, bytesPerWrite: 500e3, retentionYears: 5 }));
```

Using decimal units (10^3) in the script is fine; the difference from binary units is under 10% at TB scale and never changes a decision.

## Reading the numbers: when does each tool kick in

These are rough, but you should have them on the tip of your tongue. Real capacity depends on hardware, query shape and tuning, so say "on the order of".

| Resource | Rough single-node capacity | What it implies |
|----------|---------------------------|-----------------|
| Web/app server (Node.js, typical JSON API) | hundreds to a few thousand req/s per core-ish, depends on work done | Handful of instances per 10K QPS; stateless, scale horizontally |
| Relational DB (Postgres/MySQL), simple indexed reads | thousands to tens of thousands of QPS | Add replicas and caching beyond this |
| Relational DB writes | thousands of QPS, bounded by disk fsync, indexes, locking | Beyond about 10K sustained writes per second, consider [sharding](/chapters/sharding-partitioning) or an LSM-based store ([B-tree vs LSM](/chapters/btree-vs-lsm-storage)) |
| Redis single node | about 100K ops/s (more with pipelining) | One node covers many caches; shard via [distributed caching](/chapters/distributed-caching) beyond RAM or ops limits |
| Kafka broker | hundreds of MB/s throughput per broker | Partitions spread load; see [Kafka basics](/chapters/message-queues-kafka-basics) |
| SSD | several hundred thousand IOPS (NVMe), 1 to 7 GB/s sequential | Rarely the first bottleneck for small data |
| 10 Gbps NIC | about 1.2 GB/s | Large media egress saturates this quickly |
| TCP connections per server | tens to hundreds of thousands, limited by memory and file descriptors | Chat/WebSocket fleets sized by connections, not QPS |

A useful follow-up question is "how many servers?": divide peak QPS by per-node capacity, add headroom (run at 50 to 70% of capacity), and add N+1 or N+2 for failure tolerance across zones.

## Tips for doing this live

1. **Round aggressively.** 86,400 becomes 100,000; 365 becomes 400 when it helps; 2.5M seconds in a month. Say "roughly."
2. **Use scientific notation** in your head: 10M x 500 KB = 10^7 x 5 x 10^5 = 5 x 10^12 = 5 TB.
3. **Write units next to every number.** Most arithmetic errors are unit errors (bits vs bytes; KB vs MB; per day vs per second).
4. **State assumptions before computing**, so the interviewer can adjust them rather than fail the answer.
5. **Sanity check**: a result of 3 PB for a text-only app should alarm you.
6. **Do not spend more than 3 to 5 minutes.** The goal is a decision.
7. **Estimate the dominant cost only.** Do not compute bandwidth for a text app, or storage for an ephemeral system.

## Real-world examples

- **Capacity planning at scale companies**: teams estimate peak events (Prime Day, Singles' Day, IPL finals streaming) and provision or pre-warm for multiples of normal traffic. Load tests (see [Load Testing](/chapters/load-testing)) validate the estimates.
- **WhatsApp-style connection sizing**: the engineering talks about holding on the order of a million connections on a single server, which shows that connection count, not QPS, drives fleet size for messaging.
- **Cloud bills**: egress bandwidth is often the largest line item for media products, which is why CDNs and compression (WebP/AVIF, adaptive bitrate video) matter economically, and why estimating bandwidth is not academic.
- **Back-pressure in analytics pipelines**: log volume estimates (events per second x bytes) determine the Kafka partition count and retention disk size.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Round-number estimates | Fast, communicates order of magnitude, hard to get lost | Can hide a 2x error; fine unless the decision is near a threshold |
| Peak factor 2 to 3x | Reasonable headroom | Underestimates flash events; use a bigger factor for launches or sales |
| Plan for 5-year growth | Avoids a migration crisis | Over-provisioning cost; better to design for 10x and know how to reach 100x |
| Counting replication in storage | Realistic cost | More arithmetic; omitting it is a common 3x error |
| Over-precise estimation | Looks rigorous | Wastes the interview; false precision on guessed inputs |

## Common pitfalls

1. **Forgetting peak vs average.** Systems die at peak. A design that handles the average will fall over at 5 PM.
2. **Mixing bits and bytes.** Network is usually in bits per second (Gbps); storage in bytes. 1 Gbps is about 125 MB/s.
3. **Ignoring replication and indexes** when computing storage.
4. **Ignoring read vs write split.** A "10K QPS" number means nothing until you know how many are writes.
5. **Assuming a single machine does what a benchmark brochure says.** Real workloads have contention, GC, network hops; apply a derating factor.
6. **Skipping the conclusion.** The estimate must map to a design decision.
7. **Estimating things that do not matter.** For a payment system, QPS may be tiny; correctness is the constraint, not throughput.
8. **Treating averages as sufficient** when sizing for tail latency (see [Latency Percentiles](/chapters/latency-percentiles)).
9. **Cache sizing without a working set.** Do not cache "all of it"; estimate the hot subset.

## Interview questions

### Q: How many seconds are in a day, and why does it matter?

86,400, usually rounded to 100,000 for mental maths. It converts "per day" figures into per-second QPS: 1M requests per day is roughly 12 per second, 1B per day is roughly 12K per second. Almost every estimate starts with this conversion.

### Q: Estimate the storage needed for 1 billion users, each with a 1 KB profile and a 200 KB profile picture.

Profiles: 10^9 x 1 KB = 1 TB of structured data, which fits sharded relational or key-value storage. Pictures: 10^9 x 200 KB = 200 TB. With 3x replication that is 600 TB, stored in object storage and served via CDN. The decision: metadata in a database, images in blob storage, with the CDN handling egress. Mention that thumbnails multiply storage by about 1.3 to 1.5.

### Q: A service has 50M DAU, each makes 20 requests per day. What QPS do you provision for?

Requests per day: 50M x 20 = 1B. Average QPS: 1B / 10^5 = about 10K. Peak, 3x: about 30K. Then provision with headroom (nodes at about 60% utilisation) and N+1 redundancy, so if one app server handles about 1K QPS for this workload, run around 50 to 60 across zones. Also ask for the read:write split because it changes the data tier more than the app tier.

### Q: How would you estimate the number of servers for a chat system's connection layer?

Find concurrent connections (for example 10% of 500M DAU = 50M). Divide by connections per server, limited by memory (for example 10 KB per connection) and file descriptors; with about 100K per server, you need about 500 servers plus headroom and zone redundancy. Mention heartbeat traffic and reconnection storms after a deploy or outage.

### Q: What is the difference between throughput and latency, and how do they interact in estimation?

Throughput is work per unit time (QPS, MB/s); latency is time per operation. By Little's law, concurrency = throughput x latency. If you need 10K QPS and each request takes 50 ms, you need about 500 requests in flight at once, which tells you thread, connection-pool or worker counts (see [Connection Pooling](/chapters/connection-pooling)). Increasing latency under load (queueing) reduces effective throughput.

### Q: When is an estimate "good enough"?

When a factor-of-two error would not change the architecture decision. If your estimate says 20 TB and the single-node limit is 2 TB, it will not matter whether the truth is 10 or 40 TB. Only do more work when your number is near a threshold.

### Q: How do you size a cache?

Estimate the daily unique data accessed and the skew. If 20% of keys serve 80% of reads, cache about 20% of daily-accessed data (or less, if skew is stronger). Multiply item count by item size plus overhead (Redis per-key overhead is on the order of tens of bytes to 100+ bytes), and compare with RAM per node. Then decide between one node, a replicated pair, or a [distributed cache](/chapters/distributed-caching). Check the expected hit ratio, because the miss rate is what the database must absorb.

## Further reading

- Jeff Dean, "Numbers Everyone Should Know" (from his 2009 talks) and Peter Norvig, "Teach Yourself Programming in Ten Years" (latency table).
- Colin Scott, "Latency Numbers Every Programmer Should Know" (interactive, shows how the numbers change over time).
- Alex Xu, *System Design Interview*, chapter "Back-of-the-envelope estimation".
- Brendan Gregg, *Systems Performance*, for how real resource limits show up under load.
- Related chapters: [System Design Interview Framework](/chapters/system-design-interview-framework), [Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling), [Load Testing](/chapters/load-testing).

## Hands-on practice

Estimate a service you invent (a photo-sharing app) on paper and in a tiny script, then check your numbers against a real measurement. This exercises the chapter's core habit: turning users into QPS, storage and bandwidth with round numbers, and sanity-checking the result.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Write down assumptions in `estimate.md`: 50M DAU, 2 uploads per user per day, 20 views per user per day, 2 MB average photo, 5-year retention.
2. Create `estimate.mjs` with one `const` per assumption and compute write QPS, peak QPS (use 3x average), read QPS, daily and 5-year storage, and egress bandwidth in Gbit/s. Print each with a unit.
3. Round every result to one significant figure by hand in `estimate.md` and note which numbers you would defend in an interview.
4. Measure something real to calibrate: time 100000 `JSON.stringify` calls of a 1 KB object with `performance.now()` and derive ops/sec per core; use it to estimate how many app servers your peak QPS needs.
5. Measure disk too: write a 500 MB file with `node:fs` streams, time it, and compute MB/s. Compare with your storage-write estimate.
6. List the three largest cost or bottleneck drivers (storage, egress, QPS) and state which assumption, if doubled, hurts most.

### Done when

- [ ] The script prints write QPS, read QPS, peak QPS, 5-year storage and egress with units.
- [ ] Your hand-rounded numbers match the script to within a factor of 2.
- [ ] You have one measured number (ops/sec or MB/s) from your own machine feeding the server-count estimate.
- [ ] `estimate.md` names the top bottleneck and the assumption it is most sensitive to.

### Stretch

- Redo the estimate for a chat app with 10 percent concurrent users on persistent connections and compute memory per connection.
- Add a sensitivity table: vary read/write ratio from 10:1 to 1000:1.
