---
title: N+1 Query Problem
slug: n-plus-one-query-problem
category: database-design
order: 11
must: true
xp: 20
summary: Why loading a list and then querying once per item silently multiplies your database round trips, and how to fix it with joins, batching and DataLoader.
readingMinutes: 17
exercises: []
---

## TL;DR

- The **N+1 problem**: one query fetches N parent rows, then the code issues **one more query per parent** (N queries) to fetch related data. Total: 1 + N round trips instead of 1 or 2.
- It is invisible in development (10 rows, local database) and devastating in production (10,000 rows, a network hop per query). Latency grows linearly with N and the database gets hammered by tiny queries.
- It is usually created by **lazy loading in an ORM** or by a **GraphQL resolver** that fetches per item, or by plain code that calls `await db.query` inside a loop.
- Fixes: **JOIN**, **eager loading / `IN (...)` batching** (2 queries total), **DataLoader-style batching** per tick (GraphQL), denormalized or precomputed columns, and caching.
- Detect it by **counting queries per request**: logs, `pg_stat_statements`, APM traces, and tests that assert a maximum query count.

## What it looks like

Schema: `authors(id, name)` and `books(id, author_id, title)`. The page shows every author with their books.

```js
// BAD: N+1. One query for authors, then one per author.
const { rows: authors } = await pool.query("SELECT id, name FROM authors LIMIT 100");   // 1 query

for (const a of authors) {
  const { rows } = await pool.query("SELECT title FROM books WHERE author_id = $1", [a.id]); // N queries
  a.books = rows;
}
```

With 100 authors that is 101 queries. If each round trip costs 1 ms (same data center), that is 100 ms of pure waiting before any real work. With a 5 ms cross-zone hop it is half a second. With 1,000 authors it is 1,001 queries, and your [connection pool](/chapters/connection-pooling) is held the whole time.

```mermaid
sequenceDiagram
    autonumber
    participant App
    participant DB
    App->>DB: SELECT * FROM authors LIMIT 100
    DB-->>App: 100 rows
    loop for each of the 100 authors
        App->>DB: SELECT * FROM books WHERE author_id = ?
        DB-->>App: rows for that author
    end
    Note over App,DB: 101 round trips, each with network latency, parsing, planning and locking overhead
```
*Figure: the N+1 access pattern, one list query followed by a query inside a loop.*

The same bug hides in other forms:

- **ORM lazy loading**: `authors.map(a => a.books)` triggers a query on first access of each `a.books` (Hibernate/JPA lazy collections, Rails `has_many` without `includes`, Django `author.book_set.all()` in a loop, Sequelize/TypeORM lazy relations, SQLAlchemy lazy="select").
- **Serializers and templates**: a JSON serializer or a template (`{{ order.customer.name }}`) touching a relation per row.
- **GraphQL resolvers**: a `books` field resolver on `Author` runs once per author in the list.
- **Cross-service N+1**: the same pattern with HTTP/gRPC calls (fetch 50 orders, then call the user service 50 times). It is worse because latency per call is higher and failures multiply. See [microservices](/chapters/monolith-vs-microservices) for why such chatty calls are an architectural smell.
- **Hidden N+1 on writes**: inserting or updating rows one by one in a loop instead of a batch (`INSERT ... VALUES (...), (...)`, `UPDATE ... FROM (VALUES ...)`, `COPY`).

## Why it hurts more than it looks

A query is not just the work of reading rows. Each one pays a fixed overhead:

| Per-query cost | Where |
|----------------|-------|
| Network round trip (latency, not bandwidth) | App <-> DB, usually 0.2-2 ms in a data center, much more cross-region |
| Protocol, parse and plan | Server (reduced with prepared statements, never zero) |
| Connection checkout and hold | Pool; each in-flight query occupies a connection |
| Lock/snapshot bookkeeping, logging | Server |

A DB that answers a single indexed lookup in 0.1 ms can still make the request take 100+ ms if the app waits for it 1,000 times **sequentially**. Doing them concurrently (`Promise.all`) hides latency but multiplies load and can exhaust the pool; it treats the symptom, not the cause.

The cost also **scales with the data**, so the bug appears as your tables grow: "it worked fine until the customer imported 5,000 records".

## Fix 1: JOIN

Ask for everything in one query.

```sql
SELECT a.id, a.name, b.id AS book_id, b.title
FROM authors a
LEFT JOIN books b ON b.author_id = a.id
WHERE a.id IN (SELECT id FROM authors ORDER BY id LIMIT 100);
```

Pros: one round trip, the database optimizes the join. Cons:

- The result is **flat and repeated**: each author's columns are repeated per book. Your code must regroup rows into a nested structure.
- Joining **several collections** (authors -> books and authors -> awards) causes a **row explosion** (Cartesian product: 10 books x 5 awards = 50 rows per author).
- **Pagination breaks**: `LIMIT` applies to joined rows, not parents (note the subquery above limiting parents).
- Wide parent rows are shipped many times.

Postgres can aggregate in SQL to avoid repeats:

```sql
SELECT a.id, a.name,
       COALESCE(json_agg(json_build_object('id', b.id, 'title', b.title)) FILTER (WHERE b.id IS NOT NULL), '[]') AS books
FROM authors a
LEFT JOIN books b ON b.author_id = a.id
GROUP BY a.id
ORDER BY a.id
LIMIT 100;
```

## Fix 2: batch with `IN` / `ANY` (two queries total)

Fetch the parents, collect their ids, fetch all children in **one** query, and group in memory. This is what ORMs call **eager loading** (`includes`/`preload` in Rails, `prefetch_related` in Django, `selectinload` in SQLAlchemy, `include` in Prisma/Sequelize, `relations` in TypeORM).

```js
const { rows: authors } = await pool.query("SELECT id, name FROM authors ORDER BY id LIMIT 100"); // query 1
const ids = authors.map((a) => a.id);

const { rows: books } = await pool.query(
  "SELECT id, author_id, title FROM books WHERE author_id = ANY($1::int[])", [ids]            // query 2
);

const byAuthor = new Map();
for (const b of books) {
  if (!byAuthor.has(b.author_id)) byAuthor.set(b.author_id, []);
  byAuthor.get(b.author_id).push(b);
}
for (const a of authors) a.books = byAuthor.get(a.id) ?? [];
```

Two round trips regardless of N, pagination stays on the parent query, no row explosion. Requirements: the join column (`books.author_id`) must be **[indexed](/chapters/indexing)**; otherwise query 2 is a full scan (a common "I fixed N+1 and it got slower" story). For very large id lists (tens of thousands) chunk them (e.g. 1,000 per query) to keep statements and plans reasonable.

```mermaid
flowchart LR
    subgraph Bad["N+1: 101 queries"]
        direction TB
        B1["SELECT authors"] --> B2["SELECT books WHERE author_id = 1"]
        B1 --> B3["SELECT books WHERE author_id = 2"]
        B1 --> B4["... 98 more ..."]
    end
    subgraph Good["Batched: 2 queries"]
        direction TB
        G1["SELECT authors"] --> G2["SELECT books WHERE author_id = ANY(ids)"]
        G2 --> G3["group by author_id in memory"]
    end
```
*Figure: the same data with 101 round trips versus two batched queries.*

## Fix 3: DataLoader (batching within a tick)

In GraphQL you do not control the loop: the framework calls your `Author.books` resolver once per author. **DataLoader** (Facebook's pattern, `dataloader` on npm) collects all `.load(key)` calls made in the same tick of the event loop, then calls your batch function **once** with all keys. It also **caches per request**, so the same key is not fetched twice.

```js
import DataLoader from "dataloader";

// Batch function contract: receives an array of keys, MUST return an array of the same length and order.
function makeBooksByAuthorLoader(pool) {
  return new DataLoader(async (authorIds) => {
    const { rows } = await pool.query(
      "SELECT id, author_id, title FROM books WHERE author_id = ANY($1::int[])", [authorIds]);
    const grouped = new Map(authorIds.map((id) => [id, []]));
    for (const r of rows) grouped.get(r.author_id).push(r);
    return authorIds.map((id) => grouped.get(id)); // preserve key order; [] when none
  });
}

// Create loaders PER REQUEST (in the GraphQL context), never as a global singleton.
const resolvers = {
  Author: { books: (author, _args, ctx) => ctx.loaders.booksByAuthor.load(author.id) },
};
```

```mermaid
sequenceDiagram
    autonumber
    participant R as Resolvers (100 x Author.books)
    participant L as DataLoader
    participant DB
    R->>L: load(1), load(2), ... load(100) in the same tick
    Note over L: collects keys until the tick ends
    L->>DB: SELECT ... WHERE author_id = ANY([1..100])
    DB-->>L: all rows
    L-->>R: each resolver gets its slice (ordered by key)
```
*Figure: DataLoader coalesces many per-item loads into one batched query.*

Rules that trip people up:

- The batch function must return **one result per key, in the same order**, with `[]` or `null` for keys with no rows (or an `Error` instance for a per-key failure).
- Create a **new DataLoader per request**. A shared one caches across users, leaking data and serving stale results.
- It only batches calls in the **same tick**; awaiting something between `.load()` calls splits batches.
- It solves the *loop* problem, not the *index* problem: the batch query still needs an index.

## ORM specifics

| ORM | Lazy N+1 trigger | Eager loading |
|-----|------------------|---------------|
| Rails ActiveRecord | `posts.each { \|p\| p.comments }` | `Post.includes(:comments)` (the `bullet` gem flags N+1) |
| Django | `for a in Author.objects.all(): a.book_set.all()` | `select_related` (JOIN, to-one) and `prefetch_related` (second query, to-many) |
| Hibernate/JPA | lazy `@OneToMany` access in a loop | `JOIN FETCH`, `@EntityGraph`, `@BatchSize` |
| SQLAlchemy | default `lazy="select"` | `joinedload`, `selectinload` |
| Prisma | `findMany` then `findMany` per item in a loop | `include: { books: true }` (Prisma batches into IN queries) |
| Sequelize / TypeORM | lazy relations / loop of `findAll` | `include` / `relations` / `QueryBuilder.leftJoinAndSelect` |

Caution with the reverse: **always eager loading** everything is the opposite bug, fetching big graphs nobody reads. Eager load per use case, and for ORMs with strict modes (e.g. Rails `strict_loading`, SQLAlchemy `raiseload`) turn accidental lazy loads into errors.

## Detecting it

1. **Log or count queries per request.** Middleware that counts queries and warns above a threshold (say 20) catches it early.
2. **Test assertions**: `expect(queryCount).toBeLessThanOrEqual(3)` for list endpoints, run with a seeded dataset of more than a few rows.
3. **`pg_stat_statements`**: look for a trivial statement with enormous `calls` and a tiny `mean_exec_time`; "fast query called 5 million times" is the signature.
4. **APM/tracing** (OpenTelemetry, Datadog, New Relic): a waterfall of identical short spans under one request is the picture of N+1.
5. **Slow query log misses it**: every individual query is fast. This is why it survives so long.

```js
// Minimal query counter for tests/dev, wrapping pg's pool.query.
function countQueries(pool) {
  const counter = { n: 0 };
  const original = pool.query.bind(pool);
  pool.query = (...args) => { counter.n++; return original(...args); };
  return counter;
}
```

## Beyond JOIN and batching

- **Denormalize or precompute**: store `book_count` on `authors`, or keep a summary table, when the list view needs aggregates. See [normalization vs denormalization](/chapters/normalization-vs-denormalization).
- **Caching**: cache the per-key lookup (Redis), accepting staleness. It hides N+1 rather than removing it, and a cold cache brings it back.
- **Aggregate in SQL**: counts via `GROUP BY`/lateral joins instead of per-row `COUNT(*)` queries.
- **Lateral joins** for "top 3 books per author": `LEFT JOIN LATERAL (SELECT ... WHERE author_id = a.id ORDER BY ... LIMIT 3) b ON true`; it is one query where batching `IN` would pull all rows.
- **API design**: let clients request related data in one call (`?include=books`, GraphQL selection sets, `expand`) so the server controls the batching. See [REST API design](/chapters/rest-api-design).

## Real-world examples

- **Rails** teams routinely install the `bullet` gem in development and CI because N+1 is the most common ORM performance bug in the ecosystem; `includes`/`preload` is the standard cure.
- **Facebook's DataLoader** was created precisely because GraphQL resolvers made per-field fetching the default access pattern; it is now the standard companion to GraphQL servers in Node, with ports in many languages.
- **Django's `select_related`/`prefetch_related`** exist for this single reason, and the Django Debug Toolbar's SQL panel shows duplicated queries.
- **Microservice dashboards**: a "list orders" endpoint that calls the customer service per order is N+1 across the network; fixes are batch endpoints (`GET /customers?ids=...`), data replication, or an aggregating BFF/API gateway ([API gateway](/chapters/api-gateway)).

## Trade-offs

| Approach | Round trips | Memory/payload | Gotchas |
|----------|------------|----------------|---------|
| N+1 (lazy) | 1 + N | small per query | latency and load scale with N |
| JOIN | 1 | duplicated parent data; row explosion with multiple collections | pagination over parents; regrouping |
| Batched `IN` (eager) | 2 (one per relation level) | exactly what is needed | huge id lists; needs index |
| DataLoader | 1 per resolver level | cached per request | per-request instance; ordering contract |
| Denormalized column | 0 extra | extra storage | write-time maintenance, staleness |
| `Promise.all` of N queries | N, concurrent | lower latency | pool exhaustion, same DB load |

Do not fix N+1 by guesswork on tiny datasets: for a list of 5 items, 6 queries may be fine. Optimize where N is large or unbounded, measured.

## Common pitfalls

- Fixing the loop with `Promise.all`, which moves the problem from latency to connection-pool exhaustion.
- Joining multiple one-to-many relations in one query (Cartesian explosion).
- `LIMIT` on a joined query paginating rows instead of parents.
- Forgetting an index on the foreign key used by the batched query.
- A **global DataLoader** (cross-request caching, security leak).
- DataLoader batch function returning results in the wrong order or the wrong length.
- Eager loading everything everywhere, so every endpoint pays for relations it never uses.
- N+1 on **writes** (row-by-row inserts, per-row `UPDATE`) and in **nested serializers**.
- Believing the slow query log will show it. Count queries instead.

## Interview questions

### Q: What is the N+1 query problem and why is it bad?

One query loads N parent rows, then the code runs one extra query per parent to load related data, for 1 + N queries. Each query pays network latency, planning and connection-hold overhead, so response time grows linearly with N, load on the database explodes, and it is invisible with small dev datasets. Individual queries are fast, so the slow query log does not flag it.

### Q: How do you fix it?

Reduce to a constant number of queries: a JOIN (watch for row explosion and pagination), eager loading with a second `WHERE fk = ANY(ids)` query and in-memory grouping, a DataLoader in GraphQL, or precomputed/denormalized values. Make sure the foreign key is indexed. Add a regression test or query counter.

### Q: JOIN vs eager loading with a second query: when do you prefer which?

JOIN is good for to-one relations and a single collection with small parent rows. A separate batched query is better for to-many relations, multiple collections (avoids Cartesian products), wide parents, and paginated parents. Django's `select_related` vs `prefetch_related` and SQLAlchemy's `joinedload` vs `selectinload` encode exactly this choice.

### Q: How does DataLoader work, and what mistakes are common?

It queues `.load(key)` calls made in one event-loop tick, calls a batch function once with all keys, and maps results back; it also memoizes per key. The batch function must return an array the same length and order as the keys. Common mistakes: a shared global loader (cross-request cache, data leaks), missing keys not mapped to `null`/`[]`, and breaking batches by awaiting between loads.

### Q: How would you find N+1 in a production system?

Look at traces for repeated identical short spans under one request, at `pg_stat_statements` for statements with huge call counts and tiny mean time, and at per-request query counts in logs or metrics. In development, tools like Bullet (Rails), Django Debug Toolbar, or a query-count assertion in tests.

### Q: Does N+1 only happen with ORMs?

No. Any loop that awaits a query or service call per item has it: hand-written SQL, REST clients calling a downstream service per record, and GraphQL resolvers. ORMs just make it easy to trigger accidentally through lazy property access.

### Q: Would `Promise.all` over the N queries be an acceptable fix?

It reduces wall-clock latency but still sends N queries, takes up to N connections from the pool (starving other requests), and puts the same load on the database. Better to batch. If you must parallelize, bound concurrency (e.g. 5 at a time).

### Q: How does the same problem show up between microservices?

A service lists 50 orders, then calls the user service 50 times. Mitigate with batch endpoints (`ids=`), request-scoped DataLoader-style batching in the client, caching, replicating the needed fields (events) or composing at a gateway/BFF.

## Further reading

- Facebook `dataloader` README (GitHub) and the GraphQL docs page "Best Practices: Server-side batching and caching".
- Django docs: `select_related` and `prefetch_related`; Rails guides: "Active Record Query Interface" (eager loading associations).
- SQLAlchemy docs, "Relationship Loading Techniques".
- Use The Index, Luke (Markus Winand): joins, pagination and indexing for lookups.
- PostgreSQL docs: `pg_stat_statements`.

## Hands-on practice

Build a tiny Node.js API with an N+1 bug, count queries to prove it, then fix it with a JOIN and with batching (the DataLoader idea).

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
mkdir n1 && cd n1 && npm init -y && npm i pg
```

### Steps

1. Create `authors(id, name)` and `posts(id, author_id, title)`; seed 100 authors and 1000 posts.
2. Write `GET /posts` with `node:http` that fetches the latest 50 posts, then loops and runs `SELECT name FROM authors WHERE id = $1` per post.
3. Wrap `pool.query` in a counter that logs the query count per request; confirm 51 queries.
4. Fix 1: one query using `JOIN authors`. Confirm 1 query.
5. Fix 2: collect the author ids and run `SELECT ... WHERE id = ANY($1)`, then stitch in memory. Confirm 2 queries.
6. Write a minimal batch loader: `load(id)` calls in the same tick are collected via `queueMicrotask` into one `ANY($1)` query.
7. Add 20 ms of artificial network latency (`pg_sleep(0.02)` in each query) and compare end-to-end response times.

### Done when

- [ ] The naive handler is logged at 51 queries and the fixes at 1 and 2.
- [ ] Your loader turns 50 `load` calls into one query.
- [ ] The latency comparison shows the N+1 cost growing with N.
- [ ] You can explain when JOIN fan-out makes batching the better choice.

### Stretch

- Add a test using `node:test` asserting the max query count for the endpoint.
