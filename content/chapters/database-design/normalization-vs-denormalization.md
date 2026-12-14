---
title: Normalization vs Denormalization
slug: normalization-vs-denormalization
category: database-design
order: 3
must: true
xp: 20
summary: Normalize to keep data correct and compact, denormalize on purpose to make hot reads cheap, and know exactly which anomalies and costs you are trading.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Normalization** organizes tables so each fact is stored **once**, in one place. It removes redundancy and prevents **update, insert and delete anomalies**. The usual target is **third normal form (3NF)** or Boyce-Codd normal form (BCNF).
- **Denormalization** deliberately reintroduces redundancy (copied columns, precomputed aggregates, pre-joined tables) to make reads **cheaper**: fewer joins, fewer queries, less latency.
- Normalize first, denormalize later, **with measurements**. Start at 3NF; when a specific query is too slow after indexing and query tuning, add redundancy for that path only.
- Denormalization moves a cost from read time to **write time and correctness**: you now have to keep copies in sync (triggers, application code, async jobs, materialized views) and accept some staleness.
- Document stores, wide-column stores and analytics warehouses are denormalized by design; OLTP systems of record usually stay mostly normalized.

## The problem normalization solves

Consider a single wide table that mixes several facts:

| order_id | customer_id | customer_name | customer_email | product_id | product_name | qty |
|---------:|------------:|---------------|----------------|-----------:|--------------|----:|
| 1 | 7 | Ada | ada@x.io | 11 | Keyboard | 1 |
| 1 | 7 | Ada | ada@x.io | 12 | Mouse | 2 |
| 2 | 7 | Ada | ada@x.io | 11 | Keyboard | 1 |

Three kinds of **anomaly** show up:

- **Update anomaly:** Ada changes her email. You must update every row; miss one and the data contradicts itself.
- **Insert anomaly:** You cannot record a new product until someone orders it, or a customer until they place an order, because the row is keyed by the order line.
- **Delete anomaly:** Delete the only order for product 12 and you also lose the fact that the product exists and what it is called.

All three come from the same cause: one table stores facts about several different things, so facts are repeated and entangled.

## The normal forms

Normal forms are cumulative. Each rests on the idea of a **functional dependency**: `A -> B` means that knowing A determines B (`customer_id -> customer_email`).

| Form | Rule | Violation example | Fix |
|------|------|-------------------|-----|
| **1NF** | Every column holds a single atomic value; no repeating groups or arrays-as-lists; each row identifiable by a key | `phones = '555-1, 555-2'` | Move to a child table `(user_id, phone)` |
| **2NF** | 1NF and no **partial dependency**: every non-key column depends on the **whole** composite key | In `order_items(order_id, product_id, product_name, qty)` the `product_name` depends only on `product_id` | Move `product_name` to `products` |
| **3NF** | 2NF and no **transitive dependency**: non-key columns depend on the key, **not on other non-key columns** | `orders(id, customer_id, customer_email)`: `email` depends on `customer_id`, not on `id` | Move `customer_email` to `customers` |
| **BCNF** | Every determinant is a candidate key (a slightly stricter 3NF) | `(student, course, teacher)` where `teacher -> course` | Split into `(teacher, course)` and `(student, teacher)` |

A one-line mnemonic for 3NF: *every non-key attribute must provide a fact about the key, the whole key, and nothing but the key.*

4NF and 5NF handle multi-valued and join dependencies; you rarely need to name them in practice beyond knowing they exist.

```mermaid
flowchart LR
    subgraph Before["One wide table"]
        W["orders_flat<br/>order_id, customer_name, customer_email,<br/>product_name, qty"]
    end
    subgraph After["Normalized to 3NF"]
        C[customers<br/>id, name, email]
        O[orders<br/>id, customer_id, placed_at]
        I[order_items<br/>order_id, product_id, qty]
        P[products<br/>id, name, price]
        C --> O --> I --> P
    end
    W -->|"split by functional dependency"| After
```
*Figure: normalization splits facts about different things into their own tables, linked by keys.*

### The normalized result

```sql
CREATE TABLE customers (id bigint PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE);
CREATE TABLE products  (id bigint PRIMARY KEY, name text NOT NULL, price_cents int NOT NULL);
CREATE TABLE orders    (id bigint PRIMARY KEY, customer_id bigint NOT NULL REFERENCES customers, placed_at timestamptz NOT NULL);
CREATE TABLE order_items (
  order_id bigint REFERENCES orders, product_id bigint REFERENCES products,
  qty int NOT NULL, unit_price_cents int NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
```

Changing Ada's email is now one-row `UPDATE customers`. Each fact lives in one place and constraints can protect it.

## Why you may denormalize

Normalization pays at **read time**: to render an order page you join four tables. At scale or for a very hot path that may be the bottleneck:

- joins on large tables are CPU and I/O heavy and hard to **shard** (rows that join may live on different nodes);
- a feed or leaderboard needs an **aggregate** (count, sum) that is expensive to recompute per request;
- **document and key-value stores** have no joins, so related data must be embedded;
- **analytics** queries scan huge tables and favor wide, flat fact tables.

### Common denormalization techniques

| Technique | Example | Keeping it correct |
|-----------|---------|--------------------|
| **Copied column** | `orders.customer_name` copied from customers for list screens | Update on change (app/trigger/async), or accept it as a **snapshot** (see below) |
| **Precomputed aggregate / counter** | `posts.comment_count`, `accounts.balance` from the ledger | Increment in the same transaction; periodic reconciliation job |
| **Summary / rollup table** | `daily_sales(day, category, revenue)` | Incremental batch or stream job |
| **Materialized view** | Pre-joined report, `REFRESH MATERIALIZED VIEW` | Scheduled or triggered refresh; staleness is explicit |
| **Embedded documents** | Order with line items in one JSON doc | Writers update the aggregate atomically; copies elsewhere updated asynchronously |
| **Search / cache copy** | Elasticsearch index, Redis cache of a joined view | Fed by [CDC](/chapters/change-data-capture) or events; eventually consistent |
| **Star schema** | Fact table + dimension tables for BI | ETL/ELT |

```mermaid
sequenceDiagram
    participant App
    participant DB as Primary DB (normalized)
    participant Q as Event stream / CDC
    participant V as Read model (denormalized)
    App->>DB: UPDATE customers SET name='Ada L.'
    DB-->>App: commit
    DB->>Q: change event (customer 7 renamed)
    Q->>V: update customer_name in all of customer 7's order summaries
    Note over V: Reads are fast and join-free,<br/>but stale for a short time
```
*Figure: a common production shape: normalized system of record, denormalized read models updated asynchronously. This is the idea behind [CQRS](/chapters/cqrs).*

### Snapshots are not denormalization

Copying `unit_price_cents` into `order_items` looks like redundancy but is a **historical fact**: the price at the time of purchase. It should *not* follow later changes in `products`. Likewise a shipping address on an order. Ask: "if the source changes, should this copy change?" If no, it is a snapshot and belongs in a normalized design. If yes, it is a denormalized copy and you must keep it in sync.

## Keeping redundant data consistent

```js
// Counter kept in the same transaction as the event it summarizes.
async function addComment(pool, postId, userId, body) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO comments (post_id, user_id, body) VALUES ($1,$2,$3)', [postId, userId, body]);
    await client.query('UPDATE posts SET comment_count = comment_count + 1 WHERE id = $1', [postId]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
```

Options in decreasing order of strictness:

1. **Same transaction** (as above): always consistent, but the counter row becomes a **write hotspot** under heavy load (every comment locks the post row). Mitigate with sharded counters or async aggregation.
2. **Database trigger or generated column:** consistent and centralized, but logic hides in the database and can slow writes.
3. **Asynchronous update** via outbox/CDC/queue ([Transactional Outbox](/chapters/transactional-outbox)): scalable, eventually consistent; consumers must be idempotent.
4. **Periodic rebuild:** simple, always fixes drift, but stale between runs. Run it anyway as a **reconciliation** safety net.

## A decision procedure

1. Model to 3NF. Add constraints and indexes ([Indexing](/chapters/indexing)).
2. Measure the slow query with `EXPLAIN ANALYZE`. Try an index, a rewrite, caching, a covering index, a read replica ([Query Optimization](/chapters/query-optimization)).
3. Only if still too slow, pick the **narrowest** denormalization that fixes it (one column, one counter, one summary table).
4. Write down **how the copy is kept in sync** and **how much staleness is acceptable**. If you cannot answer, do not denormalize.
5. Add a reconciliation job and a metric for drift.

## Real-world examples

- **Twitter/X timelines** historically used **fan-out on write**: when you tweet, the tweet id is pushed into each follower's precomputed timeline (a denormalized, per-reader copy). Reads become one key lookup. The cost is write amplification for celebrities, which is why hybrid approaches exist ([Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull)).
- **Reddit/Hacker News** style `comment_count` and `score` columns on posts avoid `COUNT(*)` on every listing; ranks are recomputed periodically.
- **Data warehouses** (BigQuery, Snowflake) favor wide denormalized tables or star schemas because storage is cheap, columnar scans are fast, and joins at petabyte scale are expensive.
- **DynamoDB single-table design** puts several entity types in one table with overloaded keys so one query returns a customer and their orders. It is denormalization pushed to the limit, chosen for predictable single-digit-ms reads.
- **MongoDB order documents** embed line items and address, while products are referenced. Embedding what is read together and referencing what is shared is the standard rule.

## Trade-offs

| | Normalized | Denormalized |
|---|-----------|--------------|
| Write cost | Low: update one place | Higher: update several copies |
| Read cost | Higher: joins | Lower: one table/document |
| Storage | Compact | Larger |
| Consistency | One source of truth, constraints work | Copies can drift or lag |
| Schema change | Local | May touch many copies |
| Ad-hoc querying | Flexible | Tied to the shape you chose |
| Sharding | Joins cross shards (hard) | Self-contained rows shard well |
| Best for | OLTP system of record | Read-heavy paths, caches, analytics, NoSQL |

## Common pitfalls

- **Premature denormalization.** Copying columns "for speed" before measuring. You get all the consistency risk and maybe no speedup because a missing index was the real problem.
- **Over-normalization.** Splitting every attribute into its own table (and eleven joins for a profile page), or "lookup tables" for values that never change independently.
- **No sync mechanism.** A denormalized column nobody updates quietly goes stale; the bug appears months later as "wrong totals".
- **Counter hotspots.** `UPDATE posts SET likes = likes + 1` for a viral post serializes writers. Use batching, sharded counters, or Redis plus periodic flush.
- **`COUNT(*)` everywhere.** Conversely, adding counters when `COUNT(*)` over an indexed column was fast enough.
- **Confusing snapshots with denormalization**, then overwriting historical prices when the catalog changes.
- **Denormalizing across service boundaries** without an ownership model: two services each "own" the customer name and disagree.
- **Treating normal forms as dogma.** The goal is to avoid harmful anomalies, not to reach a number.

## Interview questions

### Q: What are the normal forms 1NF, 2NF and 3NF?

1NF: atomic values, no repeating groups, a key per row. 2NF: no partial dependency; every non-key attribute depends on the entire composite key. 3NF: no transitive dependency; non-key attributes depend only on the key, not on other non-key attributes. Informally: facts about the key, the whole key, and nothing but the key. BCNF tightens 3NF so that every determinant is a candidate key.

### Q: What anomalies does normalization prevent?

Update anomalies (a repeated fact changed in some places and not others), insert anomalies (cannot record one fact without another) and delete anomalies (deleting one fact loses an unrelated one). All stem from storing several facts in the same row.

### Q: When would you denormalize, and how do you keep the data consistent?

When a measured read path is too slow after indexing and tuning, or when the engine has no joins or cannot join across shards. Use the narrowest copy that solves it. For consistency: update in the same transaction for strict needs, use triggers for simple cases, or propagate asynchronously via an outbox/CDC with idempotent consumers when eventual consistency is acceptable, and run a reconciliation job to repair drift.

### Q: Is storing the unit price in an order line a normalization violation?

No. It is a historical snapshot, not a redundant copy of a changing value. The product's price is a current reference; the order line preserves what was actually charged. A denormalized copy is one that is *supposed* to track its source.

### Q: How would you implement a "like count" on posts at scale?

Naively increment a counter column in the same transaction as inserting the like (uniqueness enforced by `(post_id, user_id)` primary key on the likes table). That is consistent but hot rows serialize writers. At higher scale, accumulate increments in Redis or a stream and flush in batches, or shard the counter across N rows and sum on read. Accept slight staleness, and reconcile by periodically recounting from the likes table.

### Q: Why are analytics warehouses denormalized when OLTP databases are normalized?

OLTP does many small reads and writes that must stay correct, so single-source-of-truth and cheap updates matter. Analytics performs large scans and aggregations with rare writes (batch loads); wide flat or star-schema tables with columnar storage avoid expensive joins, and staleness between loads is acceptable.

### Q: What is a materialized view, and how does it relate to denormalization?

A materialized view stores the result of a query physically. It is a managed denormalization: reads are fast, but data is stale until refreshed. Postgres offers `REFRESH MATERIALIZED VIEW [CONCURRENTLY]`, which recomputes the whole result; incremental maintenance needs extensions or a streaming system.

## Further reading

- C. J. Date, *An Introduction to Database Systems* (functional dependencies and normal forms).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 2 (relational vs document, joins) and chapter 11 (derived data).
- Bill Kent, "A Simple Guide to Five Normal Forms in Relational Database Theory" (1983).
- Alex DeBrie, "The What, Why, and When of Single-Table Design with DynamoDB".
- PostgreSQL docs, "Materialized Views".

## Hands-on practice

Take a deliberately messy flat table, normalize it to 3NF, then selectively denormalize one hot read path and measure both the speedup and the consistency risk it introduces.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres
```

### Steps

1. Create `orders_flat(order_id, customer_name, customer_email, customer_city, product_name, product_price, qty)` and load 200k generated rows with repeated customers and products.
2. Demonstrate the three anomalies: update a customer's city on one row only (update anomaly), delete the only order of a product (delete anomaly), insert a customer with no order (insert anomaly).
3. List the functional dependencies you found in `normalize.md`, then split into `customers`, `products`, `orders`, `order_items` with keys.
4. Write the join query for an order summary and time it with `EXPLAIN ANALYZE`.
5. Denormalize: copy `customer_name` into `orders` (or build a materialized view) and time the same query.
6. Update a customer's name in the normalized table and show the stale copy; then fix with a trigger or `REFRESH MATERIALIZED VIEW`.

### Done when

- [ ] Each of the three anomalies is reproduced on the flat table.
- [ ] The normalized schema fixes them with FKs.
- [ ] You have a timing comparison for normalized versus denormalized reads.
- [ ] You demonstrated stale denormalized data and a mechanism that repairs it.

### Stretch

- Decide which of your columns should never be copied (price at purchase excepted) and write down why.
