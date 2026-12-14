---
title: Query Optimization
slug: query-optimization
category: performance-reliability
order: 5
must: true
xp: 20
summary: Find slow SQL with EXPLAIN, understand what the planner is doing, and fix it with the right indexes, query shapes and schema choices.
readingMinutes: 22
exercises: []
---

## TL;DR

- Optimise with a loop: **measure** (slow query log, `pg_stat_statements`), **explain** (`EXPLAIN (ANALYZE, BUFFERS)`), **change one thing** (index, rewrite, schema), **re-measure**. Never guess.
- The planner picks a plan by **estimated cost** using table **statistics**. Most "mystery" slowness is a bad estimate, a missing or unusable **index**, or doing **too much work** (too many rows, too many round trips).
- The biggest wins in order: avoid unnecessary queries ([N+1](/chapters/n-plus-one-query-problem)), return fewer rows and columns, use the right [index](/chapters/indexing), keep predicates **sargable**, paginate with **keyset** pagination, and keep statistics fresh.
- Read plans for: **Seq Scan vs Index Scan vs Index Only Scan**, **join algorithm** (nested loop / hash / merge), **row estimate vs actual** mismatch, **sort/hash spilling to disk**, and **buffer reads**.
- Examples use PostgreSQL syntax; the ideas (plans, indexes, selectivity) apply to MySQL, SQL Server and others with different command names.

## Why queries get slow

A query is slow because it reads too many pages, does too much CPU work on them (sort, hash, aggregate), waits on locks, or makes too many round trips. Time scales with **data touched**, not with result size: `SELECT count(*) FROM events WHERE user_id = 7` may return one number after scanning 500 million rows.

The cost hierarchy to keep in mind (rough orders of magnitude): memory access nanoseconds, SSD random read ~100 microseconds, network round trip within a region ~0.5 ms, disk-heavy scan far more. Therefore: **fewer round trips, fewer pages, sequential over random** (unless an index lets you skip nearly everything).

```mermaid
flowchart TD
    A[Slow endpoint reported] --> B[Find slow queries: slow log, pg_stat_statements, APM traces]
    B --> C[Run EXPLAIN ANALYZE with realistic data]
    C --> D{Where is the time?}
    D -->|Seq scan on big table| E[Add or fix index, make predicate sargable]
    D -->|Row estimate far off actual| F[ANALYZE, extended statistics, rewrite]
    D -->|Sort or hash spills to disk| G[Index for ORDER BY, raise work_mem, reduce rows]
    D -->|Too many queries| H[Batch, JOIN, fix N+1, cache]
    D -->|Lock waits| I[Shorter transactions, see locking]
    E --> J[Re-measure]
    F --> J
    G --> J
    H --> J
    I --> J
```
*Figure: the optimisation workflow. Diagnose first; each symptom has a different remedy.*

## Step 1: find the slow queries

- **Slow query log** (`log_min_duration_statement = 200` in Postgres, `slow_query_log` in MySQL).
- **`pg_stat_statements`**: aggregates by normalised query: total time, mean, calls, rows. Sort by **total time**, because a 5 ms query called 10 million times matters more than a 2 s nightly report.
- **APM / tracing** to link queries to endpoints (see [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing)) and watch **p95/p99**, not just averages (see [Latency Percentiles](/chapters/latency-percentiles)).

## Step 2: read the plan

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT o.id, o.total, c.name
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'pending' AND o.created_at > now() - interval '7 days'
ORDER BY o.created_at DESC
LIMIT 50;
```

`EXPLAIN` alone shows the *estimated* plan. `ANALYZE` **executes** the query and adds actual times and row counts (so wrap writes in a transaction you roll back). `BUFFERS` shows pages hit in cache vs read from disk.

Plans are trees; execution flows from the leaves up. For every node compare **estimated rows vs actual rows**, note **actual time**, **loops** (the per-loop figures must be multiplied), and **rows removed by filter** (a large number means work discarded late).

### Scan types

| Node | Meaning | When it is right |
|------|---------|------------------|
| **Seq Scan** | Read the whole table | Small tables, or queries that need a large fraction of rows. Not automatically bad. |
| **Index Scan** | Walk the B-tree, fetch each matching row from the heap | Few rows match (high selectivity) |
| **Index Only Scan** | Answer from the index alone, if visibility map says pages are all-visible | Covering index, read-mostly tables |
| **Bitmap Heap Scan** | Collect matching row locations from one or more indexes, then read heap pages in order | Medium selectivity, combining indexes with AND/OR |

The planner chooses a Seq Scan on purpose when a predicate matches maybe 10 to 20%+ of rows: random heap reads for that many rows cost more than one sequential pass.

### Join algorithms

| Algorithm | How | Best for |
|-----------|-----|----------|
| **Nested Loop** | For each outer row, probe the inner side (ideally via index) | Small outer set + indexed inner lookups |
| **Hash Join** | Build a hash table from the smaller side, probe with the other | Large unsorted inputs, equality joins |
| **Merge Join** | Walk two sorted inputs together | Inputs already sorted (by index) or very large |

A nested loop over 1M outer rows with a seq-scanned inner table is the classic disaster, typically caused by a wrong row estimate (the planner thought 10 rows).

```mermaid
flowchart TB
    L[Limit 50] --> S[Sort: created_at DESC]
    S --> HJ[Hash Join on customer_id = c.id]
    HJ --> O[Bitmap Heap Scan: orders<br/>Recheck: status=pending AND created_at > ...]
    HJ --> H[Hash]
    H --> C[Seq Scan: customers]
    O --> BI[Bitmap Index Scan: idx_orders_status_created]
```
*Figure: a typical plan tree. Read from the leaves (scans) up to the root (Limit). The sort could disappear entirely with an index matching the ORDER BY.*

## Step 3: the fixes

### 3.1 Indexes that match the query

An index helps when it lets the engine jump to a small set of rows. Design for the **query's shape** (see [Indexing](/chapters/indexing) and [B-Tree vs LSM](/chapters/btree-vs-lsm-storage)):

- **Composite indexes follow the leftmost-prefix rule**: an index on `(status, created_at)` serves `WHERE status = ?` and `WHERE status = ? AND created_at > ?`, but not `WHERE created_at > ?` alone.
- **Order columns**: equality columns first, then the range or sort column. `WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50` is answered by `(status, created_at)` directly, with no sort node and an early stop after 50 rows.
- **Covering index** (`INCLUDE (total)` in Postgres) enables Index Only Scans by carrying the selected columns.
- **Partial index**: `CREATE INDEX ON orders (created_at) WHERE status = 'pending'` is small and fast if you only query that subset.
- **Expression index** for computed predicates: `CREATE INDEX ON users (lower(email))` supports `WHERE lower(email) = ?`.
- **Foreign keys are not automatically indexed** in Postgres; joins and cascading deletes on the child column need one.
- Each index **slows writes** and uses disk and memory. Drop unused ones (`pg_stat_user_indexes.idx_scan = 0`) and avoid redundant prefixes.
- Build on live tables with `CREATE INDEX CONCURRENTLY`.

### 3.2 Keep predicates sargable

"Sargable" = Search ARGument ABLE: the engine can use an index. Wrapping the column in a function or expression usually prevents it.

| Not sargable | Sargable rewrite |
|--------------|------------------|
| `WHERE date(created_at) = '2025-03-01'` | `WHERE created_at >= '2025-03-01' AND created_at < '2025-03-02'` |
| `WHERE lower(email) = 'a@b.c'` | store normalised, or expression index on `lower(email)` |
| `WHERE amount + 10 > 100` | `WHERE amount > 90` |
| `WHERE name LIKE '%son'` | trigram (`pg_trgm`) GIN index, or full-text search |
| `WHERE id::text = '42'` | `WHERE id = 42` (match types, avoid implicit casts) |
| `WHERE a = 1 OR b = 2` (one index) | `UNION ALL` of two indexed queries, or index both |

`LIKE 'abc%'` (prefix) can use a B-tree (with the right operator class or `C` collation); a leading wildcard cannot. Type mismatches such as comparing a `varchar` column with an integer parameter can force a cast on every row.

### 3.3 Fetch less

- **Avoid `SELECT *`**: more bytes read, sent and deserialised; prevents index-only scans; breaks when columns are added.
- **Filter early** in SQL, not in application code. Never load a table to filter it in Node.
- **`LIMIT`** whenever you only need some rows; combine with an index that supports the `ORDER BY`.
- **`EXISTS` instead of `COUNT(*) > 0`**, which can stop at the first match.
- **Avoid counting huge tables on every request**. Exact `count(*)` is O(n) in MVCC databases. Use approximate counts, cached counters, or "has more" flags.

### 3.4 Pagination: `OFFSET` vs keyset

```sql
-- Slow for deep pages: the engine reads and discards 100000 rows
SELECT * FROM orders ORDER BY id LIMIT 50 OFFSET 100000;

-- Keyset (seek) pagination: constant cost with an index on id
SELECT * FROM orders WHERE id > $last_seen_id ORDER BY id LIMIT 50;
```

For multi-column sort use a row comparison: `WHERE (created_at, id) < ($ts, $id) ORDER BY created_at DESC, id DESC`. See [Pagination](/chapters/pagination).

### 3.5 Round trips: N+1 and batching

The most common production slowness is not a single slow query but 1 + N fast ones: loading 100 orders, then 100 queries for each customer. Fix with a `JOIN`, `WHERE id = ANY($1)` batch, or a DataLoader. Details in [N+1 Query Problem](/chapters/n-plus-one-query-problem).

```js
// N+1
for (const o of orders) o.customer = await db.query('SELECT * FROM customers WHERE id = $1', [o.customer_id]);

// 1 query
const ids = [...new Set(orders.map((o) => o.customer_id))];
const { rows } = await db.query('SELECT * FROM customers WHERE id = ANY($1)', [ids]);
const byId = new Map(rows.map((c) => [c.id, c]));
for (const o of orders) o.customer = byId.get(o.customer_id);
```

Also batch writes: a multi-row `INSERT ... VALUES (...), (...)`, `COPY` for bulk loads, or `unnest()` arrays, rather than one statement per row.

### 3.6 Statistics and estimation

The planner estimates row counts from statistics collected by `ANALYZE` (histograms, most-common values, distinct counts). When the estimate is far off:

- Run `ANALYZE table` (autovacuum usually does it, but a bulk load can outrun it).
- Raise the statistics target for skewed columns.
- Use **extended statistics** (`CREATE STATISTICS`) for correlated columns (`city` and `zip`), which the planner otherwise assumes independent.
- Beware **parameter sniffing / generic plans** with prepared statements: a plan good for a rare value may be reused for a common one.
- Dead rows (bloat) from heavy updates slow scans; ensure autovacuum keeps up.

### 3.7 Sorting, grouping and memory

A `Sort` or `HashAggregate` node showing "Disk: ... kB" **spilled** because it exceeded `work_mem`. Options: add an index that provides the order, reduce the rows before sorting, or raise `work_mem` carefully (it applies *per node per connection*, so a large global value can exhaust RAM under concurrency).

### 3.8 Schema and architecture levers

When a query is inherently expensive, change the *shape of the problem*:

- **Denormalise** or maintain summary tables for hot aggregates (see [Normalization vs Denormalization](/chapters/normalization-vs-denormalization)).
- **Materialised views** refreshed on a schedule for dashboards.
- **Partitioning** (by time) so queries and deletes touch only recent partitions (see [Sharding & Partitioning](/chapters/sharding-partitioning)).
- **Read replicas** to offload reporting (watch replication lag; see [Replication](/chapters/replication)).
- **Caching** hot results (see [Caching Strategies](/chapters/caching-strategies)), and move analytics to a column store.
- **Connection pooling** so hundreds of app instances don't swamp the database (see [Connection Pooling](/chapters/connection-pooling)).
- **Shorten transactions** and avoid lock contention (see [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking) and [Isolation Levels](/chapters/isolation-levels)); a query can be slow because it is waiting.

## A worked example

Query: the latest pending orders for a dashboard, 50 million rows in `orders`, taking 2.4 s.

```sql
SELECT id, total, created_at FROM orders
WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50;
```

1. `EXPLAIN ANALYZE` shows `Seq Scan on orders (rows removed by filter: 49,800,000)` then `Sort`. It reads everything, then sorts the 200k matches.
2. Add `CREATE INDEX CONCURRENTLY idx_orders_status_created ON orders (status, created_at DESC);`.
3. The plan becomes `Index Scan using idx_orders_status_created ... Limit`: it reads the first 50 index entries, then stops. Time: ~1 ms.
4. Further: a partial index `WHERE status = 'pending'` makes it smaller if "pending" is rare, and `INCLUDE (total)` allows an index-only scan.
5. Verify under production-like data volume and watch write latency for the new index.

## Real-world examples

- **GitHub** and **Shopify** have published fixes for pathological queries: missing composite indexes, unbounded `OFFSET` pagination, and N+1 patterns; Shopify's ecosystem tooling (e.g. Rails query analysis) flags such cases.
- **Notion/Figma**-scale systems hit planner misestimates and `OFFSET` limits as tables passed hundreds of millions of rows, moving to keyset pagination and partitioning.
- **Discourse** and other Rails apps use `pg_stat_statements` plus `EXPLAIN` in review for new queries.
- **Stripe**-like ledgers favour narrow, indexed, append-only tables and carefully designed composite keys.
- Everywhere: the "works on 1,000 dev rows, dies at 10M prod rows" story; always test with realistic volumes.

## Trade-offs

| Technique | Gain | Cost |
|-----------|------|------|
| More indexes | Faster reads | Slower writes, more storage and cache pressure, longer vacuum |
| Denormalisation / summary tables | Cheap reads | Write complexity, risk of inconsistency |
| Caching | Removes load | Staleness and invalidation complexity |
| Bigger `work_mem` | Fewer spills | Memory risk under concurrency |
| Replicas | Read scale | Lag, stale reads |
| Query hints / forcing plans | Immediate fix | Brittle as data changes; prefer fixing stats and indexes |

## Common pitfalls

- **Optimising without measuring** or on tiny datasets where the planner picks a different plan.
- **Index on a low-selectivity column** alone (`boolean`, `status` with 3 values): rarely used. Combine in a composite or use a partial index.
- **Wrong column order** in composite indexes.
- **Functions on indexed columns** and implicit casts.
- **`OFFSET` pagination** on large tables.
- **`SELECT *`** and loading entire rows in the ORM when two columns suffice.
- **ORM lazy loading** creating N+1 silently.
- **Reading `EXPLAIN` without `ANALYZE`**, and trusting estimates.
- **Running `EXPLAIN ANALYZE` on a destructive statement** in production: it really executes.
- **Adding an index in production without `CONCURRENTLY`**, taking a write lock.
- **Over-indexing** every column "just in case".
- **Large `IN (...)` lists** of thousands of values: use `= ANY($1)` with an array, or a join to a temp table or `VALUES`.

## Interview questions

### Q: A query is slow in production. What do you do?

Reproduce with representative data and run `EXPLAIN (ANALYZE, BUFFERS)`. Look for Seq Scans on big tables, estimate vs actual mismatches, sorts spilling to disk, nested loops with large outer sets, and lock waits. Fix the root cause (index, rewrite, statistics, schema), then re-measure and watch write impact and other queries.

### Q: Why might the database ignore my index?

The predicate is not sargable (function or cast on the column); the query matches a large fraction of rows so a scan is cheaper; stats are stale and the planner misestimates; the leftmost prefix isn't used; types mismatch; or the table is so small that scanning is cheaper. Check with `EXPLAIN`, not assumptions.

### Q: Explain the leftmost-prefix rule.

A composite B-tree index is sorted by the first column, then the second within equal first values, and so on. So it can efficiently serve predicates on a leading subset of columns. `(a, b, c)` serves `a`, `a,b`, `a,b,c`; a query on only `b` can't seek and needs a full index scan.

### Q: Why is `OFFSET 100000` slow and what is the alternative?

The engine must produce and discard all skipped rows, so cost grows with the offset, and results shift if rows are inserted between pages. Keyset pagination uses `WHERE (sort_key) > last_seen ORDER BY sort_key LIMIT n` with an index: constant cost and stable pages, but no random page jump.

### Q: Hash join vs nested loop vs merge join?

Nested loop: per outer row, probe the inner (great with an index and a small outer). Hash join: build a hash table on the smaller input, probe with the other (good for big equality joins, needs memory). Merge join: both inputs sorted, linear merge (good when already ordered). Bad choices usually come from bad row estimates.

### Q: What is a covering index?

An index containing all columns a query needs, so the engine returns results from the index without visiting the table (Index Only Scan). It saves random heap reads at the cost of a larger index and slower writes.

### Q: How do you add an index to a huge live table safely?

`CREATE INDEX CONCURRENTLY` in Postgres (or online DDL in MySQL), monitor progress and disk, check the index is valid afterwards (a failed concurrent build leaves an invalid index), and verify the plan changes and writes aren't hurt.

### Q: When is a Seq Scan the right choice?

When most of the table is needed, or the table is small. Reading pages sequentially is much cheaper than many random index lookups at low selectivity, and the planner knows this.

### Q: Beyond SQL tuning, how do you handle a read-heavy slow aggregate?

Precompute with a materialised view or summary table, cache, use a replica or an analytics store, or partition and prune. Decide on acceptable staleness.

## Further reading

- PostgreSQL documentation: "Using EXPLAIN", "Performance Tips", "Indexes".
- Markus Winand, *SQL Performance Explained* and use-the-index-luke.com.
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 3 (storage and retrieval).
- Postgres `pg_stat_statements` documentation; explain.depesz.com and the `pev2` plan visualiser.
- Percona and Use The Index, Luke articles on MySQL index design.

## Hands-on practice

Take a slow query on a seeded table, read its plan, fix it with an index and a rewrite, and prove the improvement with numbers. This is the chapter's core idea: measure, read the plan, change one thing, measure again.

### Setup

```bash
docker run -d --name qo-lab -e POSTGRES_PASSWORD=pw -p 5442:5432 postgres:17
export PGPASSWORD=pw
psql -h localhost -p 5442 -U postgres
```

### Steps

1. Create and seed the data:
   ```sql
   CREATE TABLE orders (id bigserial PRIMARY KEY, customer_id int, status text, total numeric, created_at timestamptz);
   INSERT INTO orders (customer_id, status, total, created_at)
   SELECT (random()*50000)::int, (ARRAY['new','paid','shipped','cancelled'])[1+(random()*3)::int],
          random()*500, now() - random()*interval '365 days'
   FROM generate_series(1, 2000000);
   ANALYZE orders;
   ```
2. Run `EXPLAIN (ANALYZE, BUFFERS)` on `SELECT * FROM orders WHERE customer_id = 123 ORDER BY created_at DESC LIMIT 20;` and note the node type, rows scanned and time.
3. Add `CREATE INDEX ON orders (customer_id, created_at DESC);`, run `ANALYZE`, and explain again. Record the plan change and timing.
4. Break the index on purpose: query `WHERE date(created_at) = '2026-01-01'` and `WHERE customer_id::text = '123'`. Show the plan falling back to a sequential scan, then rewrite each to be index-friendly (range predicate, no cast).
5. Try `SELECT *` versus selecting only needed columns with a covering index (`INCLUDE`) and look for `Index Only Scan`.
6. Compare `OFFSET 100000 LIMIT 20` with keyset pagination (`WHERE (created_at, id) < (...)`).
7. Write a before/after table in `NOTES.md`.

### Done when

- [ ] You can point to the exact plan node that was slow before (a sequential scan or sort) and what replaced it.
- [ ] Execution time drops by at least 10x for the indexed lookup.
- [ ] Both non-sargable queries are fixed and you can say why they could not use the index.
- [ ] You have a plan showing `Index Only Scan` with a low heap fetch count.

### Stretch

- Enable `pg_stat_statements` and find your slowest query from it rather than by guessing.
- Check what happens to insert speed with five extra indexes, and note the trade-off.
