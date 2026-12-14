---
title: Isolation Levels
slug: isolation-levels
category: database-design
order: 8
must: true
xp: 20
summary: What concurrent transactions can see of each other, which anomalies each isolation level allows, and how Postgres and MySQL really behave.
readingMinutes: 22
exercises: []
---

## TL;DR

- **Isolation** is the "I" in [ACID](/chapters/acid-transactions): concurrent transactions should behave *as if* they ran one after another. Perfect isolation (serializability) is expensive, so databases offer weaker **levels** that trade correctness guarantees for throughput.
- Weaker levels permit **anomalies**: dirty read, non-repeatable read, phantom read, lost update, read skew, write skew. Each level is defined by which anomalies it still allows.
- The SQL standard names four levels: `READ UNCOMMITTED`, `READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE`. The standard's definitions are loose, and **real databases differ**: Postgres `REPEATABLE READ` is snapshot isolation (no phantoms); MySQL InnoDB `REPEATABLE READ` still lets some write anomalies through.
- Defaults: **Postgres and Oracle: read committed. MySQL/InnoDB: repeatable read. SQL Server: read committed** (locking by default, snapshot-based if `READ_COMMITTED_SNAPSHOT` is on).
- Most real bugs are **write skew** and **lost updates**: two transactions read the same facts, each decides, each writes, and the combined result violates an invariant. Fix them with `SELECT ... FOR UPDATE`, atomic updates, constraints, [optimistic locking](/chapters/optimistic-vs-pessimistic-locking), or `SERIALIZABLE` plus retries.
- Anything above read committed can fail with a **serialization error** (Postgres `40001`, MySQL deadlock `1213`); the application must **retry the whole transaction**.

## Why isolation levels exist

A transaction is a group of reads and writes that should look atomic. If only one transaction ran at a time, there would be nothing to discuss. But a production database serves thousands of concurrent sessions, and a mutual-exclusion lock around the whole database would cap throughput at one transaction at a time.

So databases allow interleaving, and the **isolation level** is the contract about how much interleaving the application can observe. The strongest contract, **serializable**, says: the outcome equals *some* serial order of the transactions. Weaker contracts let you see effects of other in-flight or recently committed transactions in specific, well-defined ways.

Two ideas to keep straight:

- Isolation is about **visibility of other transactions' effects** (reads) and **conflicting writes** between them.
- Durability and atomicity (crash safety, rollback) are separate properties that do not depend on the level.

## The anomalies

Assume a table `accounts(id, balance)` and an `on_call(doctor, shift)` table for examples.

| Anomaly | What happens | Example |
|---------|--------------|---------|
| **Dirty write** | T2 overwrites a value T1 wrote but has not committed. | Prevented by every real database (it would break rollback). |
| **Dirty read** | T2 reads data T1 wrote but has **not committed** (and T1 may roll back). | T1 sets balance 100 -> 0 and has not committed; T2 sees 0 and rejects a payment, then T1 rolls back. |
| **Non-repeatable read** (fuzzy read) | T1 reads a row twice and gets different values because T2 committed an update in between. | Report reads a balance, T2 commits a transfer, the same report reads again and the numbers differ. |
| **Phantom read** | T1 runs the same *predicate* query twice and the **set of rows** changes because T2 inserted or deleted matching rows. | `SELECT count(*) WHERE status='open'` returns 10, then 11. |
| **Read skew** | T1 reads two related rows at different moments and sees an inconsistent pair (a special case of non-repeatable read). | T1 reads account A (before a transfer) and account B (after it): the total looks \$100 short. |
| **Lost update** | Two transactions read a value, both compute a new value from it, both write; the second write silently overwrites the first. | Two requests read `stock = 5`, each subtracts 1 and writes `4`; the true answer is 3. |
| **Write skew** | Two transactions read overlapping data, each writes a **different** row based on what it read, and together they break an invariant that each alone preserved. | Two on-call doctors each check "at least 2 are on call", then each marks themselves off. Zero are on call. |

Write skew is the one interviewers love, because it survives snapshot isolation. A phantom is the mechanism behind many write skews: the row that *would* have conflicted does not exist yet, so row locks cannot protect it.

```mermaid
sequenceDiagram
    autonumber
    participant A as Txn A (Alice)
    participant DB as on_call table
    participant B as Txn B (Bob)
    A->>DB: SELECT count(*) WHERE on_call = true
    DB-->>A: 2
    B->>DB: SELECT count(*) WHERE on_call = true
    DB-->>B: 2
    Note over A,B: each sees 2, so each thinks it is safe to leave
    A->>DB: UPDATE SET on_call = false WHERE doctor = 'alice'
    B->>DB: UPDATE SET on_call = false WHERE doctor = 'bob'
    A->>DB: COMMIT
    B->>DB: COMMIT
    Note over DB: 0 doctors on call. Different rows written, so no write conflict was detected.
```
*Figure: write skew. Each transaction is correct alone; under snapshot isolation both commit and the invariant "at least one on call" breaks.*

## The four standard levels

The SQL standard defines levels by which of three phenomena (dirty read, non-repeatable read, phantom) are *possible*:

| Level | Dirty read | Non-repeatable read | Phantom | Typical mechanism |
|-------|-----------|---------------------|---------|-------------------|
| `READ UNCOMMITTED` | possible | possible | possible | Reads ignore locks / see uncommitted data. |
| `READ COMMITTED` | no | possible | possible | Each **statement** sees a snapshot of data committed before that statement began. |
| `REPEATABLE READ` | no | no | possible (per the standard) | The whole **transaction** sees one snapshot. |
| `SERIALIZABLE` | no | no | no | Equivalent to a serial order. |

Important caveats:

1. The standard says nothing about lost update, read skew or write skew. Those are exactly the anomalies that bite in practice, and whether a level prevents them is **implementation-specific**.
2. The standard's table was written with lock-based databases in mind. Snapshot-based (MVCC) databases do not fit neatly, which is why "repeatable read" means different things in different engines. (Berenson et al., *A Critique of ANSI SQL Isolation Levels*, 1995, made this point and introduced **snapshot isolation** as a separate level.)

### Read uncommitted

Almost never what you want. Postgres accepts the keyword but treats it as `READ COMMITTED`. SQL Server and MySQL honor it and allow dirty reads (`WITH (NOLOCK)` in SQL Server is the same thing). Occasionally used for rough monitoring counts where wrong numbers are acceptable.

### Read committed

Each statement sees only committed data as of the **start of that statement** (Postgres) or each read (lock-based engines). Two identical `SELECT`s in one transaction can return different results.

Good enough for most CRUD code, and it is the default in Postgres, Oracle and SQL Server. It does **not** protect read-modify-write cycles: this is the classic lost-update setup.

```js
// Node + pg, default READ COMMITTED. BROKEN under concurrency: lost update.
const { rows } = await client.query("SELECT stock FROM items WHERE id = $1", [id]);
await client.query("UPDATE items SET stock = $1 WHERE id = $2", [rows[0].stock - 1, id]);
```

Fixes, from simplest to heaviest:

```sql
-- 1. Atomic update: the database does the read-modify-write under a row lock.
UPDATE items SET stock = stock - 1 WHERE id = $1 AND stock > 0;

-- 2. Pessimistic: lock the row before reading it.
SELECT stock FROM items WHERE id = $1 FOR UPDATE;

-- 3. Optimistic: version column, retry if 0 rows updated.
UPDATE items SET stock = $2, version = version + 1 WHERE id = $1 AND version = $3;
```

### Repeatable read

One snapshot for the whole transaction, so re-reading a row gives the same value. In practice this means **snapshot isolation (SI)** in MVCC databases.

**Postgres `REPEATABLE READ`** is snapshot isolation:
- Reads see the snapshot taken at the first statement.
- No dirty reads, no non-repeatable reads, and **no phantoms** (stronger than the standard demands).
- If your transaction tries to update a row that another transaction changed and committed since your snapshot, Postgres aborts yours with `ERROR: could not serialize access due to concurrent update` (SQLSTATE `40001`). So **lost updates are prevented** (by failing), provided you retry.
- **Write skew is still possible**, as in the on-call example.

**MySQL InnoDB `REPEATABLE READ`** (the default) is different:
- Plain `SELECT`s read from a consistent snapshot established at the first read.
- But `UPDATE`, `DELETE` and locking reads (`SELECT ... FOR UPDATE`) read the **latest committed** data ("current read"), and use **next-key locks** (record lock plus gap lock) to block inserts into scanned ranges. This prevents many phantoms for locking queries.
- It does **not** abort on a concurrent update; it just waits and then applies. So read-then-write in application code can still lose updates (you read a stale snapshot value, then write based on it), while `UPDATE ... SET stock = stock - 1` is safe.
- Mixed snapshot reads and current reads in one transaction can show the "wrong" view: a transaction can update a row it cannot see in its own snapshot.

### Serializable

The outcome is equivalent to running transactions in some serial order. Two implementation families:

- **Two-phase locking (2PL)**, used by MySQL InnoDB (`SERIALIZABLE` turns plain `SELECT` into shared-locking reads) and SQL Server by default. Readers block writers and writers block readers; deadlocks become common; range locks protect against phantoms.
- **Serializable Snapshot Isolation (SSI)**, used by **Postgres** since 9.1. It runs on top of snapshot isolation, tracks read-write dependencies between concurrent transactions with predicate (SIREAD) locks that never block, and aborts a transaction when it detects a dangerous structure (a cycle that could be non-serializable). It can abort transactions that were actually fine (false positives) but never lets an anomaly through.

Because SSI and optimistic approaches abort rather than wait, **you must retry on `40001`**. A serializable level without retry logic is a bug generator.

```js
// Retry wrapper for SERIALIZABLE / REPEATABLE READ in Postgres.
async function withTxn(pool, fn, { isolation = "SERIALIZABLE", maxRetries = 5 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      // 40001 = serialization_failure, 40P01 = deadlock_detected
      const retryable = err.code === "40001" || err.code === "40P01";
      if (!retryable || attempt >= maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 20 * 2 ** attempt * Math.random())); // jittered backoff
    } finally {
      client.release();
    }
  }
}
```

The function passed in must be **safe to re-run**: no external side effects (emails, HTTP calls) inside the transaction body, or make them [idempotent](/chapters/idempotency).

## How MVCC produces these behaviors

Most modern databases (Postgres, MySQL/InnoDB, Oracle) use **multi-version concurrency control**: a write creates a new version of a row instead of overwriting; a reader picks the version visible to its snapshot. **Readers do not block writers and writers do not block readers.**

- **Read committed:** a new snapshot per statement.
- **Repeatable read / snapshot isolation:** one snapshot per transaction.
- Writers on the *same row* still conflict: the second writer waits for the first to commit or roll back; then, depending on level, it either re-evaluates against the new row (read committed) or aborts (Postgres repeatable read).

```mermaid
flowchart LR
    subgraph RC["READ COMMITTED: snapshot per statement"]
        direction TB
        S1["Statement 1: sees committed state at t1"]
        S2["Statement 2: sees committed state at t2 (newer)"]
        S1 --> S2
    end
    subgraph RR["REPEATABLE READ: snapshot per transaction"]
        direction TB
        T1["Statement 1: snapshot taken at t1"]
        T2["Statement 2: same snapshot as statement 1"]
        T1 --> T2
    end
    subgraph SER["SERIALIZABLE (Postgres SSI)"]
        direction TB
        U1["Snapshot per transaction"]
        U2["Track read-write dependencies"]
        U3["Abort one transaction on a dangerous cycle"]
        U1 --> U2 --> U3
    end
```
*Figure: where the snapshot is taken at each level, and what serializable adds on top (dependency tracking and aborts).*

## Anomaly matrix (real behavior, not just the standard)

| Level / engine | Dirty read | Non-repeatable | Phantom | Lost update | Write skew |
|----------------|-----------|----------------|---------|-------------|------------|
| Postgres `READ COMMITTED` | no | yes | yes | yes (for read-then-write in app code) | yes |
| Postgres `REPEATABLE READ` | no | no | no | no (aborts with 40001) | **yes** |
| Postgres `SERIALIZABLE` | no | no | no | no | no |
| MySQL `READ COMMITTED` | no | yes | yes | yes | yes |
| MySQL `REPEATABLE READ` | no | no (snapshot reads) | mostly not for locking reads | yes (app-level read-then-write) | yes |
| MySQL `SERIALIZABLE` | no | no | no | no | no |

Treat the table as a study aid: verify against the docs of your exact version before relying on a corner case.

## Choosing a level in practice

1. **Start with the default** (read committed in Postgres) and make the *specific* invariants explicit using the cheapest tool that works:
   - Counters and balances: atomic `UPDATE ... SET x = x + 1` (with a `CHECK` constraint for non-negative).
   - "Claim this row": `SELECT ... FOR UPDATE`, or `FOR UPDATE SKIP LOCKED` for job queues.
   - Uniqueness / "no overlapping bookings": unique indexes, or Postgres exclusion constraints (`EXCLUDE USING gist`). Constraints are checked regardless of isolation level.
   - Cross-row invariants (the on-call rule): lock a parent row that represents the invariant, materialize the conflict (a row per doctor-shift you can lock), or use `SERIALIZABLE`.
2. **Use `REPEATABLE READ`** for read-only multi-statement reports that need one consistent view (an export or a `pg_dump`-style scan). In Postgres you can also declare `READ ONLY DEFERRABLE` serializable for long reads that should never abort.
3. **Use `SERIALIZABLE`** when invariants are complex and you cannot enumerate the races, *and* you have retry logic and can tolerate the abort rate.

```mermaid
flowchart TD
    A["Need correctness across concurrent transactions"] --> B{"Single-row read-modify-write?"}
    B -- "yes" --> C["Atomic UPDATE, or FOR UPDATE, or version column"]
    B -- "no" --> D{"Invariant enforceable by a constraint?"}
    D -- "yes" --> E["UNIQUE / CHECK / EXCLUDE constraint"]
    D -- "no" --> F{"Can you lock a row that represents the invariant?"}
    F -- "yes" --> G["SELECT FOR UPDATE on that parent row"]
    F -- "no" --> H["SERIALIZABLE + retry on 40001"]
```
*Figure: a decision path from the cheapest fix to the heaviest; most races never need `SERIALIZABLE`.*

## Real-world examples

- **Postgres** defaults to read committed; frameworks like Rails and Django run there unless told otherwise. Teams that need stronger guarantees often opt specific transactions into `SERIALIZABLE` and add a retry wrapper, as in the code above. Postgres documents SSI's design in the paper by Ports and Grittner, *Serializable Snapshot Isolation in PostgreSQL* (VLDB 2012).
- **MySQL/InnoDB** defaults to repeatable read, which is why a migration of an app from MySQL to Postgres sometimes reveals races that gap locks were hiding (or the reverse: deadlock errors appearing on MySQL because of gap locks).
- **Google Spanner** offers external consistency (stronger than serializable) using TrueTime; **CockroachDB** runs serializable by default and requires clients to retry `40001`. Distributed SQL databases tend to push you toward the strong end.
- **Banking and ledgers** typically combine serializable or explicit locking for balance changes with constraints and [idempotency keys](/chapters/idempotency) to survive retries.
- **Ticket and seat booking** is the standard write-skew / phantom scenario: "two people booked the last seat" is solved with a unique constraint on `(event, seat)` rather than by choosing an isolation level.

## Trade-offs

| Higher isolation | Cost |
|------------------|------|
| Fewer anomalies, simpler reasoning | More aborts (SSI) or more blocking and deadlocks (2PL) |
| Stronger guarantees across statements | Application must retry; transaction bodies must be re-runnable |
| Predicate/range protection | Higher memory for lock tracking (SIREAD locks can be promoted to coarser granularity, increasing false positives) |
| One consistent snapshot for reads | Long-running transactions hold back vacuum/purge and bloat the table (Postgres) or the undo log (InnoDB) |

Rule of thumb: pay for the minimum isolation that makes your *specific* invariants safe, keep transactions **short**, and keep them off the network (no HTTP calls while holding a transaction open, which also pins a [pooled connection](/chapters/connection-pooling)).

## Common pitfalls

- **Assuming `REPEATABLE READ` means the same everywhere.** Postgres (snapshot, aborts on conflicting update) and MySQL (snapshot reads plus current reads and gap locks) differ materially.
- **Read-modify-write in application code** at read committed. Move the arithmetic into SQL, or lock the row.
- **Using a higher level but not retrying.** The `40001` error reaches the user as a 500.
- **Believing snapshot isolation is serializable.** It is not; write skew is the counterexample.
- **Side effects inside a retryable transaction** (sending email, charging a card) that fire on every attempt.
- **Long transactions** that hold snapshots open, block vacuum and amplify conflicts.
- **Mixing levels carelessly**: a serializable transaction only gets guarantees against *other* serializable transactions in Postgres SSI; a concurrent read-committed writer is not tracked the same way, so use serializable consistently for the code paths that share the invariant.
- **`SELECT ... FOR UPDATE` on a predicate that matches nothing** does not lock the "gap" in Postgres (it does in MySQL). A missing row can still be inserted by someone else; use a constraint or lock a parent row.

## Interview questions

### Q: Explain the four SQL isolation levels and the anomalies each prevents.

`READ UNCOMMITTED` prevents nothing (dirty reads allowed). `READ COMMITTED` prevents dirty reads. `REPEATABLE READ` also prevents non-repeatable reads (one snapshot per transaction); the standard still allows phantoms. `SERIALIZABLE` prevents phantoms too and gives the outcome of some serial order. Then add the caveat: the standard doesn't cover lost update or write skew, and engines implement levels differently, so I check the actual database.

### Q: What is write skew? Give an example and how you would fix it.

Two transactions read overlapping data, each updates a *different* row based on what it read, and no write-write conflict is detected, but together they violate an invariant. Example: two on-call doctors both leave because each saw the other still on call. Fixes: run at `SERIALIZABLE` and retry on failure; lock a row representing the invariant (`SELECT ... FOR UPDATE` on the shift row); materialize the conflict so both transactions write the same row; or enforce the rule with a constraint or trigger if expressible.

### Q: What is the difference between a non-repeatable read and a phantom read?

Non-repeatable read: a row you already read is changed or deleted by another committed transaction, so re-reading *that row* gives a different result. Phantom: re-running a *predicate query* returns a different set of rows because others inserted or deleted rows matching the predicate. Row locks fix the first; preventing the second needs predicate or range locks (or snapshot reads).

### Q: How does Postgres implement REPEATABLE READ vs SERIALIZABLE?

Both use MVCC snapshots. `REPEATABLE READ` takes one snapshot per transaction (snapshot isolation) and aborts a transaction that tries to modify a row changed by a concurrent committed transaction. `SERIALIZABLE` adds SSI: it records read-write dependencies using non-blocking predicate locks and aborts a transaction if a dangerous pattern (two adjacent rw-antidependencies forming a potential cycle) appears. Both require retry on `40001`.

### Q: Two requests decrement the same inventory row and you oversell. The default isolation level is in use. What do you do?

Do the decrement atomically in SQL: `UPDATE items SET stock = stock - 1 WHERE id = $1 AND stock > 0` and check the affected row count; add a `CHECK (stock >= 0)` as a backstop. Alternatives: `SELECT ... FOR UPDATE` before computing, or a version column with retry. Raising the isolation level is not required, and `READ COMMITTED` is enough with an atomic statement because the row lock serializes the writers.

### Q: Why does MySQL's default REPEATABLE READ differ from Postgres's?

InnoDB uses a consistent snapshot for plain reads but "current reads" (latest committed data) for writes and locking reads, plus next-key/gap locks that block inserts into ranges. It waits instead of aborting on conflicting updates. Postgres uses a single snapshot for everything and aborts on concurrent update. So the same code can lose an update in MySQL and error out in Postgres.

### Q: Can serializable isolation hurt performance? When would you avoid it?

Yes: 2PL engines block and deadlock more; SSI engines abort and retry, wasting work, and track more state. Avoid it for hot rows with high contention unless you redesign the access pattern (shard counters, queue the work), and for long transactions. Use it where invariants are subtle and correctness matters more than peak throughput.

### Q: How do isolation levels work in a distributed database?

Same definitions, harder implementation: you need a global ordering of commits (Spanner's TrueTime, CockroachDB's hybrid logical clocks with serializable by default, or a single timestamp oracle) and coordination such as two-phase commit across shards. Weaker levels (snapshot, read committed) avoid some of that coordination, which is why many distributed stores default weaker or offer tunable consistency. See [sharding](/chapters/sharding-partitioning) and [replication](/chapters/replication) for why cross-node transactions are costly.

## Further reading

- PostgreSQL documentation, chapter 13 "Concurrency Control" (transaction isolation, explicit locking, serialization failure handling).
- MySQL Reference Manual, "InnoDB Locking and Transaction Model" (consistent reads, next-key locks, isolation levels).
- Berenson et al., *A Critique of ANSI SQL Isolation Levels* (1995).
- Ports and Grittner, *Serializable Snapshot Isolation in PostgreSQL* (VLDB 2012).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 7 "Transactions".
- Jepsen.io consistency models map (isolation and consistency hierarchy).

## Hands-on practice

Reproduce isolation anomalies with two `psql` sessions: a non-repeatable read at Read Committed, a write skew at Repeatable Read, and the serialization failure that Serializable raises.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres   # run this in two terminals: A and B
```

### Steps

1. Create `doctors(id int primary key, name text, on_call bool)` with two doctors on call, plus `accounts(id int primary key, balance int)` with one row at 100.
2. Non-repeatable read at the default level: A `BEGIN; SELECT balance ...;` B updates and commits; A selects again and sees the new value. Repeat with `BEGIN ISOLATION LEVEL REPEATABLE READ;` and see it stay stable.
3. Write skew at Repeatable Read: both A and B check that at least 2 doctors are on call, then each sets a different doctor off call, then both commit. Confirm zero doctors remain on call.
4. Reset and repeat at `SERIALIZABLE`. One commit should fail with `could not serialize access`. Retry that transaction and see it behave.
5. Prevent the skew at Read Committed instead by `SELECT ... FOR UPDATE` on the doctors rows, and note A blocks B.
6. Write a short `findings.md` table: anomaly versus level, with what you observed.

### Done when

- [ ] You saw a non-repeatable read at Read Committed and not at Repeatable Read.
- [ ] You produced write skew (zero doctors on call).
- [ ] Serializable aborted one transaction with SQLSTATE 40001.
- [ ] `FOR UPDATE` alone fixed the case, and you can explain why.

### Stretch

- Automate the retry-on-40001 loop in Node.js with `pg` and run two concurrent clients.
