---
title: System Design Interview Framework
slug: system-design-interview-framework
category: system-design
order: 1
must: true
xp: 20
summary: A repeatable 45-minute structure for any design question, from requirements to bottlenecks, so you never stare at a blank whiteboard.
readingMinutes: 18
exercises: []
---

## TL;DR

- A system design interview is a **conversation about trade-offs**, not a quiz with one right answer. The interviewer scores how you structure ambiguity, how you reason about scale, and whether you can defend your choices.
- Use a fixed skeleton every time: **requirements, estimates, API, data model, high-level design, deep dives, scaling and bottlenecks, wrap-up**. A skeleton frees your attention for the interesting decisions.
- **Clarify before you draw.** Spend the first 5 to 7 minutes on functional requirements, non-functional requirements (latency, availability, consistency, scale) and explicit non-goals.
- Start with the **simplest design that could work** (client, load balancer, stateless app servers, one database), then evolve it where the numbers say it breaks. Do not open with Kafka, Cassandra and Kubernetes.
- Every decision has a price. Say it out loud: "I choose X over Y because the workload is read-heavy; the cost is Z."
- Drive the conversation. Propose the deep dives yourself, and check in with the interviewer instead of monologuing for 40 minutes.

## What the interviewer is actually grading

Design questions ("design a URL shortener", "design WhatsApp") are deliberately under-specified. The product is not the point. The interviewer is looking for signals:

| Signal | What it looks like in practice |
|--------|--------------------------------|
| Problem scoping | You ask questions, pin down requirements and cut scope instead of designing everything. |
| Structured thinking | You follow an order, state your plan, and can be interrupted and resume. |
| Quantitative sense | You estimate traffic and storage and let the numbers choose the architecture. See [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation). |
| Breadth of building blocks | You know when to reach for a cache, a queue, a CDN, sharding, replication. |
| Depth | In one or two areas you go down to data structures, failure modes and consistency. |
| Trade-off reasoning | You compare alternatives and name what you give up. |
| Communication | You think aloud, use the whiteboard well, and take hints gracefully. |

Notice what is **not** on the list: remembering the "official" architecture of a company. There is no official answer. A correct design with a clear justification beats a fashionable one that you cannot defend.

## The framework at a glance

```mermaid
flowchart LR
    A[1. Requirements<br/>functional + non-functional] --> B[2. Estimates<br/>QPS, storage, bandwidth]
    B --> C[3. API<br/>endpoints and contracts]
    C --> D[4. Data model<br/>entities, access patterns, DB choice]
    D --> E[5. High-level design<br/>boxes and arrows]
    E --> F[6. Deep dives<br/>2-3 hardest components]
    F --> G[7. Scale and bottlenecks<br/>failures, hot spots]
    G --> H[8. Wrap-up<br/>trade-offs, next steps]
```
*Figure: the eight steps. Time budgets below assume a 45 to 60 minute interview.*

| Step | Rough time (45 min) | Output on the whiteboard |
|------|--------------------|--------------------------|
| 1. Requirements | 5 to 7 min | Bullet list of features, NFRs, out-of-scope |
| 2. Estimates | 3 to 5 min | QPS, storage per year, bandwidth, read:write ratio |
| 3. API | 3 min | 3 to 6 endpoint signatures |
| 4. Data model | 3 to 5 min | Tables or documents, keys, indexes |
| 5. High-level design | 8 to 10 min | Diagram with data flow for the main use cases |
| 6. Deep dives | 12 to 15 min | Detail on the riskiest parts |
| 7. Scale and bottlenecks | 5 min | Sharding, caching, replication, failure handling |
| 8. Wrap-up | 2 min | Summary and what you would do next |

Do not follow the times mechanically. If the interviewer wants to spend 20 minutes on one deep dive, that is a good sign.

## Step 1: Requirements

### Functional requirements

What must the system do? Phrase them as user actions, and keep to the **core** (3 to 5 items). For a chat system: send a 1:1 message, create a group, see delivery status, see message history. Parking-lot the rest (voice calls, stories) and say so: "I'll treat media as out of scope unless you want it."

### Non-functional requirements

These drive the architecture far more than the features do. Ask about each:

- **Scale:** daily active users, requests per second, data volume, growth.
- **Latency:** what is acceptable at p50 and p99? (See [Latency Percentiles](/chapters/latency-percentiles).) A search box needs 100 ms, a report export can take 10 s.
- **Availability:** is downtime acceptable? "Four nines" is about 52 minutes a year; "three nines" about 8.8 hours.
- **Consistency:** can a user briefly see stale data? A bank balance needs strong consistency; a like counter does not. (See [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency) and [CAP Theorem](/chapters/cap-theorem).)
- **Durability:** can we ever lose data? Losing a chat message is much worse than losing a view count increment.
- **Read vs write heavy:** this single ratio decides caching, replication and storage engine choices.
- **Geography:** one region or global? Multi-region changes latency and consistency options drastically.

### A useful trick: state your assumptions

If the interviewer says "you decide", write the assumptions down: "100M DAU, read-heavy 100:1, eventual consistency is fine for the feed, strong for payments, p99 under 300 ms." Now you have a contract, and the interviewer can correct it.

## Step 2: Estimates

Convert users into numbers: queries per second (QPS), peak QPS (typically 2 to 5 times the average), storage per day and per year, and bandwidth. You are not looking for precision. You are looking for the **order of magnitude** that tells you "one Postgres box is fine" versus "we need to shard". The next chapter, [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation), covers the technique and the numbers worth memorising.

Always finish estimation with a conclusion: "About 12K read QPS at peak, 1 TB of data after 5 years. That fits on a replicated single primary, so I will not shard yet." A number without a decision attached is wasted time.

## Step 3: API design

Define the contract between client and system. It forces you to confirm the features and reveals the entities. Keep it to the important endpoints:

```http
POST   /v1/urls              { "longUrl": "...", "customAlias": "...", "ttl": 86400 }  -> 201 { "shortUrl": "..." }
GET    /{code}                                                                           -> 302 Location: ...
GET    /v1/feed?cursor=abc&limit=20                                                      -> 200 { "items": [...], "nextCursor": "def" }
```

Things interviewers like to hear:

- the **protocol choice**: REST for CRUD, [WebSockets](/chapters/websockets-real-time) or [SSE](/chapters/server-sent-events) for server push, gRPC between internal services (see [REST API Design](/chapters/rest-api-design));
- **pagination** by cursor rather than offset for large, changing lists (see [Pagination](/chapters/pagination));
- **idempotency keys** for anything that moves money or creates resources on retry (see [Idempotency](/chapters/idempotency));
- **authentication** and rate limiting at the edge (see [API Gateway](/chapters/api-gateway) and [Rate Limiting](/chapters/rate-limiting)).

## Step 4: Data model

List the entities, how they relate, and, most importantly, the **access patterns**: "given a short code, fetch the long URL" (point lookup, 100K/s) or "given a user, fetch the last 50 posts of everyone they follow" (fan-in query). Then choose storage by access pattern, not by habit:

| If the workload is... | Lean towards | Why |
|-----------------------|--------------|-----|
| Relational, transactional, joins, constraints | PostgreSQL / MySQL | ACID, flexible queries, mature tooling |
| Huge key-value or wide-column, simple lookups, write-heavy | DynamoDB / Cassandra | Horizontal scaling and predictable latency by key |
| Hot data, counters, leaderboards, sessions | Redis | In-memory, rich data structures |
| Blobs: images, video, backups | Object storage (S3) + CDN | Cheap, durable, see [CDN and Object Storage](/chapters/cdn-object-storage) |
| Full-text search | Elasticsearch / OpenSearch | Inverted index, relevance ranking |
| Event log, async pipelines | Kafka | Ordered, replayable log |

See [SQL vs NoSQL](/chapters/sql-vs-nosql) and [Data Modeling](/chapters/data-modeling-schema-design) for how to decide. A sound default is: start relational unless the numbers or access pattern force you out of it, and say why.

## Step 5: High-level design

Draw the smallest architecture that satisfies the requirements and walk one request through it end to end. A typical skeleton:

```mermaid
flowchart TB
    U[Clients<br/>web / mobile] --> CDN[CDN<br/>static + cacheable GETs]
    U --> LB[Load balancer]
    CDN --> LB
    LB --> GW[API gateway<br/>auth, rate limit]
    GW --> S1[Stateless app server]
    GW --> S2[Stateless app server]
    S1 --> C[(Cache: Redis)]
    S2 --> C
    S1 --> DB[(Primary DB)]
    S2 --> DB
    DB --> R[(Read replicas)]
    S1 --> Q[[Message queue]]
    Q --> W[Workers<br/>async jobs]
    W --> DB
    W --> OS[(Object storage)]
```
*Figure: the generic skeleton most designs grow out of. Remove boxes you do not need.*

Rules of thumb for this step:

1. **Stateless services behind a load balancer** so you can scale horizontally by adding instances (see [Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling) and [Load Balancing](/chapters/load-balancing)).
2. **Put state in dedicated stores** (database, cache, object storage), not in app memory.
3. **Separate the read path from the write path** if the ratio is skewed.
4. **Move slow work off the request path** with a queue (see [Message Queues](/chapters/message-queues-kafka-basics) and [Background Jobs](/chapters/async-processing-background-jobs)).
5. **Trace the main flows**: "A user posts; the request hits the gateway, then the post service, which writes to the DB and enqueues a fan-out job."

Resist adding a component without a reason you can state in one sentence. Each box is something that can fail and that you have to explain.

## Step 6: Deep dives

This is where senior signal comes from. Pick the two or three components that are hardest or most distinctive for *this* problem and go deep. Ask the interviewer, "Where would you like me to go deeper? I think the hardest part is X." Good deep-dive topics:

| Problem area | Typical deep dive |
|--------------|-------------------|
| ID generation | Base62 of a counter vs hashing vs Snowflake IDs ([Unique ID Generation](/chapters/unique-id-generation)) |
| Data partitioning | Shard key, hot shards, rebalancing, [Consistent Hashing](/chapters/consistent-hashing) |
| Caching | What to cache, [invalidation](/chapters/cache-invalidation-ttl), [stampede](/chapters/cache-stampede), [hot keys](/chapters/hot-keys) |
| Real-time delivery | Connection management, fan-out, ordering, offline users |
| Consistency | Where you need transactions, [locking](/chapters/distributed-locking), [quorum](/chapters/quorum) reads and writes |
| Async pipelines | [Delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers), [ordering](/chapters/message-ordering), [dead letters](/chapters/dead-letter-queue) |
| Fan-out | [Push vs pull](/chapters/fan-out-push-vs-pull) and the celebrity problem |

In a deep dive, show your reasoning as **options, then choice**: "We have three ways to generate unique codes. A counter is simple but needs coordination. Hashing needs collision handling. A pre-generated key pool avoids both at the cost of an extra service. Given our write rate of 100/s, a counter in the database is enough."

## Step 7: Scaling and bottlenecks

Now stress the design. Walk through the usual suspects:

- **Single points of failure.** Every box on the diagram: what happens if it dies? Add redundancy, health checks, failover (see [Fault Tolerance and Failover](/chapters/fault-tolerance-failover) and [Replication](/chapters/replication)).
- **The database.** Read replicas for read scaling, [sharding](/chapters/sharding-partitioning) for write scaling or data size, [indexes](/chapters/indexing) for query speed, [connection pooling](/chapters/connection-pooling).
- **Hot spots.** Celebrity users, viral items, a popular shard key. Mitigate with key salting, local caches and request coalescing.
- **Cache problems.** Stampedes, stale data, cold starts.
- **Overload.** [Load shedding](/chapters/load-shedding), [graceful degradation](/chapters/graceful-degradation), timeouts, circuit breakers.
- **Multi-region.** Latency, data residency, conflict resolution.
- **Observability.** What do you measure? Latency percentiles, error rate, queue lag, replication lag.

You do not have to fix everything. Naming the top three bottlenecks in priority order, with the mitigation for each, is a strong answer.

## Step 8: Wrap-up

Take 60 seconds to summarise: the requirements you met, the key decisions and what you traded away, and what you would build next (monitoring, abuse prevention, cost optimisation). This also hands the interviewer an easy hook for follow-ups.

## A worked mini-example: the framework on "Design a paste service"

1. **Requirements.** Create a text paste and get a link; read a paste by link; optional expiry. Non-goals: editing, accounts. NFRs: 99.9% availability, reads under 100 ms p99, eventual consistency is fine for reads after a write only if the writer sees their own paste (read-your-writes).
2. **Estimates.** 1M new pastes per day is about 12 writes per second. Read:write 10:1 gives about 120 reads per second average, say 500 at peak. Average paste 10 KB gives 10 GB per day and about 3.6 TB per year. Conclusion: tiny QPS, moderate storage, so keep metadata in a SQL or key-value store and content in object storage.
3. **API.** `POST /v1/pastes` returns `{ id }`; `GET /v1/pastes/{id}`; `DELETE /v1/pastes/{id}`.
4. **Data model.** `pastes(id PK, owner, created_at, expires_at, s3_key, size)`. Access pattern: point lookup by `id`.
5. **High-level.** Client, CDN, LB, app servers, metadata DB, S3 bucket, a cron or queue worker that deletes expired pastes.
6. **Deep dive.** ID generation (random 8 character Base62: 62^8 is about 2.18e14, collisions rare, retry on conflict), expiry (lazy delete on read plus background sweeper), abuse (rate limit by IP).
7. **Bottlenecks.** Popular paste: CDN absorbs it. Metadata DB: replicas; shard by `id` hash if it ever grows.
8. **Wrap-up.** Trade-off: random IDs mean no sequential scan by time; if needed, add a secondary index.

Total whiteboard: five boxes. That restraint is exactly what interviewers reward.

## Communication habits that separate strong candidates

- **Think aloud, but organise it.** "I see two options here; let me compare them" is better than silence or rambling.
- **Write numbers and assumptions on the board** so the interviewer can follow and correct.
- **Check in.** After the high-level design ask, "Does this match what you had in mind? Where should I go deeper?"
- **Take hints as gifts.** If the interviewer asks "what about hot keys?", they are steering you to a gap. Address it, do not defend.
- **Say "I don't know, but here is how I would find out"** instead of bluffing about a technology's internals.
- **Own the clock.** If you have 15 minutes left and have not finished the high-level design, simplify.

## Real-world examples

- **Instagram's early architecture** was famously boring: a few Django app servers, PostgreSQL and Redis, sharded Postgres once needed. The lesson is to scale in steps, as the numbers demand.
- **Twitter's timeline** moved from pull (query at read time) to a hybrid with fan-out on write for most users and pull for celebrities. This is the standard deep dive for feeds (see [Design News Feed](/chapters/design-news-feed)).
- **WhatsApp** served hundreds of millions of users with a very small engineering team by choosing Erlang for massive numbers of concurrent connections per server, an example of picking technology by workload.
- **Stripe** exposes idempotency keys on its API because payment retries must be safe, an example of an API decision driven by non-functional requirements.
- **Amazon's Dynamo paper** states its SLAs at the 99.9th percentile rather than the mean, because the slowest requests hit the most active customers. This is why you ask about percentiles, not averages.

## Trade-offs

| Decision | Option A | Option B | How to decide |
|----------|----------|----------|---------------|
| Depth vs breadth | Cover every component shallowly | Go deep on 2 or 3 | Breadth first (high-level), then depth where the problem is distinctive |
| Simplicity vs future scale | Single DB, few services | Sharded, microservices from day 1 | Design for roughly 10x the estimated load, mention how you would reach 100x |
| Consistency vs availability | Strong consistency, possible unavailability | Eventual consistency, always responsive | Money and inventory lean strong; feeds and counters lean eventual |
| Push vs pull | Precompute at write time | Compute at read time | Read:write ratio and fan-out size |
| Build vs buy | Custom component | Managed service (S3, DynamoDB, SQS) | In interviews, managed services are fine; name the limits |
| Latency vs cost | Cache everything in RAM | Cheaper storage tiers | Hot data size versus RAM budget |

## Common pitfalls

1. **Diving into the design without clarifying.** You solve the wrong problem, or design for a scale that does not exist.
2. **Buzzword soup.** Adding Kafka, Redis, Cassandra and Kubernetes with no justification. For every component, be able to answer "what breaks if I remove it?"
3. **Skipping the numbers.** Without estimates, you cannot say whether sharding is needed.
4. **Ignoring failure.** A design where every box is a single point of failure is not a design.
5. **Designing in silence** or, the opposite, **monologuing** without checking in.
6. **Over-focusing on one area** (for example 30 minutes on the database schema) and never reaching bottlenecks.
7. **Treating requirements as fixed.** If the interviewer adds a requirement mid-way, show how the design adapts. Evolving is the job.
8. **Memorised answers.** Interviewers change a detail on purpose (for example "the URL shortener must support analytics in real time") to see whether you can reason rather than recite.
9. **Not naming the trade-off.** "I use Cassandra" is incomplete. "I use Cassandra because writes dominate and I can tolerate eventual consistency; the cost is no joins and tunable consistency to reason about" is a full answer.

## Interview questions

### Q: How do you approach an open-ended system design question?

State a plan, then follow it: clarify functional and non-functional requirements and agree on scope; estimate QPS, storage and bandwidth; define the API; sketch the data model by access pattern; draw the high-level design and trace the main flows; deep dive into the two or three hardest parts; then examine bottlenecks, failure modes and scaling. Close by summarising trade-offs. Mention that you start simple and add components only where the numbers justify them.

### Q: What non-functional requirements do you ask about, and why?

Scale (users, QPS, data size), latency targets at p50 and p99, availability target, consistency needs per operation, durability, read:write ratio, and geographic distribution. They matter because they pick the architecture: a read-heavy system gets caches and replicas, a write-heavy one gets partitioning and log-structured storage, a strongly consistent one limits your replication options.

### Q: When do you introduce caching, sharding or a message queue?

A cache when reads dominate and the data tolerates some staleness, or a hot subset serves most traffic. Sharding when a single node cannot hold the data or sustain the write rate even after vertical scaling and replicas, because it adds cross-shard query and rebalancing complexity. A queue when work can be done asynchronously, when you need to absorb traffic spikes, or to decouple a slow or unreliable downstream. In each case I would cite the estimate that justifies it.

### Q: The interviewer says "now make it 100 times bigger." What do you do?

Re-run the estimates, find which resource saturates first (usually the database writes or a hot key, then network or fan-out cost), and apply the cheapest fix for that: add caching or replicas for reads, partition for writes, move work async, add a CDN for bandwidth, break up hot keys. Then say what new problems appear (rebalancing, cross-shard queries, replication lag, operational cost) and what you would monitor.

### Q: How do you choose between SQL and NoSQL in an interview?

By access pattern and constraints, not by trend. Need transactions, joins and flexible queries at moderate scale: relational. Need massive horizontal scale on simple key-based access with high write throughput and can live with eventual consistency or limited queries: a key-value or wide-column store. It is perfectly fine to use both, each for the data it suits, and to say so.

### Q: How do you handle a requirement you do not know how to design?

Say so, decompose it into smaller parts you do know, state assumptions, and offer a reasonable approach with its risks. For example, "I have not built a real-time collaborative editor, but the core problem is concurrent edits to the same document. I know two families of approach, operational transformation and CRDTs, and I would pick based on whether we need a central server." Honest reasoning beats confident guessing.

### Q: How do you know when you are done?

When the main use cases have been traced through the design, the riskiest components have been examined, the top bottlenecks and failure modes have a mitigation, and the trade-offs are stated. There is no perfect design, so stop at a defensible one and ask the interviewer where they want to continue.

## Further reading

- Alex Xu, *System Design Interview: An Insider's Guide* (volumes 1 and 2), the four-step framework and worked designs.
- Martin Kleppmann, *Designing Data-Intensive Applications*, the reference for replication, partitioning, consistency and stream processing.
- Donne Martin, "The System Design Primer" (GitHub), a curated map of building blocks and example designs.
- AWS Builders' Library and Google SRE Book, for production-grade thinking about failure, overload and operations.
- Chapters in this course to read next: [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation), [Design URL Shortener](/chapters/design-url-shortener), [Design Rate Limiter](/chapters/design-rate-limiter).

## Hands-on practice

Practice the framework end to end on a small problem: take one prompt, run all the steps with a timer, and produce a written one-page design plus a Mermaid diagram. It exercises requirements, estimation, API, data model, high-level design and deep dive in order.

### Setup

Nothing to install; a text editor and a timer are enough. Optionally, verify your Mermaid with the editor at mermaid.live.

### Steps

1. Pick a prompt: Design a pastebin. Set a 45-minute timer and create `pastebin.md` with the sections: Requirements, Estimation, API, Data model, High-level design, Deep dive, Trade-offs.
2. Spend 5 minutes on requirements: list 4 functional and 4 non-functional requirements, and 2 explicit out-of-scope items.
3. Spend 5 minutes on estimation: DAU, write and read QPS, storage over 5 years, with all assumptions written down.
4. Spend 5 minutes on the API: write each endpoint as an `http` block with method, path, and an example body or response.
5. Spend 5 minutes on the data model: choose the database and write the table or key layout, with the primary key and indexes you need.
6. Spend 10 minutes on the high-level design as a Mermaid `flowchart` and 10 minutes on one deep dive (for example id generation or expiry cleanup).
7. Finish with a bulleted list of the top 3 trade-offs you made and what you would do differently at 100x scale.

### Done when

- [ ] All seven sections exist and you stayed within 45 minutes.
- [ ] Every number in Estimation traces back to a written assumption.
- [ ] The diagram renders and every box in it is mentioned in the text.
- [ ] You can state each trade-off as 'I chose X over Y because Z'.

### Stretch

- Repeat with a different prompt and compare which section ran over time.
- Do a mock interview with a friend and have them interrupt with a failure scenario.
