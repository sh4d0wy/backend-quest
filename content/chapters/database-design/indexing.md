---
title: Indexing (B-tree, Composite, Covering)
slug: indexing
category: database-design
order: 4
must: true
xp: 20
summary: How B-tree indexes work, how to design composite and covering indexes, and how to read a query plan to know whether an index is actually used.
readingMinutes: 24
exercises: []
---

## TL;DR

- An **index** is a separate, sorted data structure that maps column values to row locations, so the database can find rows without scanning the whole table. It trades **faster reads** for **slower writes and extra storage**.
- The default index type in nearly every relational database is the **B-tree** (really a B+tree): balanced, sorted, a few levels deep even for hundreds of millions of rows, and good for equality, ranges, `ORDER BY` and prefix matches.
- **Composite indexes** cover several columns and obey the **leftmost-prefix rule**: `(a, b, c)` helps queries filtering on `a`, `a,b`, or `a,b,c`, but not on `b` alone. Column order matters: equality columns first, then the range or sort column.
- A **covering index** contains every column a query needs, so the database answers from the index alone (an **index-only scan**) without touching the table.
- Indexes are only useful if the planner uses them. Read `EXPLAIN (ANALYZE, BUFFERS)`, watch for sequential scans on big tables, non-sargable predicates (`WHERE lower(email) = ...` without a matching expression index), low-selectivity columns and stale statistics.

## Why indexes exist

Without an index, `SELECT * FROM orders WHERE customer_id = 42` must read every row: a **full table scan**, O(n). With a B-tree on `customer_id`, the database descends a tree in O(log n) page reads, then fetches the matching rows.

Databases store data in fixed-size **pages** (8 KB in Postgres, 16 KB in InnoDB). Disk and even memory access is by page, so the cost model is "how many pages do I touch?" A B-tree has a very high **fan-out** (hundreds of keys per page), so 100 million rows fit in a tree of 3 to 4 levels. The upper levels stay cached in memory, so a lookup is often 1 or 2 actual disk reads.

## B-tree structure

```mermaid
flowchart TD
    R["Root page<br/>[ 30 | 60 ]"]
    R --> A["Internal<br/>[ 10 | 20 ]"]
    R --> B["Internal<br/>[ 40 | 50 ]"]
    R --> C["Internal<br/>[ 70 | 80 ]"]
    A --> L1["Leaf: 1..9<br/>(key, row ptr)"]
    A --> L2["Leaf: 10..19"]
    A --> L3["Leaf: 20..29"]
    B --> L4["Leaf: 30..39"]
    B --> L5["Leaf: 40..49"]
    B --> L6["Leaf: 50..59"]
    L1 -.next leaf.-> L2 -.-> L3 -.-> L4 -.-> L5 -.-> L6
```
*Figure: a B+tree. Internal pages route the search; leaf pages hold the sorted keys with pointers to rows and are linked left-to-right, which is what makes range scans and `ORDER BY` cheap.*

Properties to be able to explain:

- **Balanced:** every leaf is at the same depth, so lookups have predictable cost.
- **Sorted leaves, linked:** `WHERE price BETWEEN 10 AND 20` finds the first key, then walks the leaf chain. `ORDER BY` on the indexed column needs no sort.
- **Inserts** go to the right leaf; if it is full, the page **splits**, possibly cascading upward. Random keys (UUID v4) cause splits and cache misses everywhere; monotonically increasing keys append to the right edge. See [B-tree vs LSM Storage](/chapters/btree-vs-lsm-storage) for the write-path comparison with log-structured engines.
- **Updates and deletes** also modify the index: every index on a table is extra write work.

### Clustered vs secondary indexes

- **MySQL InnoDB:** the table **is** a B-tree on the primary key (a **clustered index**); rows live in the leaves. A **secondary index** stores the indexed columns plus the **primary key**, so a secondary lookup does a second descent in the clustered index ("bookmark lookup"). Consequences: keep primary keys short and sequential; every secondary index carries a copy of the primary key.
- **PostgreSQL:** the table is an unordered **heap**; all indexes are secondary and point to a **tuple id (ctid)** into the heap. Rows can be physically ordered once with `CLUSTER`, but that order is not maintained.
- **SQL Server** lets you choose one clustered index per table; **Oracle** has index-organized tables as an option.

## Other index types (know they exist)

| Type | Good for | Notes |
|------|----------|-------|
| **B-tree** | `=`, `<`, `>`, `BETWEEN`, `ORDER BY`, `LIKE 'abc%'`, `IS NULL` | The default |
| **Hash** | Pure equality | Rarely better than B-tree; Postgres hash indexes are WAL-logged since v10 |
| **GIN** (inverted) | `jsonb` containment, arrays, full-text search | Slower to update, great for "contains" |
| **GiST / SP-GiST / R-tree** | Geospatial, ranges, nearest neighbor | PostGIS |
| **BRIN** | Huge, naturally ordered tables (time-series append-only) | Tiny; stores min/max per block range |
| **Bitmap** (Oracle, warehouses) | Low-cardinality columns in analytics | Poor for concurrent OLTP writes |
| **Partial** | Index only some rows: `WHERE deleted_at IS NULL` or `WHERE status = 'pending'` | Small and fast for hot subsets |
| **Expression / functional** | `ON users (lower(email))` | Query must use the same expression |
| **Unique** | Enforces uniqueness | Also serves lookups |

## Composite indexes and the leftmost-prefix rule

A composite index sorts by the first column, then by the second within equal firsts, and so on, exactly like a phone book sorted by (last name, first name).

```sql
CREATE INDEX orders_cust_status_date ON orders (customer_id, status, placed_at);
```

| Query | Uses the index? |
|-------|-----------------|
| `WHERE customer_id = 7` | Yes (prefix) |
| `WHERE customer_id = 7 AND status = 'paid'` | Yes |
| `WHERE customer_id = 7 AND status = 'paid' AND placed_at > '2026-01-01'` | Yes, all three columns |
| `WHERE customer_id = 7 AND placed_at > '2026-01-01'` | Partially: seeks on `customer_id`, filters `placed_at` (some engines can skip-scan) |
| `WHERE status = 'paid'` | Generally no: not a prefix (Postgres can scan the whole index, MySQL 8 and Oracle can skip-scan in limited cases) |
| `WHERE customer_id = 7 ORDER BY status, placed_at` | Yes: ordering is satisfied by the index, no sort step |

### Choosing column order

A practical rule, sometimes called **ESR** (Equality, Sort, Range):

1. Columns compared with **equality** first.
2. Then the column(s) used for **sorting**.
3. Then the **range** column last (everything after a range column cannot be used for seeking).

Also consider **selectivity** (how many distinct values) as a tiebreaker, but never let it override the prefix rule; a highly selective column that queries do not filter on alone is not a good leading column. One composite index `(a, b)` makes a separate index on `a` redundant, so drop it.

```mermaid
flowchart LR
    Q["WHERE customer_id=7<br/>AND status='paid'<br/>ORDER BY placed_at DESC<br/>LIMIT 20"] --> I["Index (customer_id, status, placed_at)"]
    I --> S1["Seek to (7,'paid',max)"]
    S1 --> S2["Walk leaf chain backwards<br/>read 20 entries, stop"]
    S2 --> R[20 rows, no sort, no scan]
```
*Figure: equality columns narrow to one contiguous slice of the index, already sorted by the third column, so `ORDER BY ... LIMIT` stops after 20 entries.*

## Covering indexes and index-only scans

If the index contains every column the query reads, the engine need not visit the table at all.

```sql
-- Query: total per customer for recent orders
SELECT customer_id, total_cents FROM orders WHERE customer_id = 7 AND placed_at > now() - interval '30 days';

-- Postgres 11+: INCLUDE adds payload columns that are stored but not part of the sort key
CREATE INDEX orders_cust_date_cover ON orders (customer_id, placed_at) INCLUDE (total_cents);
```

- In **Postgres**, index-only scans also depend on the **visibility map**: pages must be marked all-visible (by `VACUUM`), otherwise the engine still checks the heap. `EXPLAIN` shows `Heap Fetches: N`.
- In **InnoDB**, a secondary index implicitly covers the primary key columns.
- Wider covering indexes cost more storage and write overhead. Cover your top few hot queries, not everything.

## Reading a query plan

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, total_cents FROM orders WHERE customer_id = 7 AND status = 'paid' ORDER BY placed_at DESC LIMIT 20;
```

Typical shapes in Postgres:

- `Seq Scan` reads the whole table. Fine for small tables or when most rows match; bad for a selective filter on a big table.
- `Index Scan` descends the index and fetches heap rows.
- `Index Only Scan` answers from the index.
- `Bitmap Index Scan` + `Bitmap Heap Scan` combines several index conditions, fetching heap pages in physical order.
- Compare **estimated rows** with **actual rows**. A large gap means stale statistics (`ANALYZE`) or correlated columns the planner misjudges.
- The planner **chooses a Seq Scan on purpose** when a query returns a large fraction of the table (random index lookups would cost more than one sequential read), when the table is tiny, or when statistics suggest low selectivity.

```js
// Quick Node.js helper to see plans in development.
async function explain(pool, sql, params = []) {
  const { rows } = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`, params);
  console.log(rows.map(r => r['QUERY PLAN']).join('\n'));
}
await explain(pool, 'SELECT * FROM orders WHERE customer_id = $1', [7]);
```

## When an index will not be used ("non-sargable")

- **Function on the column:** `WHERE date(placed_at) = '2026-03-01'`, `WHERE lower(email) = ...`. Fix: range predicate (`placed_at >= ... AND placed_at < ...`) or an expression index.
- **Leading wildcard:** `LIKE '%smith'`. Use `pg_trgm` GIN, full-text search, or a reversed-column index.
- **Implicit type cast:** comparing a `varchar` column to a number, or mismatched collations, can defeat the index.
- **Low selectivity:** an index on a boolean or a `status` with 3 values rarely helps unless the **value you query is rare** (use a partial index: `WHERE status = 'pending'`).
- **`OR` across different columns** may force bitmap combination or a scan; sometimes `UNION` of two indexed queries is better.
- **Wrong column order** in a composite index (see leftmost prefix).
- **`OFFSET` pagination:** `OFFSET 100000` still walks 100,000 index entries. Use keyset pagination: `WHERE (placed_at, id) < ($1, $2) ORDER BY placed_at DESC, id DESC LIMIT 20` ([Pagination](/chapters/pagination)).
- **Stale statistics**, or an ORM generating a query different from what you tested.

## The cost side: write amplification

Every `INSERT` updates every index; every `UPDATE` of an indexed column updates that index (Postgres may also create new index entries for any update that cannot be a **HOT** update). Indexes also use memory (buffer cache) and disk, and slow `VACUUM`. A table with 12 indexes writes 13 structures per insert.

Practical hygiene:

- Create indexes for **specific, measured queries**. Drop **unused** ones (`pg_stat_user_indexes.idx_scan = 0` over a long window) and **duplicates/prefixes**.
- Add indexes on **foreign keys** that are joined or cascade-deleted.
- Build online: `CREATE INDEX CONCURRENTLY` in Postgres (no long write lock, can fail and leave an invalid index to drop), `ALGORITHM=INPLACE` / `pt-online-schema-change` or `gh-ost` in MySQL. See [Database Migrations](/chapters/database-migrations).
- On bulk loads, create indexes **after** loading.

## Real-world examples

- **Slow list page fixed by one composite index.** An admin screen filtered `orders` by `tenant_id` and `status`, sorted by `created_at`. It used an index on `tenant_id` only, then sorted 400k rows in memory. Adding `(tenant_id, status, created_at DESC)` turned a 2 s query into 3 ms because the index returned rows already sorted and `LIMIT 50` stopped early.
- **Partial index for a work queue.** A `jobs` table with 50 million finished rows and a few thousand `pending` ones: `CREATE INDEX jobs_pending ON jobs (run_at) WHERE status = 'pending'` stays tiny and fast while a full index would be huge.
- **GitHub, Shopify and Percona writeups** repeatedly show that the biggest wins in database performance are missing or wrong indexes and N+1 queries (see [N+1 Query Problem](/chapters/n-plus-one-query-problem)), before any sharding.
- **Time-series tables with BRIN.** An append-only `events` table of billions of rows indexed on `created_at` with BRIN uses a few MB instead of tens of GB for a B-tree, with a modest scan penalty.
- **MySQL InnoDB UUID primary keys.** Teams switching from random UUIDv4 to ordered keys (UUIDv7, ULID, auto-increment) often see lower write latency and smaller indexes because inserts append instead of splitting random pages.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| More indexes | Faster varied reads | Slower writes, more disk and RAM, vacuum/maintenance |
| Composite instead of several single-column | One index serves many queries, avoids merging | Must match the leftmost prefix; less flexible |
| Covering index | No table access, lowest latency | Larger index, more write work, needs `VACUUM` in Postgres |
| Partial index | Small, fast for hot subset | Query must include the predicate; not reusable elsewhere |
| Unique index | Enforces integrity under concurrency | Write-time check; can contend |
| Hash vs B-tree | Hash O(1) equality | No ranges or ordering |

## Common pitfalls

- **Indexing every column "just in case".** Slows writes and bloats memory, and most go unused.
- **Wrong column order** in composites, or a leading column that queries never filter on.
- **Wrapping the indexed column in a function** or mismatched types.
- **Low-cardinality single-column indexes** (gender, boolean) that the planner ignores.
- **Forgetting that an index on `(a)` is redundant** once `(a, b)` exists.
- **Trusting `EXPLAIN` without `ANALYZE`**, or testing on a tiny dev dataset where a seq scan is rightly chosen.
- **Non-concurrent index builds** on a busy table that block writes.
- **Ignoring write-heavy tables.** Adding indexes to an ingestion table that does 50k inserts a second.
- **`SELECT *`** prevents covering index use and drags unneeded columns.
- **`OFFSET` pagination** on large tables.

## Interview questions

### Q: How does a B-tree index work and why is it used?

It is a balanced tree of fixed-size pages with high fan-out. Internal pages hold separator keys that route the search; leaf pages hold sorted keys with row pointers and are linked for range scans. Lookups touch O(log n) pages, typically 3 to 4 for large tables, with the top levels cached. Because the data is sorted, one structure serves equality, range, prefix and `ORDER BY`.

### Q: What is the leftmost-prefix rule for composite indexes?

An index on `(a, b, c)` is sorted by `a`, then `b`, then `c`, so it can be used for conditions on `a`, on `a` and `b`, or on all three, but not efficiently for `b` or `c` alone. Within a query, once you hit a range condition on a column, later columns cannot be used for seeking.

### Q: How do you decide the column order for a composite index?

Equality predicates first, then the sort column(s), then the range column (ESR). Use the most common query shapes as the guide, and put the column that appears in the most queries as a prefix. Verify with `EXPLAIN` that the plan avoids a sort and reads few rows.

### Q: What is a covering index?

An index that includes all columns a query needs (in the key or via `INCLUDE`), enabling an index-only scan without table lookups. It cuts random I/O but costs space and write overhead, and in Postgres relies on a current visibility map.

### Q: You added an index and the query still does a sequential scan. Why?

Possible reasons: the predicate is non-sargable (function on the column, leading wildcard, type mismatch); the query returns a big fraction of rows so a seq scan is cheaper; the table is small; statistics are stale (`ANALYZE`); the index column order does not match; the planner estimates are off due to correlated columns; or you are testing with a different value or parameter type than production.

### Q: What is the cost of having many indexes?

Each write must update every index, which also increases WAL volume and replication traffic, lock and vacuum work, and consumes buffer cache and disk. For write-heavy tables keep only the indexes that serve measured queries, and drop unused or redundant ones.

### Q: Clustered vs non-clustered index?

A clustered index defines the physical order of the table: the rows are stored in the index leaves (InnoDB primary key, SQL Server clustered index). There is one per table. Non-clustered (secondary) indexes are separate structures that point back to the row, via the primary key in InnoDB or the heap pointer in Postgres. Clustered range scans on the key are very fast; secondary lookups need an extra hop unless covering.

### Q: Why is `OFFSET 1000000 LIMIT 20` slow, and what do you do instead?

The database must read and discard a million index entries or rows before returning 20. Use keyset (seek) pagination with a stable sort key: `WHERE (created_at, id) < (:last_created_at, :last_id) ORDER BY created_at DESC, id DESC LIMIT 20`, backed by a matching composite index.

### Q: How do you add an index to a huge production table safely?

`CREATE INDEX CONCURRENTLY` in Postgres (or an online DDL tool in MySQL), during low traffic, monitoring replication lag and disk, and checking for an `INVALID` index afterward. Create it on a replica first to test the plan if possible, and verify the planner actually uses it before removing any older index.

## Further reading

- Markus Winand, *SQL Performance Explained* and use-the-index-luke.com (the best practical resource on this topic).
- PostgreSQL documentation, "Indexes", "Using EXPLAIN" and "Index-Only Scans and Covering Indexes".
- MySQL documentation, "Optimization and Indexes" and "Clustered and Secondary Indexes".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 3 (B-trees vs LSM-trees).
- Bayer and McCreight, "Organization and Maintenance of Large Ordered Indexes" (1972), the original B-tree paper.

## Hands-on practice

Measure what an index really does: load a million rows, read the `EXPLAIN ANALYZE` of slow queries, then add a composite index and watch the plan and the timing change.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres
```

### Steps

1. Create `events(id serial primary key, user_id int, kind text, created_at timestamptz)` and fill it: `INSERT ... SELECT (random()*10000)::int, (ARRAY['a','b','c'])[1+(random()*2)::int], now() - random()*interval '90 days' FROM generate_series(1,1000000);` then `ANALYZE events;`.
2. Run `EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM events WHERE user_id = 42 AND kind = 'a' ORDER BY created_at DESC LIMIT 10;` and note the plan and time (Seq Scan).
3. Add `CREATE INDEX ON events (user_id);` and rerun. Then try `(user_id, kind, created_at DESC)` and note the plan (no sort step).
4. Swap the column order to `(created_at, user_id, kind)` and show it no longer helps; explain the leftmost-prefix rule.
5. Make a covering index with `INCLUDE (...)` and get an `Index Only Scan` (run `VACUUM events;` first).
6. Wrap the filter in a function (`WHERE lower(kind) = 'a'`) and show the index is ignored.
7. Measure write cost: time inserting 100k rows with and without the extra indexes.

### Done when

- [ ] You have before/after timings for at least three index shapes.
- [ ] A plan shows an Index Only Scan.
- [ ] You demonstrated one query that cannot use a given index.
- [ ] You measured slower inserts with more indexes.

### Stretch

- Create a partial index (`WHERE kind = 'a'`) and compare its size via `pg_relation_size`.
