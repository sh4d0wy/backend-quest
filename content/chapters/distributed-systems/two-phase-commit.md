---
title: Two-Phase Commit (2PC)
slug: two-phase-commit
category: distributed-systems
order: 8
must: true
xp: 20
summary: The classic atomic-commit protocol where a coordinator asks all participants to prepare, then tells them all to commit or abort, and why its blocking nature makes it rare in modern microservices.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Two-phase commit (2PC)** is an **atomic commit protocol**: a transaction spanning several nodes either commits on **all** of them or aborts on **all** of them.
- A **coordinator** runs two phases. **Phase 1 (prepare / voting):** "can you commit?" Each participant durably logs its ability to commit and votes yes or no. **Phase 2 (commit / abort):** if every vote is yes the coordinator logs the decision and tells everyone to commit; otherwise it tells everyone to abort.
- The vote is a **promise**: after voting yes, a participant may not unilaterally abort. It holds its locks and waits, **in doubt**, until the coordinator tells it the outcome.
- The big weakness is **blocking**: if the coordinator crashes after participants voted yes and before they learn the decision, they hold locks indefinitely until it recovers.
- 2PC is **not consensus**. It guarantees atomicity but not liveness under failures. [Raft/Paxos](/chapters/leader-election-consensus) are fault-tolerant; 2PC is not. Systems like Spanner run 2PC *between* Paxos groups to get both.
- In microservices, 2PC is usually avoided in favour of the [saga pattern](/chapters/saga-pattern). It is still common inside databases (distributed SQL, XA across two DBs, Postgres `PREPARE TRANSACTION`).

## What problem does it solve?

You want to move 100 from an account in database A to an account in database B. Two local commits are not atomic:

```
A.commit()  // succeeds
B.commit()  // node dies / constraint fails -> money vanished
```

This is the **atomic commitment problem**: all participants must reach the same decision, even though each can fail or refuse independently. No participant may commit while another aborts.

This is the "A" in [ACID](/chapters/acid-transactions) extended across machines. Contrast with [replication](/chapters/replication), which copies the *same* data; 2PC coordinates *different* data that must change together (for example across [shards](/chapters/sharding-partitioning)).

## The protocol

Roles:

- **Coordinator (transaction manager, TM):** drives the protocol and owns the decision.
- **Participants (resource managers, RMs):** databases or queues that did part of the work.

### Phase 1: prepare (voting)

1. Coordinator writes `BEGIN` and sends `PREPARE` to every participant.
2. Each participant checks that it *can* commit: constraints hold, locks acquired, no conflicts. It then **forces the redo/undo data and a `PREPARED` record to its durable log** so it can commit even after a crash and restart.
3. It replies `VOTE-COMMIT` (yes) or `VOTE-ABORT` (no). A no vote lets that participant abort immediately and forget the transaction.

### Phase 2: decision (commit or abort)

4. If **all** voted yes, the coordinator **durably logs `COMMIT`** (this is the **commit point**: the transaction is now committed, irrevocably) and sends `COMMIT` to all. If any voted no (or timed out), it logs `ABORT` and sends `ABORT`.
5. Each participant applies the decision, releases its locks, and sends `ACK`.
6. Coordinator, after all ACKs, writes `END` and forgets the transaction.

```mermaid
sequenceDiagram
    autonumber
    participant C as Coordinator
    participant A as Participant A
    participant B as Participant B
    Note over C,B: Phase 1 prepare
    C->>A: PREPARE
    C->>B: PREPARE
    A->>A: write PREPARED to log, hold locks
    B->>B: write PREPARED to log, hold locks
    A-->>C: VOTE-COMMIT
    B-->>C: VOTE-COMMIT
    C->>C: log COMMIT (commit point)
    Note over C,B: Phase 2 commit
    C->>A: COMMIT
    C->>B: COMMIT
    A-->>C: ACK
    B-->>C: ACK
    C->>C: log END
```
*Figure: the happy path of 2PC; the commit point is the coordinator's durable COMMIT record.*

```mermaid
stateDiagram-v2
    direction LR
    state "Participant" as P {
        [*] --> Working
        Working --> Prepared: PREPARE and vote yes
        Working --> Aborted: vote no or timeout
        Prepared --> Committed: COMMIT
        Prepared --> Aborted: ABORT
    }
    note right of Prepared
        In doubt: cannot decide alone.
        Locks held until coordinator answers.
    end note
```
*Figure: participant states. `Prepared` is the dangerous one: the participant has surrendered its right to abort.*

## Failure scenarios (the interview core)

| Failure | What happens | Safe? |
|---------|--------------|-------|
| Participant crashes **before** voting | Coordinator times out, treats as no, aborts. | Yes |
| Participant votes no | Coordinator aborts everyone. | Yes |
| Participant crashes **after** voting yes | On restart it reads `PREPARED` from its log, asks the coordinator for the outcome, then commits or aborts accordingly. Because the log was forced before the vote, it can still commit. | Yes |
| Coordinator crashes **before** the commit point | Participants not yet prepared can abort; prepared ones wait. On recovery, coordinator with no `COMMIT` record aborts ("presumed abort"). | Yes, but blocks until recovery |
| Coordinator crashes **after** commit point, before telling anyone | Decision is in its log; on recovery it resends `COMMIT`. Participants stay blocked meanwhile. | Yes, but blocks |
| Coordinator **and** a participant crash, the decision only known to the dead pair | Remaining prepared participants cannot tell if the outcome was commit or abort. They must wait. | Safe but **blocked** |
| Network partition between coordinator and a prepared participant | Participant holds locks until the partition heals. | Safe but blocked |

The invariant, **safety**, is never violated: nobody commits while someone else aborts. What is sacrificed is **liveness**: the system may stall.

### Why the in-doubt window hurts

While a participant is prepared it **holds row or table locks**. Everything else touching those rows queues behind it. A coordinator that is down for 10 minutes can freeze a hot table for 10 minutes. This is why 2PC is painful at scale and why ops teams keep a list of "in-doubt transactions" to resolve by hand (`SELECT * FROM pg_prepared_xacts`, Oracle `DBA_2PC_PENDING`, MySQL `XA RECOVER`).

A participant that cannot reach the coordinator may try a **cooperative termination protocol**: ask other participants. If any one is still in `Working` (not yet prepared) or has seen `ABORT`, everyone can abort; if any saw `COMMIT`, commit. If all are `Prepared`, they remain stuck.

### Presumed abort and presumed commit

Optimisations that skip logging and ACKs. In **presumed abort**, if a participant asks about a transaction the coordinator has no record of, the answer is "aborted", so aborts need no forced logs. **Presumed commit** does the opposite and saves messages when most transactions commit.

## Why not three phases?

**Three-phase commit (3PC)** adds a `PRE-COMMIT` phase so that no participant is in doubt while another may have already committed, making it non-blocking when only crashes happen (and the network is reliable, with bounded delays). It breaks under **network partitions** and asynchrony, and costs an extra round trip, so it is mostly theoretical. Real systems reach non-blocking atomic commit by making the *coordinator* fault-tolerant, replicating it with consensus ([Paxos/Raft](/chapters/leader-election-consensus)).

## 2PC in the real world

### XA and the Java world

**XA** (X/Open Distributed Transaction Processing) is the standard interface between a transaction manager and resource managers. JTA/Atomikos/Narayana implement TMs; databases expose XA (`XA START`, `XA END`, `XA PREPARE`, `XA COMMIT`, `XA ROLLBACK`, `XA RECOVER` in MySQL). Message brokers like ActiveMQ or IBM MQ support it. Kafka and most managed cloud services do not.

### PostgreSQL

```sql
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 1;
PREPARE TRANSACTION 'tx-8f21';   -- phase 1: durable, locks held, session ends
-- ... coordinator confirms every participant prepared ...
COMMIT PREPARED 'tx-8f21';       -- phase 2 (or ROLLBACK PREPARED)
```
Prepared transactions survive restarts; forgotten ones hold locks and block vacuum forever, so monitoring `pg_prepared_xacts` matters. `max_prepared_transactions` is 0 by default.

### Distributed SQL databases

- **Google Spanner**: each shard is a Paxos group; cross-shard transactions use 2PC where the **coordinator is itself a replicated Paxos group**, so it does not die permanently and blocking is bounded.
- **CockroachDB, TiDB, YugabyteDB**: variants of 2PC over Raft-replicated ranges (Percolator-style in TiDB; parallel commits in CockroachDB reduce latency).
- **Vitess, Citus**: cross-shard writes use 2PC in some modes; the docs recommend avoiding them in hot paths.

### Microservices

Between services, 2PC means every service must expose prepare/commit endpoints, hold locks across network calls, and tolerate a coordinator outage. That tight coupling is why the industry uses [sagas](/chapters/saga-pattern) or [outbox + idempotent consumers](/chapters/transactional-outbox) instead.

### A tiny coordinator sketch

```js
// Illustrative 2PC coordinator. Real ones persist the log with fsync.
async function twoPhaseCommit(log, participants, txId) {
  await log.append({ txId, type: 'BEGIN' });

  // Phase 1: collect votes in parallel, treat timeout/error as a "no".
  const votes = await Promise.all(
    participants.map((p) =>
      withTimeout(p.prepare(txId), 2000).then(() => true, () => false)
    )
  );
  const decision = votes.every(Boolean) ? 'COMMIT' : 'ABORT';

  await log.append({ txId, type: decision });      // commit point, fsync'd

  // Phase 2: must be retried until every participant acknowledges.
  await Promise.all(
    participants.map((p) =>
      retryForever(() => (decision === 'COMMIT' ? p.commit(txId) : p.abort(txId)))
    )
  );
  await log.append({ txId, type: 'END' });
  return decision;
}
```
Note `retryForever`: after the commit point the coordinator is obliged to complete. Participants' `commit`/`abort` must therefore be **idempotent**, see [idempotency](/chapters/idempotency).

## 2PC vs related concepts

| | 2PC | [Saga](/chapters/saga-pattern) | Consensus (Raft/Paxos) |
|---|-----|------|------|
| Goal | All-or-nothing across different data | Eventual all-or-compensated | Agree on one value among replicas |
| Isolation | Yes (locks) | No | n/a |
| Tolerates coordinator crash | No (blocks) | Yes (state persisted) | Yes (majority) |
| Needs all participants up | Yes, to commit | No | Only a majority |
| Typical latency | 2 round trips + disk syncs | Async steps | 1 round trip to majority |

Two clarifications often asked about:

- **2PC vs 2PL.** Two-phase *locking* is a concurrency-control rule (grow then shrink lock set) within one database; two-phase *commit* is an atomic-commit protocol across databases. Different things.
- **2PC vs [CAP](/chapters/cap-theorem).** 2PC chooses consistency over availability: during a partition, prepared participants block rather than guess. It needs all participants (unanimity), unlike [quorum](/chapters/quorum) systems.

## Real-world examples

- **Bank transfers across two databases** using XA (classic enterprise Java stacks) in a single data centre.
- **Sharded databases** committing a transaction that touches two shards (Vitess/Citus/Cockroach).
- **JMS + database**: "consume a message and update a table atomically" in app servers with a JTA transaction manager. Today people prefer idempotent consumers or the outbox.
- **Spanner multi-shard writes**: 2PC over Paxos groups, with TrueTime for external consistency.
- **Kafka transactions** are conceptually 2PC-like (a transaction coordinator writes commit markers to partitions) but scoped inside Kafka only, using a fault-tolerant, log-backed coordinator.

## Trade-offs

| Pros | Cons |
|------|------|
| Strong atomicity: all or nothing | Blocking: coordinator failure freezes prepared participants |
| Keeps isolation (serializable semantics preserved by held locks) | Locks held across network round trips and two fsyncs: higher latency, lower throughput |
| Simple application model: just `BEGIN ... COMMIT` | Needs every participant to support prepare (XA) |
| Mature tooling in databases | Availability reduces multiplicatively: P(all up) is the product of each |
| Safe under crashes (recovery via logs) | Heuristic outcomes: operators forcing a decision manually can cause divergence |

Latency intuition: each phase is a network round trip and a disk sync (fsync) on every participant, so a cross-region 2PC costs at least two cross-region RTTs, easily 100-300 ms.

## Common pitfalls

1. **Believing 2PC is fault-tolerant consensus.** It is not; a single coordinator is a single point of failure unless replicated.
2. **Forgetting participants must durably log before voting yes.** Otherwise a restart loses the promise and breaks atomicity.
3. **Long-held locks.** Doing slow work (HTTP calls) between prepare and commit amplifies contention.
4. **Orphaned prepared transactions** (Postgres) that block vacuum and row access. Monitor and alert.
5. **Heuristic commit/rollback** by an operator that disagrees with the coordinator's decision, causing inconsistency that must be reconciled manually.
6. **Using 2PC across services over HTTP** and discovering that a third-party API cannot prepare. Use a saga.
7. **No timeouts on the prepare phase**, so one slow participant stalls the whole transaction. Use a timeout that turns into an abort.
8. **Non-idempotent commit/abort handlers** when the coordinator retries after recovery.

## Interview questions

**1. Explain two-phase commit.**
A coordinator asks every participant to prepare; each durably records that it can commit and votes. If all say yes, the coordinator logs a commit decision and tells all to commit; otherwise it tells all to abort. A yes vote is a binding promise, so prepared participants wait, holding locks, for the decision.

**2. What is the commit point?**
The moment the coordinator durably writes the global `COMMIT` record. Before it the transaction can still abort; after it, commit is inevitable even if everything crashes, because recovery replays the decision.

**3. What happens if the coordinator crashes after participants voted yes?**
Participants are in doubt: they cannot commit (maybe the decision was abort) and cannot abort (maybe it was commit). They block, holding locks, until the coordinator recovers and re-sends the decision, or they use a termination protocol, which cannot always resolve it.

**4. Why is 2PC called a blocking protocol? Does 3PC fix it?**
Because prepared participants may have to wait for a failed coordinator. 3PC adds a pre-commit phase to avoid blocking on crash failures but is unsafe under partitions and delays, so it is rarely used. Practical systems replicate the coordinator with Paxos/Raft.

**5. 2PC vs saga: when to choose which?**
2PC for short transactions inside one trust and latency domain where all resources support prepare and strict isolation is needed (e.g. two shards of one distributed database). Saga for cross-service, long-running or third-party workflows that must stay available; you accept eventual consistency and write compensations.

**6. How does 2PC relate to CAP?**
It is a CP choice: under a partition it prefers to block (stay consistent) over making progress with possible disagreement.

**7. What must a participant do on restart if it was prepared?**
Read its log, find the `PREPARED` record without outcome, contact the coordinator (or peers) to learn the decision, and apply it. Until then keep locks.

**8. How does Spanner avoid 2PC's blocking?**
Every participant and the coordinator is a Paxos-replicated group, so a "node" crash is masked by a replica taking over and the protocol state is durable and available.

**9. What does presumed abort optimise?**
When the coordinator has no record of a transaction, it answers "aborted", so abort paths need no forced log writes and no acks.

**10. Why must commit and abort messages be idempotent?**
Because after the commit point the coordinator retries until acknowledged; a participant may receive the same decision several times (retries, recovery) and must treat repeats as no-ops.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 9 "Atomic Commit and Two-Phase Commit".
- Bernstein, Hadzilacos, Goodman, *Concurrency Control and Recovery in Database Systems*, chapter 7.
- Jim Gray and Leslie Lamport, "Consensus on Transaction Commit" (Paxos Commit).
- Corbett et al., "Spanner: Google's Globally-Distributed Database" (OSDI 2012).
- PostgreSQL docs: `PREPARE TRANSACTION`; MySQL docs: XA transactions.

## Hands-on practice

You will run a real two-phase commit between two Postgres databases using `PREPARE TRANSACTION`, then crash the coordinator between the phases and see the in-doubt transaction holding locks. This exercises the blocking problem at the heart of 2PC.

### Setup

- Node.js 24 and Docker. Start Postgres with prepared transactions enabled: `docker run -d --name pg2pc -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17 -c max_prepared_transactions=10`.
- Create two databases: `docker exec pg2pc psql -U postgres -c "CREATE DATABASE bank_a" -c "CREATE DATABASE bank_b"`.
- In a folder: `npm init -y && npm i pg`. Create `init.sql` with `CREATE TABLE acct (id int PRIMARY KEY, bal int); INSERT INTO acct VALUES (1, 100);` and run it against both databases.

### Steps

1. Write `transfer.js` that opens one `pg` client per database and begins a transaction in each.
2. Debit 30 from `bank_a` and credit 30 to `bank_b` with `UPDATE acct SET bal = bal -/+ 30 WHERE id = 1`.
3. Phase 1: run `PREPARE TRANSACTION 'tx-1-a'` on A and `'tx-1-b'` on B. If either fails, run `ROLLBACK PREPARED` on any that succeeded.
4. Phase 2: run `COMMIT PREPARED` on both. Check the balances: 70 and 130.
5. Now repeat with an env flag `CRASH_AFTER_PREPARE=1` that calls `process.exit(1)` after both prepares and before any commit.
6. Inspect with `SELECT gid, prepared FROM pg_prepared_xacts;` and try `UPDATE acct SET bal = 0 WHERE id = 1;` from another session. Note that it blocks. Then write `recover.js` that finds prepared gids and commits both (the decision was made once both prepared).

### Done when

- [ ] A normal run moves 30 from A to B and leaves `pg_prepared_xacts` empty.
- [ ] Forcing a failure on B's prepare rolls back A and leaves both balances unchanged.
- [ ] After the crash flag, `pg_prepared_xacts` shows two rows and a concurrent update on that row hangs.
- [ ] `recover.js` clears both and the balances are correct.

### Stretch

- Persist the coordinator's decision to a file before phase 2 so recovery knows whether to commit or abort.
- Compare with [the saga pattern](/chapters/saga-pattern) by implementing the same transfer as debit then credit with a compensation.
