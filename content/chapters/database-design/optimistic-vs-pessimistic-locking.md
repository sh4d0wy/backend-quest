---
title: Optimistic vs Pessimistic Locking
slug: optimistic-vs-pessimistic-locking
category: database-design
order: 9
must: true
xp: 20
summary: "Two ways to stop concurrent writers from clobbering each other: lock first and wait (pessimistic) or check at write time and retry (optimistic)."
readingMinutes: 20
exercises: []
---

## TL;DR

- Both strategies solve the **lost update** problem: two actors read the same row, both change it, and the later write silently erases the earlier one.
- **Pessimistic locking** assumes conflicts are likely. Take a lock when you read (`SELECT ... FOR UPDATE`), hold it until commit, make others wait. Correct by construction, but costs blocking, deadlock risk and held connections.
- **Optimistic locking** assumes conflicts are rare. Read with no lock, remember a **version** (or timestamp/ETag), and write with `WHERE id = ? AND version = ?`. If zero rows were updated, someone else got there first: reload and retry (or tell the user). No locks held while the user thinks.
- Pick by **contention and cost of retry**: low contention, long think time, or stateless HTTP (a web form) points to optimistic; high contention on hot rows or expensive work that must not be repeated points to pessimistic. Often the best answer is neither: an **atomic `UPDATE x = x + 1`**.
- The same idea scales out: HTTP `ETag` + `If-Match`, compare-and-set in DynamoDB/Redis, and distributed locks with fencing tokens.

## The problem: lost updates

```js
// Request A and request B run this at the same time for the same product.
const p = await db.query("SELECT price, stock FROM products WHERE id = $1", [id]);
const newStock = p.rows[0].stock - qty;
await db.query("UPDATE products SET stock = $1 WHERE id = $2", [newStock, id]);
```

Both read `stock = 10`. A sells 3 and writes 7. B sells 2 and writes 8. The final stock is 8 and A's sale vanished. See [isolation levels](/chapters/isolation-levels): at read committed this is allowed; at Postgres repeatable read it becomes an error; at serializable it is prevented. Locking strategies give you explicit, targeted protection without raising the level for every query.

A related human version: two admins open the same edit form, each saves, and the second silently overwrites the first admin's changes.

## Step zero: can you avoid the read-modify-write?

Before choosing a lock, ask whether the application needs to read at all.

```sql
-- Atomic: the database takes the row lock for the duration of this single statement.
UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2;
-- rowCount = 0 means "not enough stock" (or no such product).
```

This is neither optimistic nor pessimistic in the application sense; it is the simplest and fastest option, and it covers counters, balances, inventory and sequence numbers. Reach for explicit locking only when the new value depends on *logic* the database cannot express in one statement (validating business rules over several rows, calling a calculator, rendering a diff the user approved).

## Pessimistic locking

Take the lock **before** you read the data you will base a write on, hold it until the transaction ends.

```sql
BEGIN;
SELECT * FROM accounts WHERE id = 42 FOR UPDATE;   -- row locked; other writers (and other FOR UPDATE readers) wait
-- ...compute using the row...
UPDATE accounts SET balance = balance - 100 WHERE id = 42;
COMMIT;                                            -- lock released
```

Lock flavors in PostgreSQL (MySQL/InnoDB has `FOR UPDATE` and `FOR SHARE`, plus `NOWAIT` and `SKIP LOCKED` since 8.0):

| Clause | Meaning |
|--------|---------|
| `FOR UPDATE` | Exclusive row lock; blocks other `UPDATE`, `DELETE`, `FOR UPDATE`, `FOR SHARE`. Plain `SELECT`s are not blocked (MVCC). |
| `FOR NO KEY UPDATE` | Postgres: weaker; allows concurrent foreign-key inserts referencing the row. Use when you do not change key columns. |
| `FOR SHARE` | Shared lock; many holders, but blocks writers. "Make sure this row doesn't change or vanish while I use it." |
| `NOWAIT` | Fail immediately instead of waiting. |
| `SKIP LOCKED` | Skip rows locked by others. Perfect for **job queues** where workers each claim different rows. |
| Advisory locks (`pg_advisory_xact_lock(key)`) | Application-defined locks on arbitrary keys, not tied to rows. |
| Table locks (`LOCK TABLE`) | Coarse; rarely the right answer on an OLTP path. |

### Job queue with `SKIP LOCKED`

```js
// Each worker claims one pending job without waiting on other workers.
async function claimJob(pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, payload FROM jobs
       WHERE status = 'pending'
       ORDER BY created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED`
    );
    if (rows.length === 0) { await client.query("COMMIT"); return null; }
    await client.query("UPDATE jobs SET status = 'running' WHERE id = $1", [rows[0].id]);
    await client.query("COMMIT");
    return rows[0];
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
```

### Deadlocks

Pessimistic locking invites deadlocks: T1 locks row A then wants B; T2 locks B then wants A. The database detects the cycle (Postgres after `deadlock_timeout`, default 1 s; InnoDB immediately-ish) and kills one transaction with an error (Postgres `40P01`, MySQL `1213`). Prevention:

1. **Always acquire locks in a consistent order** (e.g. ascending id for a transfer between two accounts).
2. Keep transactions short; do no network I/O while holding locks.
3. Lock only what you need; set `lock_timeout` so waits are bounded.
4. **Retry** on deadlock errors.

```js
// Transfer between two accounts: lock both rows in id order to avoid deadlock.
async function transfer(client, from, to, amount) {
  const [first, second] = from < to ? [from, to] : [to, from];
  await client.query("BEGIN");
  await client.query("SELECT id FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", [first, second]);
  const r = await client.query("UPDATE accounts SET balance = balance - $2 WHERE id = $1 AND balance >= $2", [from, amount]);
  if (r.rowCount === 0) { await client.query("ROLLBACK"); throw new Error("insufficient funds"); }
  await client.query("UPDATE accounts SET balance = balance + $2 WHERE id = $1", [to, amount]);
  await client.query("COMMIT");
}
```

### What pessimistic locking costs

- **Waiting** under contention: throughput on a hot row equals one transaction at a time.
- **Held connections**: a lock lives as long as the transaction, and the transaction pins a [pooled connection](/chapters/connection-pooling). A slow downstream call inside it can exhaust the pool.
- **Poor fit for human think time**: you cannot hold a database transaction open while a user stares at a form. (Application-level "check-out" locks exist but need expiry and are really a product feature.)
- **Does not span services**: a database row lock cannot protect a workflow across several services or a distributed system.

## Optimistic locking

Do not lock. Record what version you read; at write time, **verify nothing changed** and make that check part of the write itself.

```sql
-- schema: products(id, name, price, stock, version int not null default 0)
SELECT id, price, stock, version FROM products WHERE id = 7;     -- version = 3

UPDATE products
SET price = 19.99, version = version + 1
WHERE id = 7 AND version = 3;
-- rowCount = 1: success.  rowCount = 0: someone else updated first -> conflict.
```

The check and the write are one atomic statement, so there is no gap in which a concurrent change can slip in. Alternatives to an integer `version`:

- A **timestamp** `updated_at` (risky: clock resolution, ties; prefer a counter).
- Compare **all columns you read** (`WHERE id = 7 AND price = 20 AND stock = 5`), which avoids a schema change but is verbose and misses ABA changes only if values return to what they were (usually harmless).
- Postgres' hidden `xmin` system column as a version, or SQL Server's `rowversion`.
- ORMs: JPA/Hibernate `@Version`, Rails `lock_version`, Sequelize `version: true`, Prisma (manual `where: { id, version }`), TypeORM `@VersionColumn`.

```js
// Optimistic update with bounded retries.
class ConflictError extends Error {}

async function updatePrice(pool, id, mutate, maxRetries = 3) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const { rows } = await pool.query("SELECT id, price, version FROM products WHERE id = $1", [id]);
    if (rows.length === 0) throw new Error("not found");
    const next = mutate(rows[0]); // pure function: returns the new price
    const r = await pool.query(
      "UPDATE products SET price = $1, version = version + 1 WHERE id = $2 AND version = $3",
      [next, id, rows[0].version]
    );
    if (r.rowCount === 1) return next;
    await new Promise((res) => setTimeout(res, 10 * 2 ** attempt * Math.random())); // jitter
  }
  throw new ConflictError("too many concurrent updates");
}
```

```mermaid
sequenceDiagram
    autonumber
    participant A as Client A
    participant B as Client B
    participant DB as Database (products row, version 3)
    A->>DB: SELECT ... (gets version 3)
    B->>DB: SELECT ... (gets version 3)
    A->>DB: UPDATE ... WHERE id = 7 AND version = 3
    DB-->>A: 1 row updated (version is now 4)
    B->>DB: UPDATE ... WHERE id = 7 AND version = 3
    DB-->>B: 0 rows updated (version is 4)
    Note over B: Conflict detected. Reload, merge or show the user an error, then retry.
```
*Figure: optimistic locking. Both read version 3; only the first write matches, the second affects zero rows and must retry.*

### Optimistic locking over HTTP

The web is the natural home of optimistic concurrency, because a request cannot hold a database lock across a round trip. Use **ETag + `If-Match`**:

```http
GET /articles/7 HTTP/1.1
-> 200 OK
-> ETag: "v3"

PUT /articles/7 HTTP/1.1
If-Match: "v3"
-> 412 Precondition Failed      (if the current ETag is no longer "v3")
-> 428 Precondition Required    (if the server insists on an If-Match header and the client sent none)
```

The server maps `If-Match` to the `version` column. The client sees `412`, refetches and lets the user resolve the conflict. See [REST best practices](/chapters/rest-api-design) for how this fits into resource design.

### Handling a conflict

When the version check fails you must decide, per use case:

- **Retry automatically** if the change is a pure function of fresh data (recompute from the latest row).
- **Merge** non-overlapping field changes (as collaborative editors do).
- **Surface it** to the user ("This record was changed by someone else").
- **Fail** with `409 Conflict`/`412` for API clients.

## Comparison

```mermaid
flowchart TD
    A["Concurrent writers on the same data"] --> B{"Can one atomic UPDATE express it?"}
    B -- "yes" --> C["Use UPDATE SET x = x + n WHERE guard"]
    B -- "no" --> D{"Conflicts frequent on hot rows?"}
    D -- "yes" --> E{"Work expensive or side-effecting?"}
    E -- "yes" --> F["Pessimistic: FOR UPDATE, short transaction, ordered locks"]
    E -- "no" --> G["Either; consider queueing writes per key"]
    D -- "no" --> H{"Lock must span user think time or HTTP calls?"}
    H -- "yes" --> I["Optimistic: version column or ETag with If-Match"]
    H -- "no" --> J["Optimistic is the cheaper default"]
```
*Figure: choosing a locking strategy, starting from whether a plain atomic update is enough.*

| | Pessimistic | Optimistic |
|---|-------------|------------|
| Assumption | Conflicts likely | Conflicts rare |
| When conflict is detected | Never happens: others wait | At write time (version mismatch) |
| Cost without conflict | Lock acquisition, held connection | One extra column and `WHERE` clause |
| Cost with conflict | Waiting, possible deadlock | Wasted work, retry |
| Throughput on hot row | Serialized, predictable | Collapses into retry storms |
| Held across user think time | No (ties up a connection) | Yes (nothing held) |
| Failure mode | Deadlocks, lock timeouts, pool exhaustion | Starvation (one writer keeps losing), user-visible conflicts |
| Needs schema change | No | Usually a `version` column |
| Works across services/HTTP | No | Yes (ETag, compare-and-set) |

## Beyond the single database

- **Compare-and-set (CAS)** is the optimistic primitive in other stores: DynamoDB conditional writes (`ConditionExpression: "version = :v"`), Redis `WATCH`/`MULTI`/`EXEC`, etcd/Consul compare-and-swap on revision, Cassandra lightweight transactions (`IF` clauses, Paxos-based, slow).
- **Distributed locks** (Redis `SET key value NX PX ttl`, Redlock, ZooKeeper, etcd leases) are the pessimistic analog across processes. They have a classic failure: a client pauses (GC, network) past its lease, another client takes the lock, then the first resumes and writes. The fix is a **fencing token**: a monotonically increasing number issued with each lock grant; the storage layer rejects writes with a token lower than the highest it has seen. That is, a distributed lock is only safe when combined with an optimistic check at the resource. Martin Kleppmann's "How to do distributed locking" explains this.
- **Idempotency** complements both: a retried write after a conflict should not double-apply. See [idempotency](/chapters/idempotency).

## Real-world examples

- **Wikipedia/MediaWiki**: edit conflicts are optimistic; save a stale revision and you get an "edit conflict" screen with a merge view.
- **Stripe-style APIs and cloud APIs** (AWS S3, Kubernetes): Kubernetes' `resourceVersion` is an optimistic concurrency token; a `PUT` with a stale version fails with `409 Conflict` and controllers re-read and retry.
- **Hibernate/JPA** `@Version` throws `OptimisticLockException` on a stale write; the standard approach for web apps over relational data.
- **Job queues on Postgres** (Que, GoodJob, Solid Queue, graphile-worker) rely on `FOR UPDATE SKIP LOCKED`, pessimistic locking in its best-behaved form.
- **Ticketing and inventory**: flash-sale hot rows use an atomic decrement with a guard or a queue in front, because both naive strategies collapse under contention.

## Trade-offs

- Optimistic scales with reads and spread-out writes, but wasted work grows with contention; add **bounded retries with jittered backoff**, and fail visibly after the bound.
- Pessimistic is predictable but ties up connections and complicates deadlock handling. Keep the locked section tiny.
- Version columns add one more field to every update path; **every writer must bump it**, including admin scripts and ORMs bypassed by raw SQL, or the protection is silently void.
- Neither protects invariants spanning rows that are not locked or versioned (write skew); see [isolation levels](/chapters/isolation-levels).
- Locking is not a substitute for **constraints**: unique and check constraints are enforced by the database regardless of any strategy.

## Common pitfalls

- **Forgetting the version check in the `WHERE` clause**: `UPDATE ... WHERE id = ?` after a version read is just a lost update with extra steps.
- **Not checking the affected row count.** Many drivers do not throw on 0 rows.
- **Forgetting to bump the version** in some code paths (bulk updates, triggers, raw SQL).
- **`SELECT ... FOR UPDATE` outside a transaction** (in autocommit mode the lock is released immediately).
- **Locking in inconsistent order** and creating deadlocks.
- **Holding a transaction open across an HTTP call or user interaction.**
- **Unbounded optimistic retry loops** under hot-row contention (retry storms amplify load).
- **Trusting a distributed lock with a TTL** to give mutual exclusion without fencing.
- **Locking reads that use a non-indexed predicate**: the database may lock far more rows than intended (InnoDB locks every row it scans), causing surprising contention. Ensure the `WHERE` is [indexed](/chapters/indexing).

## Interview questions

### Q: What is the difference between optimistic and pessimistic locking, and how do you choose?

Pessimistic locking takes a lock when reading and blocks competing writers until commit; optimistic locking takes no lock, remembers a version, and makes the write conditional on the version still being the same, retrying on failure. Choose pessimistic when contention is high or retries are expensive or side-effecting; optimistic when conflicts are rare, transactions would span user think time or network calls, or you work over stateless HTTP. And first check whether an atomic `UPDATE` makes the question moot.

### Q: Implement optimistic locking in SQL.

Add a `version` integer column. Read the row with its version. Write with `UPDATE t SET ..., version = version + 1 WHERE id = ? AND version = ?`. If the affected row count is 0, a conflict occurred: reload and retry or return an error. The check and write must be the same statement for atomicity.

### Q: How would you prevent two admins from overwriting each other's edits in a web app?

Optimistic concurrency with a version: include the version (or an ETag) in the form or GET response; on save send it back (`If-Match` header or hidden field); the server updates with `WHERE version = ?`; on mismatch return `412`/`409` and show the user a conflict screen or merge UI. No database lock is held while the admin edits.

### Q: What is a deadlock and how do you avoid it?

Two transactions each hold a lock the other needs, so neither can progress; the database detects the cycle and aborts one. Avoid by locking resources in a consistent global order, keeping transactions short, locking the fewest rows, using `NOWAIT`/lock timeouts, and retrying on the deadlock error code. Also look for missing indexes that cause wide lock scans.

### Q: What does `SELECT ... FOR UPDATE SKIP LOCKED` do and when is it useful?

It locks the selected rows for update but silently skips rows that are already locked by other transactions instead of waiting. It lets many workers pull distinct jobs from a table concurrently without blocking each other, making a Postgres or MySQL table work as a work queue. The trade-off is that it gives up strict ordering and is an inconsistent view by design.

### Q: Why is a Redis lock with a TTL not enough to guarantee mutual exclusion?

If the holder pauses (GC, network partition, slow I/O) longer than the TTL, the lock expires, another client acquires it, and then the first client resumes believing it still holds the lock; both write. Use fencing tokens checked by the resource, or an optimistic CAS at the storage layer, so stale holders are rejected.

### Q: Optimistic locking under heavy contention keeps failing. What now?

Retries are amplifying load. Options: switch to an atomic update (`stock = stock - 1`), take a pessimistic lock for that hot path, partition the hot counter into several rows and sum them, funnel writes for that key through a queue or single-writer actor, or batch updates. Also add jittered exponential backoff and a retry cap.

### Q: Does optimistic locking work with read replicas?

Read the version from the primary (or accept staleness): reading a stale version from a replica just means the write will conflict and you retry, which is safe but wasteful. The conditional write itself must go to the primary. See [replication](/chapters/replication).

## Further reading

- PostgreSQL documentation, "Explicit Locking" (row-level locks, `SKIP LOCKED`, `NOWAIT`, advisory locks).
- MySQL Reference Manual, "Locking Reads" and "InnoDB Deadlocks".
- RFC 9110 section 13 (`If-Match`, `ETag`, `412 Precondition Failed`) and RFC 6585 (`428 Precondition Required`).
- Martin Fowler, *Patterns of Enterprise Application Architecture*: Optimistic Offline Lock and Pessimistic Offline Lock.
- Martin Kleppmann, "How to do distributed locking" (fencing tokens), and *Designing Data-Intensive Applications*, chapter 7.

## Hands-on practice

Solve the lost update problem two ways on the same table, a version column (optimistic) and `SELECT ... FOR UPDATE` (pessimistic), and see how each behaves under concurrent writers.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
mkdir lock && cd lock && npm init -y && npm i pg
```

### Steps

1. Create `items(id int primary key, stock int, version int default 0)` with one row of stock 100.
2. Write `naive.mjs`: 50 concurrent workers each read stock then write `stock - 1`. Observe the final stock is far above 50 (lost updates).
3. Optimistic: `UPDATE items SET stock = $1, version = version + 1 WHERE id = 1 AND version = $2`; if `rowCount === 0`, re-read and retry with a small jittered delay. Final stock must be exactly 50.
4. Pessimistic: in a transaction use `SELECT ... FOR UPDATE`, compute, update, commit. Final stock must be exactly 50.
5. Count retries (optimistic) and total time for each strategy with 50 and with 500 workers.
6. Make a deadlock: two transactions lock rows 1 and 2 in opposite order, observe `deadlock detected`, then fix by always locking in id order.

### Done when

- [ ] The naive version loses updates, both fixed versions finish at the exact expected stock.
- [ ] You have retry counts and timings for both strategies.
- [ ] You reproduced and fixed a deadlock through consistent lock ordering.
- [ ] You can say when you would choose each approach.

### Stretch

- Expose the version via an `ETag` header and return `412` on `If-Match` mismatch from a `node:http` endpoint.
