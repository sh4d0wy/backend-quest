---
title: ACID & Transactions
slug: acid-transactions
category: database-design
order: 7
must: true
xp: 20
summary: What atomicity, consistency, isolation and durability actually guarantee, how databases implement them (WAL, locks, MVCC), and how to use transactions correctly from Node.js.
readingMinutes: 23
exercises: []
---

## TL;DR

- A **transaction** groups several operations into one logical unit of work. **ACID** names the guarantees: **Atomicity** (all or nothing), **Consistency** (the database moves from one valid state to another, honoring declared constraints), **Isolation** (concurrent transactions do not see each other's partial work, to a configurable degree) and **Durability** (once committed, it survives crashes).
- **Atomicity and durability** come mostly from the **write-ahead log (WAL)**: changes are logged and flushed before the commit is acknowledged, so after a crash the database **redoes** committed work and **undoes** uncommitted work.
- **Isolation** comes from **locking** and/or **MVCC** (multi-version concurrency control). Perfect isolation (serializable) is expensive, so databases default to weaker **[isolation levels](/chapters/isolation-levels)** that permit specific anomalies.
- The "C" is the odd one out: consistency in ACID is mostly **your application's invariants plus constraints**, which the database helps enforce. It is not the same word as "consistency" in the CAP theorem.
- Transactions are local to a database. Across services you cannot rely on ACID; use [sagas](/chapters/saga-pattern), the [outbox](/chapters/transactional-outbox) or [two-phase commit](/chapters/two-phase-commit).

## Why transactions exist

Moving money is the textbook case:

```sql
UPDATE accounts SET balance = balance - 100 WHERE id = 'A';
-- crash here: 100 has vanished
UPDATE accounts SET balance = balance + 100 WHERE id = 'B';
```

Without a transaction, a crash between the statements loses money, and a concurrent reader could see the total drop. A transaction makes both statements one unit.

```sql
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 'A' AND balance >= 100;
-- check rows affected = 1, otherwise ROLLBACK
UPDATE accounts SET balance = balance + 100 WHERE id = 'B';
COMMIT;
```

```mermaid
stateDiagram-v2
    [*] --> Active: BEGIN
    Active --> Active: read / write
    Active --> Committed: COMMIT (WAL flushed)
    Active --> Aborted: ROLLBACK or error or crash
    Committed --> [*]
    Aborted --> [*]
```
*Figure: the life of a transaction. Commit is a single atomic point after which the work is durable; any failure before it is rolled back.*

## The four properties

### Atomicity: all or nothing

If any step fails (constraint violation, deadlock, crash, `ROLLBACK`), the effects of all earlier steps are undone. There is no half-applied transaction. Implemented with an **undo** mechanism (undo log in InnoDB, old row versions in Postgres) plus the commit record in the WAL.

Note the difference from **isolation**: atomicity is about failure, isolation is about concurrency.

### Consistency: valid state to valid state

The database enforces what you **declared**: primary keys, `UNIQUE`, `NOT NULL`, `CHECK`, foreign keys, triggers. Your application defines the **invariants** (total debits equal total credits). Atomicity, isolation and durability are *tools* the database provides; consistency is a property the application and schema must preserve with those tools. Kleppmann's line: "C was added to make the acronym work."

Do not confuse with CAP "consistency" (linearizability across replicas, see [CAP Theorem](/chapters/cap-theorem)) or with "eventual consistency" ([Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency)).

### Isolation: concurrent transactions do not interfere

Ideal isolation is **serializability**: the outcome equals some serial order of the transactions. Because it is costly, SQL defines weaker levels (Read Committed, Repeatable Read, Serializable) that allow anomalies such as dirty reads, non-repeatable reads, phantoms, lost updates and write skew. This is deep enough to have its own chapter: [Isolation Levels](/chapters/isolation-levels). Locking strategies at the application level are in [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking).

### Durability: committed means it stays

After `COMMIT` returns, the data survives a process crash or power loss. The mechanism is to flush the **WAL** to stable storage (`fsync`) before acknowledging. Data pages in memory may be written later.

Caveats: durability is only as strong as the disk and settings. `synchronous_commit = off` in Postgres or `innodb_flush_log_at_trx_commit = 2` in MySQL trade a small window of lost transactions for speed. Disk write caches that lie about `fsync` break it. Single-node durability does not protect against losing the machine; for that you need [replication](/chapters/replication) (synchronous or quorum) and backups.

## How databases implement it

### Write-ahead logging

```mermaid
sequenceDiagram
    participant C as Client
    participant B as Buffer pool (RAM)
    participant W as WAL (disk, sequential)
    participant D as Data files (disk)
    C->>B: UPDATE row (modify page in memory)
    B->>W: append log record (old and new values)
    C->>W: COMMIT -> append commit record and fsync
    W-->>C: commit acknowledged (durable)
    Note over B,D: Dirty pages are flushed to data files later (checkpoint)
    Note over W,D: Crash recovery replays the WAL: redo committed work, undo uncommitted
```
*Figure: write-ahead logging. The rule is that the log record reaches disk before the changed page does, and before commit is acknowledged.*

Why it works: appending to a log is a **sequential** write, far cheaper than randomly writing many data pages, so the database makes commits durable cheaply and defers page writes (and batches them at **checkpoints**). On restart, **ARIES-style recovery** does an analysis pass, **redoes** all logged changes since the last checkpoint, and **undoes** transactions that never committed. The same log is what feeds [replication](/chapters/replication) and [CDC](/chapters/change-data-capture). Group commit lets many concurrent transactions share one `fsync`.

### Concurrency control: locking vs MVCC

- **Two-phase locking (2PL):** a transaction acquires shared (read) and exclusive (write) locks and holds them until commit/abort. Readers block writers and vice versa. Strict 2PL gives serializability; deadlocks must be detected.
- **MVCC (multi-version concurrency control):** the database keeps **multiple versions** of each row, and each transaction reads from a **snapshot**. Readers never block writers and writers never block readers. Used by PostgreSQL, MySQL InnoDB, Oracle, SQL Server (snapshot mode), CockroachDB.

```mermaid
sequenceDiagram
    participant T1 as Txn 1 (snapshot at t=10)
    participant R as Row version chain
    participant T2 as Txn 2
    T1->>R: SELECT balance (sees v1 = 500)
    T2->>R: UPDATE balance = 400 (creates v2, v1 kept)
    T2->>R: COMMIT
    T1->>R: SELECT balance again
    R-->>T1: still v1 = 500 (repeatable read via snapshot)
    Note over R: Old versions are garbage collected later (Postgres VACUUM, InnoDB purge)
```
*Figure: MVCC. Each transaction sees a consistent snapshot, while writers add new row versions instead of overwriting in place.*

MVCC costs: bloat from dead versions (vacuum/purge), long transactions that hold back cleanup, and write conflicts handled by abort-and-retry (first-committer-wins) rather than blocking.

### Deadlocks

Two transactions each hold a lock the other needs. The database detects the cycle and aborts one (Postgres error `40P01`, MySQL 1213). Mitigate by acquiring locks in a **consistent order**, keeping transactions short, and **retrying** on deadlock or serialization failure (`40001`).

## Using transactions from Node.js

With `node-postgres`, a transaction must run on **one connection**. Using `pool.query` for each statement can send them to different connections, which silently gives no transaction at all.

```js
async function transfer(pool, from, to, amount) {
  const client = await pool.connect();          // one dedicated connection
  try {
    await client.query('BEGIN');
    const debit = await client.query(
      'UPDATE accounts SET balance = balance - $1 WHERE id = $2 AND balance >= $1',
      [amount, from]
    );
    if (debit.rowCount !== 1) throw new Error('INSUFFICIENT_FUNDS');
    await client.query('UPDATE accounts SET balance = balance + $1 WHERE id = $2', [amount, to]);
    await client.query('INSERT INTO transfers (from_id, to_id, amount) VALUES ($1,$2,$3)', [from, to, amount]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();                             // always return it to the pool
  }
}

// Retry wrapper for serialization failures and deadlocks.
async function withRetry(fn, attempts = 5) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      const retryable = e.code === '40001' || e.code === '40P01';
      if (!retryable || i >= attempts - 1) throw e;
      await new Promise(r => setTimeout(r, 2 ** i * 20 + Math.random() * 20));
    }
  }
}
```

Practical rules:

- Keep transactions **short**. Do no network calls (HTTP, email, payment API) inside; they hold locks and a pooled connection ([Connection Pooling](/chapters/connection-pooling)).
- Put the check **in the statement** (`WHERE balance >= $1`) rather than read-then-write, which races without stronger isolation or locking.
- Know the **default isolation level** of your database (Postgres: Read Committed, MySQL InnoDB: Repeatable Read) and raise it or use `SELECT ... FOR UPDATE` where an invariant needs it.
- Make retried work **idempotent** ([Idempotency](/chapters/idempotency)): a commit whose acknowledgement was lost may or may not have happened.
- Autocommit: outside `BEGIN`, every statement is its own transaction.
- **Savepoints** (`SAVEPOINT s1; ... ROLLBACK TO s1`) allow partial rollback inside a transaction; ORMs use them for nested "transactions".

## Transactions in NoSQL and across services

- Many NoSQL stores guarantee atomicity per single document or key and offer limited multi-item transactions (MongoDB 4.0+, DynamoDB `TransactWriteItems` with item-count limits). See [SQL vs NoSQL](/chapters/sql-vs-nosql).
- **BASE** ("basically available, soft state, eventually consistent") is the informal opposite of ACID. It is a marketing contrast more than a precise standard.
- A **distributed transaction** spans several databases. [Two-phase commit](/chapters/two-phase-commit) (prepare, then commit) gives atomicity across them but blocks if the coordinator fails and holds locks during the round trips. In microservices the usual answer is **no distributed transaction**: a [saga](/chapters/saga-pattern) of local transactions with compensations, and the [transactional outbox](/chapters/transactional-outbox) to publish events atomically with the local change.

```mermaid
flowchart LR
    subgraph One["One database: ACID transaction"]
        A1[debit] --- A2[credit] --- A3[ledger entry]
    end
    subgraph Many["Across services"]
        S1[Order service<br/>local txn] --> E1[(outbox)] --> Q[[event]]
        Q --> S2[Payment service<br/>local txn] --> S3[Inventory service<br/>local txn]
        S3 -. failure .-> C[compensating actions]
    end
```
*Figure: inside one database you get atomic commit for free. Across services you compose local transactions and handle failure explicitly.*

## Real-world examples

- **Banking and payments.** Ledger systems write double-entry rows (debit and credit) in one transaction, with constraints ensuring entries sum to zero. Stripe-like systems combine this with idempotency keys so a retried request does not create a second ledger entry.
- **E-commerce checkout.** Decrement stock with `UPDATE inventory SET qty = qty - 1 WHERE sku = $1 AND qty > 0` and check the row count, inside the same transaction that creates the order, so overselling is impossible without explicit locking.
- **Postgres vs MySQL defaults.** Postgres defaults to Read Committed; MySQL InnoDB to Repeatable Read. Code ported between them has surprising behavior, particularly for phantoms and `UPDATE` visibility.
- **Google Spanner** provides externally consistent distributed transactions using Paxos groups, two-phase commit across groups, and TrueTime atomic-clock bounds to order commits globally.
- **Long-running transactions** are a classic production incident: an idle-in-transaction connection holds old snapshots, blocks vacuum (Postgres bloat) and holds locks that stall DDL (`ALTER TABLE` waits for it, and every later query queues behind the `ALTER`).

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Full ACID with strong isolation | Simple reasoning, invariants hold | Contention, aborts and retries, lower throughput |
| Weaker isolation (Read Committed) | Throughput | You must handle anomalies (lost update, write skew) explicitly |
| Synchronous durability (`fsync` per commit) | No loss of acknowledged commits | Commit latency, mitigated by group commit and fast storage |
| Relaxed durability | Much faster writes | Lose the last moments of commits on crash |
| Pessimistic locks | Prevent conflicts up front | Blocking, deadlocks, scalability limits |
| Optimistic/MVCC aborts | Non-blocking reads, high concurrency | Retries when conflicts are common |
| Distributed ACID (2PC, Spanner) | Cross-node atomicity | Latency, availability and complexity |
| Sagas/outbox | Scale, loose coupling | Eventual consistency, compensation logic |

## Common pitfalls

- **Read-then-write without protection**, the lost update: two transactions read balance 100 and both write 90. Use atomic `UPDATE ... SET x = x - ...`, `SELECT ... FOR UPDATE`, version columns, or serializable isolation.
- **`pool.query` for each step** instead of a single checked-out client, so no transaction exists.
- **Forgetting `ROLLBACK` or `client.release()`** on error, leaking connections and leaving transactions open (`idle in transaction`).
- **External side effects inside transactions** (sending email, calling a payment API) that cannot be rolled back, or that run twice on retry. Use the outbox.
- **Holding transactions open during user interaction** or slow calls.
- **Assuming the default isolation prevents write skew** (two doctors both going off call). It does not in Read Committed or Repeatable Read (snapshot).
- **Not retrying** on serialization failures and deadlocks, treating them as bugs.
- **Mixing DDL and DML** assumptions: Postgres has transactional DDL, MySQL does not (DDL implicitly commits).
- **Believing a replica read within the transaction sees the write**, or that commit on the primary means every replica has it.
- **Confusing the C in ACID with CAP's C**, or claiming "NoSQL has no transactions".

## Interview questions

### Q: Explain ACID with an example.

For a transfer from A to B: atomicity means either both the debit and credit apply or neither; consistency means constraints and invariants (no negative balance, total money unchanged) hold before and after; isolation means another transaction summing balances never sees money missing mid-transfer (to the level of isolation chosen); durability means once the commit is acknowledged, a crash will not lose the transfer, because the commit record was flushed to the write-ahead log.

### Q: How do databases provide atomicity and durability?

Through the write-ahead log. Changes are appended to the log before data pages are written; commit appends a commit record and flushes the log to disk. After a crash, recovery replays (redoes) logged changes for committed transactions and undoes those of uncommitted ones. Sequential log writes make this cheap; page writes happen lazily at checkpoints.

### Q: What is MVCC and why is it used?

Multi-version concurrency control keeps several versions of each row so each transaction reads from a consistent snapshot. Readers do not block writers and writers do not block readers, which greatly improves concurrency for read-heavy workloads. The costs are storage for old versions with vacuum/purge, and conflicts resolved by aborting one writer.

### Q: What is the difference between the C in ACID and the C in CAP?

ACID consistency means the database's integrity rules and application invariants hold across transactions. CAP consistency means linearizability: all clients see the same, most recent value across replicas. They are different concepts that share a name.

### Q: What is a deadlock and how do you handle it?

Two or more transactions wait on locks held by each other. The database detects the cycle and aborts one with an error. Prevent by locking rows in a consistent order, short transactions, and appropriate indexes (so fewer rows are locked); handle by retrying the aborted transaction.

### Q: Does a transaction guarantee that two concurrent "check balance then withdraw" calls are safe?

Not automatically. At Read Committed or snapshot isolation both can read the same balance and both withdraw (lost update/write skew). Make the check atomic with the update (`WHERE balance >= amount`), lock the row (`SELECT ... FOR UPDATE`), use a version column and retry, or run at Serializable and retry on failure.

### Q: How would you keep a database update and a message publish atomic?

You cannot atomically commit to a database and a broker with a plain transaction. Use the transactional outbox: write the event to an `outbox` table in the same transaction as the state change, and a relay (poller or CDC) publishes it, with consumers idempotent. See [Transactional Outbox](/chapters/transactional-outbox).

### Q: Why should transactions be short?

Locks and snapshots are held until commit, so long transactions block others, increase deadlock and conflict probability, hold back MVCC cleanup (bloat), pin a pooled connection, and block schema changes. Do computation and remote calls outside the transaction.

### Q: Do NoSQL databases support ACID?

Many support atomicity per document or partition, and several now offer multi-document transactions (MongoDB, DynamoDB, FoundationDB, Spanner-like NewSQL). Others (Cassandra) offer lightweight transactions for single-partition compare-and-set only. The question is about scope, performance and the isolation level provided.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 7 (Transactions) and chapter 9 (Consistency and Consensus).
- Mohan et al., "ARIES: A Transaction Recovery Method Supporting Fine-Granularity Locking" (1992).
- PostgreSQL documentation, "Concurrency Control" and "Write-Ahead Logging (WAL)".
- Haerder and Reuter, "Principles of Transaction-Oriented Database Recovery" (1983), which coined ACID.
- Peter Bailis, "Highly Available Transactions" and the Jepsen.io analyses of database isolation claims.

## Hands-on practice

Prove atomicity and durability-of-commit yourself with a bank transfer in Postgres: first break it without a transaction, then fix it with `BEGIN`/`COMMIT`, and watch a constraint violation roll back half-finished work.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres
```

### Steps

1. Create `accounts(id int primary key, balance int not null check (balance >= 0))` and insert two rows with 100 each.
2. Without a transaction, run `UPDATE ... SET balance = balance + 150 WHERE id = 2;` then `UPDATE ... SET balance = balance - 150 WHERE id = 1;`. The second fails the CHECK. Query the table: money was created from nothing.
3. Reset the data. Repeat inside `BEGIN; ... COMMIT;`. After the error, observe `current transaction is aborted`, then `ROLLBACK` and confirm both balances are unchanged.
4. Use `SAVEPOINT s1;` inside a transaction, trigger the failure, `ROLLBACK TO s1;`, and then commit a different valid update.
5. In a second terminal, open another `psql` session, start a transaction that updates row 1 without committing, and from the first session `SELECT` row 1. Note that you see the old value (isolation).
6. Kill the container with `docker kill pg` mid-transaction (before COMMIT), restart it with `docker start pg`, and verify the uncommitted change is gone while committed rows survive.

### Done when

- [ ] You have a transcript showing the non-transactional version leaving inconsistent data.
- [ ] The transactional version leaves both balances unchanged after the constraint failure.
- [ ] A savepoint rollback keeps earlier work in the same transaction.
- [ ] You confirmed uncommitted changes are invisible to other sessions and lost after a crash.

### Stretch

- Write the same transfer in Node.js with `pg` using `client.query('BEGIN')` and a try/catch that rolls back.
