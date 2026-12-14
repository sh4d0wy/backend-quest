---
title: Pagination (Offset vs Cursor)
slug: pagination
category: api-design
order: 3
must: true
xp: 20
summary: Return large collections in bounded pages, and choose between offset, keyset (cursor) and page-token styles based on size, consistency and sort needs.
readingMinutes: 17
exercises: []
---

## TL;DR

- Any list endpoint that can grow must be **paginated**: bounded response size, bounded query cost, bounded memory.
- **Offset pagination** (`LIMIT 20 OFFSET 40`) is simple and supports "jump to page 7", but gets **slower the deeper you go** (the database scans and discards `OFFSET` rows) and gives **duplicates or gaps** when rows are inserted or deleted between requests.
- **Keyset / cursor pagination** (`WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT 20`) uses an index to seek straight to the start of the page: **constant-ish cost at any depth and stable under concurrent writes**, but no random page access and it needs a deterministic, unique sort order.
- Expose the cursor as an **opaque token** so you can change its internals later. Return `nextCursor` (or a `Link: rel="next"` header) and let the client treat it as a black box.
- Always enforce a **default and maximum `limit`**. Do not return an exact total count by default; `COUNT(*)` on big tables is expensive.
- Interview default answer: *offset for small, admin-style, jump-to-page UIs; cursor for feeds, infinite scroll, large or fast-changing data, and public APIs.*

## Why paginate at all

An unbounded `GET /orders` returns a million rows. That costs: database time, network, server memory (a Node process serializing a 200 MB JSON array stalls its [event loop](/chapters/thread-pools-non-blocking-io)), client memory, and it is a free denial-of-service lever for any caller. Pagination turns each request into a bounded unit of work, which also makes it cacheable and [rate-limitable](/chapters/rate-limiting).

## Offset pagination

```sql
SELECT id, title, created_at
FROM posts
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 40;      -- page 3 with page size 20
```

API shape: `GET /posts?limit=20&offset=40` or `?page=3&pageSize=20`. Response often includes `total`.

**What the database does with `OFFSET 40`:** it must produce and then throw away the first 40 rows in sorted order. With an index on `(created_at, id)` it walks 40 index entries; at `OFFSET 1000000` it walks a million. Cost is O(offset + limit), so deep pages are slow and a scraper hitting `offset=5000000` can hurt the whole database.

**The consistency problem:** the data moves while the user pages.

```mermaid
sequenceDiagram
    participant U as User
    participant API
    participant DB
    U->>API: GET /posts?limit=3&offset=0
    API->>DB: newest 3 rows
    DB-->>U: [P10, P9, P8]
    Note over DB: someone publishes P11 (newest first)
    U->>API: GET /posts?limit=3&offset=3
    API->>DB: skip 3, take 3
    DB-->>U: [P8, P7, P6]
    Note over U: P8 is shown twice. If a row had been deleted instead, one row would be skipped.
```
*Figure: with offset paging, an insert at the front shifts everything and the next page repeats a row. A delete causes a skipped row.*

**Strengths:** trivial to implement, works with any sort order and any database, lets users jump to page N, and total page counts are easy to show.

**Weaknesses:** O(offset) cost, duplicates/gaps under writes, and `COUNT(*)` for totals.

### Making offset tolerable
- Cap `offset` and `limit` (for example, reject offset > 10,000, or tell clients to use filters).
- Always add a **tie-breaker** to `ORDER BY` (`id`) because without a unique sort key, rows with equal `created_at` can appear in a different order between queries, so pages overlap.
- Use a **deferred join** (fetch IDs from the index first, then join): `SELECT p.* FROM posts p JOIN (SELECT id FROM posts ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 100000) x ON x.id = p.id`. It avoids reading wide rows just to discard them. Still O(offset) on the index, so it only reduces the constant.
- Cache counts, or return an approximate count (`reltuples` in Postgres, `EXPLAIN` estimate), or skip the total.

## Keyset (cursor) pagination

Instead of "skip N rows", say "give me rows *after this one*".

```sql
-- first page
SELECT id, title, created_at FROM posts
ORDER BY created_at DESC, id DESC
LIMIT 21;                                  -- fetch limit+1 to know if there is a next page

-- next page; (created_at, id) of the last row of the previous page is the cursor
SELECT id, title, created_at FROM posts
WHERE (created_at, id) < ('2026-12-09T10:00:00Z', 4821)
ORDER BY created_at DESC, id DESC
LIMIT 21;
```

The row-value comparison `(created_at, id) < (?, ?)` is lexicographic and, with a composite [index](/chapters/indexing) on `(created_at DESC, id DESC)`, the database **seeks** directly to that position in the B-tree and reads 21 entries. Cost is O(log n + limit) no matter how deep the page is. See [B-Tree vs LSM Storage](/chapters/btree-vs-lsm-storage) for why seeks are cheap.

Databases without row-value comparison need the expanded form:
`WHERE created_at < :c OR (created_at = :c AND id < :id)`.

```mermaid
flowchart LR
    A["Client: GET /posts?limit=20"] --> B["Server: query LIMIT 21"]
    B --> C{"21 rows returned?"}
    C -- yes --> D["Return first 20, nextCursor = encode(last row's created_at, id)"]
    C -- no --> E["Return rows, nextCursor = null"]
    D --> F["Client: GET /posts?limit=20&cursor=eyJ..."]
    F --> G["Server: decode, WHERE (created_at,id) < cursor"]
    G --> B
```
*Figure: the cursor loop. Fetching `limit + 1` rows tells you whether another page exists without a COUNT query.*

**Strengths:** fast at any depth; stable because the position is anchored to a *value*, so inserts before the cursor do not shift later pages (no duplicates, no skips for rows ahead of the cursor); fits infinite scroll and "load more".

**Weaknesses:**
- **No random access.** You cannot jump to page 50, and you cannot easily say "page 3 of 17".
- **Needs a deterministic, unique, indexed sort.** Sort fields must be immutable-ish, and the tie-breaker (`id`) is mandatory. If a row's `updated_at` is the sort key and that changes between requests, it can show up twice or vanish.
- **Sorting by arbitrary columns** needs an index per sort order, and the cursor must encode every sort key.
- Going backwards ("previous page") needs a reversed query: flip comparison and order, then reverse results in code.
- Nullable sort columns complicate the comparison (decide `NULLS LAST` and encode it).

### Opaque cursors in Node.js

```js
// cursor = base64url(JSON of the sort key values). Treat as opaque on the client.
const encode = (row) => Buffer.from(JSON.stringify([row.created_at.toISOString(), row.id])).toString('base64url');
const decode = (c) => {
  try {
    const [ts, id] = JSON.parse(Buffer.from(c, 'base64url').toString());
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts)) || !Number.isInteger(id)) throw new Error();
    return { ts, id };
  } catch { return null; }                       // invalid cursor -> 400, never a 500
};

app.get('/posts', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);  // default 20, max 100
  let cur = null;
  if (req.query.cursor) {
    cur = decode(req.query.cursor);
    if (!cur) return res.status(400).json({ title: 'Invalid cursor', status: 400 });
  }
  const { rows } = cur
    ? await db.query(
        `SELECT id, title, created_at FROM posts
         WHERE (created_at, id) < ($1, $2)
         ORDER BY created_at DESC, id DESC LIMIT $3`, [cur.ts, cur.id, limit + 1])
    : await db.query(
        `SELECT id, title, created_at FROM posts
         ORDER BY created_at DESC, id DESC LIMIT $1`, [limit + 1]);
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  res.json({ data, nextCursor: hasMore ? encode(data[data.length - 1]) : null });
});
```

Why opaque: you can later add a sort key, switch to a different encoding, or **sign/encrypt** the cursor (so clients cannot tamper with it to read someone else's partition or inject values) without breaking anyone. Always use parameterized queries ([SQL Injection](/chapters/sql-injection)); the cursor is client input.

One more precision detail: PostgreSQL `timestamptz` has microsecond precision while JavaScript `Date` has milliseconds. Round-tripping `created_at` through a JS Date can truncate microseconds and cause skipped or repeated rows at page boundaries. Encode the timestamp as the original string or as a monotonically increasing `id` / `bigint` sort key to avoid this.

## Other styles

| Style | How it works | Notes |
|-------|--------------|-------|
| **Page number** | `?page=3&per_page=20` | Offset in disguise (`offset = (page-1) * per_page`) |
| **Page token** | `?pageToken=abc` | Google APIs (AIP-158): opaque token, same family as cursors |
| **Seek by ID** | `?after_id=4821` or Stripe's `starting_after=ch_123` | Simplest keyset when sorting by ID |
| **Time-window** | `?since=2026-12-01&until=2026-12-02` | Great for logs/events/exports; naturally index-friendly |
| **Link headers** | `Link: <...?cursor=x>; rel="next"` | GitHub style, RFC 8288; body stays a bare array |
| **Snapshot / PIT** | Search engines: Elasticsearch `search_after` with a point-in-time | Consistent view across pages of a changing index |
| **Streaming / export** | Server-side DB cursor or a bulk export job | For millions of rows, do not page over HTTP at all |

Response conventions: a top-level object `{ "data": [...], "nextCursor": "...", "hasMore": true }`, or `Link` headers. Include `limit` echoes if you clamp the value. Provide `prevCursor` only if you actually support going back.

## Total counts and "page X of Y"

`SELECT COUNT(*)` with filters scans many rows (in Postgres, MVCC means no cheap exact count). Options:

1. **Do not return it**; show "Next" only (what most feeds do).
2. **Approximate**: planner statistics, or a capped count (`SELECT COUNT(*) FROM (SELECT 1 FROM t WHERE ... LIMIT 1001) x` gives "1000+").
3. **Cache or maintain** a counter (incrementing counters have write-contention trade-offs).
4. Return it only on the first request or on explicit `?includeTotal=true`.

## Pagination in other stores

- **DynamoDB**: no offset at all. `Query` returns `LastEvaluatedKey`, which you pass back as `ExclusiveStartKey`. Cursor pagination is the only model; sharded/partitioned stores behave like this ([Sharding](/chapters/sharding-partitioning)).
- **MongoDB**: `skip/limit` has the same O(skip) trap; prefer range queries on `_id` or an indexed field.
- **Elasticsearch**: `from + size` is capped by `index.max_result_window` (10,000 by default); use `search_after` (with PIT) for deep paging, and the scroll API for bulk export.
- **Cassandra / Kafka-style logs**: paging state tokens or offsets are the native primitive.
- **GraphQL**: the Relay connection spec standardizes cursors: `edges { cursor node }`, `pageInfo { hasNextPage endCursor }`, and `first/after`. See [GraphQL](/chapters/graphql).
- **Merging pages across shards**: scatter-gather queries must fetch `offset + limit` rows from every shard and merge, so deep offsets multiply cost. Another reason distributed systems favor cursors ([Sharding](/chapters/sharding-partitioning)).

## Choosing

```mermaid
flowchart TD
    Q1{"Dataset small and slow-changing?<br/>Need jump-to-page UI?"} -- yes --> OFF["Offset / page number<br/>cap the max offset"]
    Q1 -- no --> Q2{"Feed, infinite scroll,<br/>big or fast-changing, public API?"}
    Q2 -- yes --> CUR["Cursor / keyset<br/>opaque token, tie-breaker sort"]
    Q2 -- no --> Q3{"Bulk export or ETL?"}
    Q3 -- yes --> EXP["Stream / export job<br/>time-window chunks"]
    Q3 -- no --> CUR
```
*Figure: a decision path for picking the style.*

## Real-world examples

- **Stripe**: list endpoints take `limit`, `starting_after`, `ending_before` (object IDs as cursors) and return `has_more`. No page numbers and no totals by default.
- **GitHub REST**: `per_page` (max 100) and `page`, but responses carry a `Link` header with `next`, `prev`, `first`, `last` relations; clients are told to follow the links and not construct URLs. Some endpoints (events, commits via GraphQL) are cursor based.
- **Twitter/X, Instagram, Facebook feeds**: cursors, because feeds change continuously and nobody jumps to page 400. See [Design a News Feed](/chapters/design-news-feed).
- **Slack**: `cursor` plus `response_metadata.next_cursor`, with `limit`.
- **Google Search / web UIs** historically used page numbers up to a limit (about 10-ish pages of results are really reachable), showing that deep random access is rarely valuable to humans.
- **Elasticsearch deep paging**: the 10,000-result window is an explicit guardrail forcing `search_after`.

## Trade-offs

- **Simplicity vs scalability**: offset takes minutes to implement; keyset needs index design, cursor encoding and sort discipline but scales.
- **Random access vs stability**: page numbers let users jump; cursors guarantee no duplicates/skips for the stable portion of the dataset.
- **Total counts vs latency**: exact totals cost a scan; approximate or absent totals keep p99 low ([Latency Percentiles](/chapters/latency-percentiles)).
- **Freshness vs consistency**: a cursor over a live table shows new rows only when the client restarts from page one; a snapshot/PIT gives consistency but holds resources (open snapshot, index segments).
- **Cursor transparency**: opaque tokens are flexible and tamper-resistant but hard to debug; transparent `?after_id=` is easy to reason about but locks you into the format.
- **Multi-column sorts**: each supported sort order is another index and another cursor shape. Offer a small set of sorts.
- **Page size**: small pages mean more round trips; large pages mean bigger payloads and slower first byte. 20 to 100 is the usual range; cap it server-side.
- **Caching**: offset pages are cacheable by URL but are invalidated by any insert; cursor pages for old data are immutable and cache extremely well ([HTTP Caching](/chapters/http-caching)).

## Common pitfalls

1. **No tie-breaker in `ORDER BY`.** Sorting by `created_at` alone with equal timestamps yields non-deterministic order, so pages overlap or skip rows. Always append a unique column such as `id`.
2. **Cursor on a non-unique or mutable column** (`score`, `updated_at`). Rows move between pages mid-scan. Use immutable keys or a snapshot.
3. **Unbounded `limit`.** `?limit=1000000` bypasses the whole point. Clamp it and validate it as an integer.
4. **`OFFSET` on big tables in hot paths** discovered only in production.
5. **Index mismatch**: the `ORDER BY` and `WHERE` columns do not match any index, so keyset pagination still sorts the full table. Verify with `EXPLAIN`. See [Query Optimization](/chapters/query-optimization).
6. **Cursor tampering/leaks**: unsigned cursors that embed internal IDs or tenant filters. Validate, sign, and still re-apply authorization on every request ([Authentication vs Authorization](/chapters/authentication-vs-authorization)).
7. **Timestamp precision loss** between database and JS `Date`, creating infinite loops or skipped rows at page boundaries.
8. **`COUNT(*)` on every request.**
9. **Returning a bare array**, leaving no room for `nextCursor`; changing it later is a breaking change.
10. **Treating "empty page" as the end signal**: with filtered scans, a page can be empty while more data exists. Use an explicit `hasMore`/`nextCursor: null`.
11. **Paginating in application memory**: loading all rows and slicing in Node. Paginate in the database.
12. **N+1 on each page**: paginating the parents is fine but lazily loading children per row multiplies queries. See [N+1 Query Problem](/chapters/n-plus-one-query-problem).

## Interview questions

**1. Offset vs cursor pagination: differences and when to use each?**
Offset skips N rows and is O(offset) in cost, can duplicate/skip under concurrent writes, but allows page jumping. Cursor anchors to the last seen key using an index seek: constant cost per page and stable, but sequential only and needs a unique ordered key. Use offset for small admin tables, cursor for feeds, large and fast-changing data and public APIs.

**2. Why is `OFFSET 1000000` slow even with an index?**
The index gives order, but the engine still has to step over a million entries (and often fetch the heap rows) before returning the first row. There is no way to "jump to the Nth" in a B-tree without counting.

**3. How do you implement keyset pagination for `ORDER BY created_at DESC`?**
Sort by `(created_at DESC, id DESC)`, back it with a composite index, and filter `WHERE (created_at, id) < (:lastCreatedAt, :lastId)`. Fetch `limit + 1` rows to compute `hasMore`, and encode the last row's key as an opaque token.

**4. What if the user needs to sort by a non-unique column such as price?**
Make the sort unique by appending the primary key (`ORDER BY price, id`), include both in the cursor and the comparison. Provide an index on `(price, id)`. Limit which sorts are allowed.

**5. How do you provide "page 5 of 20" with a cursor API?**
You mostly cannot. Alternatives: hybrid (offset within a bounded range, cursors beyond), precompute page boundaries, an approximate count, or change the UX to infinite scroll/search. Often the real answer is "redesign the UI".

**6. How do you paginate a result that is merged from several shards?**
Each shard returns its top `limit` after the cursor, and the coordinator merges and trims. With offset you need `offset + limit` from every shard, which is why cursors scale better. See [Sharding & Partitioning](/chapters/sharding-partitioning).

**7. What happens if rows are inserted while a client is paginating?**
Offset: duplicates (insert before) or skips (delete before). Cursor: items ahead of the cursor are not affected, and new items appear only at the head, which the client sees on refresh. For fully consistent reads over a changing set, use a snapshot or point-in-time ID.

**8. Why make cursors opaque?**
Freedom to change the sort keys and encoding, prevents clients from synthesizing values, allows signing and expiry, and signals "do not parse this". Document only that it is a string to pass back.

**9. How would you paginate GraphQL?**
Relay connections: `first`/`after` arguments, `edges.cursor`, `pageInfo.endCursor/hasNextPage`. The cursor is again opaque. See [GraphQL](/chapters/graphql).

**10. How do you return a total count cheaply?**
Don't by default; or use planner estimates, a capped count (1000+), a materialized/cached count, or compute it only on request.

**11. Write the pagination for 10 million rows exported nightly.**
Do not use HTTP paging at all if possible; use keyset batches (`WHERE id > :last ORDER BY id LIMIT 5000`), a streaming DB cursor, or an export job that writes a file to object storage ([CDN & Object Storage](/chapters/cdn-object-storage)).

## Further reading

- Markus Winand, "Use The Index, Luke": "Paging Through Results" (keyset pagination, the seek method) at use-the-index-luke.com.
- Google AIP-158 (Pagination) at aip.dev.
- GraphQL Cursor Connections Specification (Relay).
- Stripe API reference: Pagination.
- RFC 8288 (Web Linking) for `Link` headers.
- Elasticsearch docs: "Paginate search results" (`search_after`, point in time).

## Hands-on practice

You will load a million rows into Postgres and measure offset against keyset pagination, then show how offset pages shift when new rows arrive. This exercises the chapter's performance and consistency trade-offs with real numbers.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres
```

### Steps

1. Create and fill a table:

   ```sql
   CREATE TABLE posts (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL, title text);
   INSERT INTO posts (created_at, title)
   SELECT now() - (g || ' seconds')::interval, 'post ' || g FROM generate_series(1, 1000000) g;
   CREATE INDEX posts_created_idx ON posts (created_at DESC, id DESC);
   ANALYZE posts;
   ```

2. Run `EXPLAIN (ANALYZE, BUFFERS)` for `ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 900000` and note the time and rows scanned.
3. Write the keyset version using a row comparison `WHERE (created_at, id) < ($1, $2)` with the same ordering and `LIMIT 20`, and `EXPLAIN ANALYZE` it.
4. Write a small `node:http` endpoint `GET /posts?cursor=...&limit=20` (install `pg`) that returns an opaque base64url cursor with the last row's `created_at` and `id`, and `nextCursor: null` at the end.
5. Reproduce the offset drift: fetch page 1 with offset, insert 5 new newest rows, fetch page 2, and observe duplicates. Repeat with the cursor and observe none.
6. Reject tampered cursors and `limit` values above 100 with `400`.

### Done when

- [ ] You have recorded both execution times and the offset one is clearly slower on deep pages.
- [ ] The keyset query uses an index scan with no sort node in the plan.
- [ ] Walking all pages with the cursor yields every row exactly once, even with concurrent inserts.
- [ ] A malformed cursor returns `400`.

### Stretch

- Support a `sort=title` option and show why it needs a tiebreaker on `id`.
- Add a cheap approximate total using `pg_class.reltuples`.
