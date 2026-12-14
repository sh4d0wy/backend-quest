---
title: Design URL Shortener (Bitly)
slug: design-url-shortener
category: system-design
order: 3
must: false
xp: 10
summary: Design a service that turns long URLs into short codes and redirects at high read volume, focusing on ID generation, caching and storage.
readingMinutes: 13
exercises: []
---

## TL;DR

- A URL shortener maps a short **code** (`bit.ly/Ab3xK9`) to a long URL and answers redirects. It is a **read-heavy key-value** problem (reads outnumber writes about 100:1) with tiny records, so the scale challenge is availability and latency, not storage.
- The key design decision is **how to generate unique codes**: a counter encoded in Base62, a hash with collision handling, or a pre-generated key pool.
- 7 Base62 characters give 62^7 = about 3.5 trillion codes, enough for decades at 100M new URLs a month.
- Redirects are served from a **cache** (Redis) in front of a key-value or sharded SQL store; use **301 vs 302** consciously (301 is cached by browsers, which hides clicks from your analytics).
- Add **rate limiting** against abuse, **expiry**, and **asynchronous analytics**. Follow the flow of the [System Design Interview Framework](/chapters/system-design-interview-framework).

## 1. Requirements

**Functional**
1. Given a long URL, create a unique short URL (optionally a custom alias and an expiry time).
2. Given a short URL, redirect to the original.
3. (Optional) Basic click analytics, link deletion, user accounts.

**Non-functional**
- Highly available: if redirects break, every link in every email and ad is dead.
- Low latency redirects: p99 under about 100 ms.
- Codes are short, unpredictable enough not to be trivially enumerable, and never collide.
- Read-heavy: assume 100:1.
- Eventual consistency for analytics is fine; for the code to URL mapping, a newly created link must work immediately (read-your-writes).

**Out of scope for the interview:** malware scanning, link previews, billing.

## 2. Estimates

Using the method from [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation). Assume 100M new URLs per month, 100:1 read:write, 5-year retention, 500 bytes per record.

| Metric | Calculation | Result |
|--------|-------------|--------|
| Write QPS | 100M / 2.5M s | about 40/s (peak about 120/s) |
| Read QPS | 40 x 100 | about 4,000/s (peak about 12,000/s) |
| Records in 5 years | 100M x 12 x 5 | 6 billion |
| Storage | 6B x 500 B | about 3 TB (9 TB replicated) |
| Code length | log62(6 x 10^9) is about 5.7 | 6 characters suffice; use 7 for headroom (3.5 trillion) |
| Cache | hot 20% of daily reads | tens of GB, one or a few Redis nodes |

The conclusion: nothing here needs exotic scale. The design problem is **correctness of ID generation, caching and availability**.

## 3. API

```http
POST /v1/urls
Authorization: Bearer <token or api key>
{ "longUrl": "https://example.com/very/long/path?q=1", "customAlias": "my-sale", "expiresAt": "2027-01-01T00:00:00Z" }
-> 201 { "shortUrl": "https://sho.rt/Ab3xK9m", "code": "Ab3xK9m" }

GET /{code}
-> 302 Found, Location: https://example.com/very/long/path?q=1
-> 404 if unknown, 410 Gone if expired

DELETE /v1/urls/{code}  -> 204
```

Creation should accept an **idempotency key** (or be naturally idempotent by deduplicating on `(user, longUrl)`) so client retries do not create a second code; see [Idempotency](/chapters/idempotency). Use API keys for programmatic callers ([API Keys](/chapters/api-keys)) and rate limit by key and IP ([Rate Limiting](/chapters/rate-limiting)).

## 4. Data model

One main entity:

```text
urls(
  code        varchar(10) PRIMARY KEY,
  long_url    text NOT NULL,
  user_id     bigint NULL,
  created_at  timestamptz,
  expires_at  timestamptz NULL
)
```

The only hot access pattern is **lookup by code**. There are no joins, no multi-row transactions, and the records are small and immutable. That fits either a key-value store (DynamoDB, Cassandra, Redis-backed) or a relational DB sharded by code. At 3 TB, even a single Postgres with replicas works for years; the NoSQL choice is about operational ease of scaling writes horizontally and automatic replication (see [SQL vs NoSQL](/chapters/sql-vs-nosql)). The primary key index gives O(log n) lookups ([Indexing](/chapters/indexing)).

Analytics goes in a separate store (event stream to a columnar or time-series store) so redirect traffic never competes with reporting queries.

## 5. High-level design

```mermaid
flowchart LR
    U[Browser] --> LB[Load balancer]
    LB --> GW[Gateway<br/>rate limit + auth]
    GW --> RS[Redirect service<br/>stateless]
    GW --> CS[Create service<br/>stateless]
    RS --> RC[(Redis cache)]
    RC -. miss .-> DB[(URL store<br/>sharded by code)]
    CS --> IDG[ID generator]
    CS --> DB
    RS --> K[[Kafka: click events]]
    K --> AN[Analytics consumers]
    AN --> OLAP[(Analytics store)]
```
*Figure: the redirect path (read) is separate from creation (write); click events leave the hot path asynchronously.*

**Redirect flow**
1. Browser requests `GET /Ab3xK9m`.
2. Redirect service checks Redis for `code`. Hit: return 302 immediately.
3. Miss: read from the DB, populate the cache with a TTL, return 302.
4. Publish a click event to a queue (fire and forget) so analytics never delays the redirect.

**Create flow**
1. Validate the URL (scheme http/https, length, not on a blocklist).
2. Obtain a unique code from the ID generator (or use the validated custom alias).
3. Insert into the DB with a uniqueness guarantee on `code`; return the short URL.

Splitting the two services lets you scale the 100x larger read path independently ([Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling), [Load Balancing](/chapters/load-balancing)).

## 6. Deep dive: generating unique codes

### Option A: hash the URL and take a prefix

Compute `md5(longUrl)` or SHA-256, Base62 encode, keep the first 7 characters.

- Pros: stateless, the same URL gives the same code (natural dedup).
- Cons: **collisions** are inevitable when you truncate (birthday paradox: with 3.5 trillion codes, collisions begin to appear around the square root, about 1.9 million entries). You must check the DB on insert and, on collision, rehash with a salt (for example append a counter). That is a read-before-write on every create, and under concurrency it needs a unique constraint plus retry.
- A different user shortening the same URL would get the same code, which is a problem if links are per-user (with analytics, expiry).

### Option B: counter plus Base62

Keep a global counter; code = Base62(counter).

```js
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function toBase62(n) {            // n is a BigInt or non-negative integer
  let x = BigInt(n);
  if (x === 0n) return ALPHABET[0];
  let out = '';
  while (x > 0n) {
    out = ALPHABET[Number(x % 62n)] + out;
    x /= 62n;
  }
  return out;
}

toBase62(125);            // '21' (125 = 2*62 + 1)
toBase62(3_521_614_606_207); // 'zzzzzzz' (62^7 - 1)
```

- Pros: no collisions, no DB read before write, shortest codes.
- Cons: a single counter is a **bottleneck and single point of failure**; sequential codes are **guessable** (anyone can enumerate `...100`, `...101`), which leaks volume and enables scraping.

Fixes: allocate **ranges** to each app server (server takes 1,000 IDs from a central counter in one round trip, then hands them out locally; a crash wastes at most 1,000 IDs, which is fine). Make the code non-sequential by passing the integer through a bijective scramble (a Feistel network or multiplication by a large odd number modulo 62^7) before encoding. Counters can also come from a database sequence or Redis `INCR` (see [Redis Basics](/chapters/redis-basics)), or a Snowflake-style generator (see [Unique ID Generation](/chapters/unique-id-generation)), though 64-bit Snowflake IDs encode to 11 characters in Base62, longer than we want.

### Option C: pre-generated key pool (Key Generation Service)

A separate service generates random 7 character codes offline, stores them in a table `unused_keys` and `used_keys`, and hands out batches to app servers, which cache them in memory. Collisions are resolved once at generation time.

- Pros: fast create path, no coordination per request, codes are random.
- Cons: an extra component to keep highly available; keys in a server's memory are lost on a crash (acceptable, the key space is huge); needs atomic "move key from unused to used" for batches.

### Recommendation

For an interview: **range-allocated counter plus a scramble** (or the key pool) for generated codes, with a unique constraint on `code` as the last line of defence, and a conditional insert for custom aliases (`INSERT ... ON CONFLICT DO NOTHING`, return 409 if the alias exists).

## 7. Deep dive: redirect path and caching

- **Cache-aside** with Redis: key = code, value = long URL, TTL a day or so, or until expiry. Hit ratios above 90% are typical because link popularity follows a heavy-tailed distribution. See [Caching Strategies](/chapters/caching-strategies) and [Eviction Policies](/chapters/eviction-policies) (LRU works well here).
- **Negative caching:** cache "not found" for a short time to resist scans of random codes hammering the DB.
- **Hot keys:** a viral link may hit one cache key 100K times a second. Mitigate with a small in-process cache in each redirect server for the hottest codes and by replicating the key. See [Hot Keys](/chapters/hot-keys) and [Cache Stampede](/chapters/cache-stampede) (coalesce concurrent misses).
- **CDN:** edge caching of 301 responses can serve redirects without touching origin; see below on status codes and [HTTP Caching](/chapters/http-caching).

### 301 vs 302

| | 301 Moved Permanently | 302 Found (temporary) |
|---|-----------------------|-----------------------|
| Browser caching | Cached, repeat clicks skip your server | Not cached by default |
| Load | Lower | Higher |
| Analytics | Misses repeat clicks | Sees every click |
| Edit or expire link later | Hard, browsers remember | Easy |

Most shorteners that sell analytics use **302** (or 301 with short `Cache-Control`); the choice is a product trade-off to state explicitly.

## 8. Deep dive: storage and scaling

- **Sharding.** Shard by `hash(code)` so reads spread evenly; with a key-value store this is built in. With relational shards, use [consistent hashing](/chapters/consistent-hashing) or a directory of virtual shards so you can add nodes without remapping everything (see [Sharding and Partitioning](/chapters/sharding-partitioning)). Do not shard by creation time or user: popular users or recent links would make hot shards.
- **Replication.** Read replicas in several zones serve cache misses; asynchronous replication lag matters right after creation, so the creator's first redirect should read from the primary or the cache populated at write time (write-through on create). See [Replication](/chapters/replication).
- **Expiry.** Store `expires_at`; check lazily on read (return 410) and sweep with a background job, or use native TTL in DynamoDB or Cassandra. Expired codes can be recycled only after a long quarantine, because old links circulate for years.
- **Availability.** Multi-AZ deploy; the redirect path should degrade gracefully, serving from cache if the DB is down ([Graceful Degradation](/chapters/graceful-degradation)).
- **Abuse.** Rate limit creation per user and IP, scan destinations against safe-browsing lists, avoid open redirects to internal addresses (SSRF checks if you fetch titles), and block self-referencing links.

```mermaid
sequenceDiagram
    participant B as Browser
    participant R as Redirect service
    participant C as Redis
    participant D as Database
    B->>R: GET /Ab3xK9m
    R->>C: GET Ab3xK9m
    alt cache hit
        C-->>R: long URL
    else cache miss
        C-->>R: nil
        R->>D: SELECT long_url WHERE code=?
        D-->>R: long URL
        R->>C: SET Ab3xK9m (TTL)
    end
    R-->>B: 302 Location: long URL
    R--)R: emit click event (async)
```
*Figure: the cache-aside redirect path with async analytics.*

## 9. Scaling and bottlenecks recap

| Bottleneck | Mitigation |
|------------|-----------|
| ID generation contention | Range allocation per server, or key pool |
| Database reads | Redis cache, replicas, in-process hot cache |
| Hot link | Local cache, CDN, replicated cache keys |
| Single DB write capacity (far in the future) | Shard by hash of code |
| Cache outage | Fall through to DB with rate limiting; keep DB sized for a partially cold cache |
| Analytics write volume | Queue, batch, store in a columnar DB |
| Abuse and enumeration | Random codes, rate limits, CAPTCHAs on creation |

## Real-world examples

- **Bitly, TinyURL, t.co** all serve public redirects at scale. Bitly publicly documents using click events streamed for analytics.
- **Twitter's t.co** wraps every link for safety checks and click measurement and to enforce a fixed link length.
- **Google's old goo.gl** and many corporate "go links" show the lifecycle problem: links must keep working for years, so deprecation and expiry are product policy decisions.
- **Pre-generated key pools** are the pattern behind many ticket and token systems where random unique strings are needed at high write rates.

## Trade-offs

| Decision | Choice A | Choice B |
|----------|----------|----------|
| Code generation | Hash: stateless, collisions to handle | Counter: no collisions, central coordination and guessability |
| Redirect code | 301: cheaper, loses analytics | 302: more load, accurate analytics |
| Store | NoSQL: easy horizontal scaling | SQL: constraints, ad-hoc queries, fine at this size |
| Code length | 6 chars: shorter | 7+ chars: headroom, harder to enumerate |
| Dedup same URL | One code per URL: saves space | Code per create: per-user analytics and expiry |
| Cache TTL | Long: fewer misses | Short: faster propagation of deletions |

## Common pitfalls

1. **Using a random code without a unique constraint.** Random collisions will eventually happen; the database must enforce uniqueness and the app must retry.
2. **Read-then-write uniqueness checks** that race. Use an atomic insert-or-conflict.
3. **Sequential, guessable codes** exposing private links or business volume.
4. **A single counter** with no failover plan.
5. **Synchronous analytics** on the redirect path, adding latency and a failure mode.
6. **Ignoring cache invalidation on delete or expiry**, so removed links keep working until TTL.
7. **Not validating destination URLs** (javascript: schemes, internal IPs, phishing).
8. **Treating it as a scale problem** and over-engineering before computing that it needs about 12K peak read QPS.

## Interview questions

### Q: How do you generate the short code?

Compare hash-prefix, counter plus Base62, and a pre-generated key pool. For a good answer, pick range-allocated counters (each app server leases a block of IDs, so there is no per-request coordination), pass them through a reversible scramble so codes are not sequential, encode in Base62 to 7 characters, and keep a unique constraint on `code` in the database as a safety net. Mention the 62^7 capacity.

### Q: How many characters do you need?

Estimate the total number of URLs, for example 6 billion in five years, and solve `62^n >= N`. 62^6 is about 56.8 billion and 62^7 is about 3.5 trillion, so 6 would suffice for this workload, but 7 gives headroom and resists enumeration.

### Q: How do you handle two people shortening the same URL?

It is a product decision. Dedup (same code returned) saves space and is trivial with a unique index on the URL hash, but breaks per-user analytics and different expiry. Usually each create returns a new code. Note that creation retries from the same client are handled by an idempotency key, not by dedup.

### Q: How would you make redirects very fast and highly available?

Redis cache-aside in front of the store, stateless redirect servers behind a load balancer in multiple zones, replicas for misses, and an in-process cache for hot codes. Keep analytics async via a queue. If the cache is down, fall back to the database with rate limiting; if the DB is down, serve cached data.

### Q: 301 or 302?

301 is permanent and browsers cache it, which cuts load but hides subsequent clicks and makes changing the target hard. 302 keeps every click flowing through the service, enabling analytics and edits at higher cost. Analytics-driven products pick 302.

### Q: How would you support custom aliases and prevent collisions with generated codes?

Put aliases in the same table with the same unique constraint. Reserve a prefix or length range for generated codes, or check the alias against the generated space; use a conditional insert and return 409 when it exists. Also block reserved words (`api`, `admin`).

### Q: How do you shard the table, and what goes wrong?

Shard by hash of the code for even distribution, ideally using consistent hashing or many virtual shards so nodes can be added without moving everything. Sharding by user or time makes hot shards. The main operational risk is rebalancing and cross-shard queries (for example "all links for a user"), which need a secondary index table keyed by user.

## Further reading

- Alex Xu, *System Design Interview*, chapter "Design a URL shortener".
- Bitly engineering blog posts on their data pipeline.
- Redis documentation on `INCR` and key expiry.
- Related: [Unique ID Generation](/chapters/unique-id-generation), [Caching Strategies](/chapters/caching-strategies), [Sharding and Partitioning](/chapters/sharding-partitioning), [Design Rate Limiter](/chapters/design-rate-limiter).

## Hands-on practice

Build the create and redirect core of a URL shortener with Postgres for storage and an in-process cache in front of it. It exercises the chapter's key generation, read-heavy caching, and 301 versus 302 choice.

### Setup

```bash
docker run -d --name sd-pg -e POSTGRES_PASSWORD=pw -p 5433:5432 postgres:17
mkdir sd-lab && cd sd-lab && npm init -y && npm install pg
```

Use `postgres://postgres:pw@localhost:5433/postgres` as the connection string. Node.js 24 is assumed.

### Steps

1. Create the table `links(code text primary key, url text not null, created_at timestamptz default now(), clicks bigint default 0)`.
2. Implement base62 encoding of a sequence value: use `CREATE SEQUENCE link_seq` and `base62(BigInt)`; discuss in a comment why random 7-char codes would need collision handling.
3. Write a `node:http` server: `POST /shorten` (JSON `{url}`) validates with `new URL()` and returns `{code}`; `GET /:code` looks up and responds `302` with `Location`.
4. Add a cache `Map` with a small LRU bound (for example 1000 entries) in front of the DB lookup for redirects.
5. Seed 100000 links, then use a load script with `fetch` to hit 20000 redirects with a Zipf-like popularity; print cache hit ratio and latency with and without the cache.
6. Do the numbers in `design.md`: for 100M new URLs per month and a 100:1 read ratio, compute write QPS, read QPS, 5-year storage, and cache size for the hottest 20 percent.
7. Draw a Mermaid diagram of the request path and list three bottlenecks.

### Done when

- [ ] Creating the same URL twice behaves as you documented (same code or new code).
- [ ] Unknown codes return 404; invalid URLs return 400.
- [ ] You measured a cache hit ratio above 80 percent on the skewed workload.
- [ ] `design.md` includes the capacity numbers and the three bottlenecks.

### Stretch

- Add custom aliases and expiry.
- Count clicks asynchronously via a batched write.
