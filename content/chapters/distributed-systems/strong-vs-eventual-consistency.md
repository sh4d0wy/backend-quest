---
title: Strong vs Eventual Consistency
slug: strong-vs-eventual-consistency
category: distributed-systems
order: 5
must: true
xp: 20
summary: The spectrum of guarantees about what reads see after writes in a replicated system, from linearizability to eventual consistency, and how to choose and implement the right level.
readingMinutes: 16
exercises: []
---

## TL;DR

- A **consistency model** is a contract about what a read may return given the writes that came before it, when data is replicated. It is a spectrum, not a switch.
- **Strong consistency** (linearizability): the system behaves like one copy; after a write completes, every read sees it. Costs latency and availability under partitions ([CAP theorem](/chapters/cap-theorem)).
- **Eventual consistency**: if writes stop, all replicas converge to the same value eventually. Reads in the meantime may be stale or out of order. Cheap, fast and highly available.
- In between sit useful, cheaper guarantees: **read-your-writes**, **monotonic reads**, **consistent prefix**, **causal consistency**, and **bounded staleness**. Most applications need one of these, not full linearizability.
- Eventual consistency is achieved with replication, **anti-entropy** (read repair, Merkle trees, hinted handoff), and conflict resolution (last-write-wins, version vectors, CRDTs). Pick per feature: money and inventory strong, feeds and counters eventual.

## Why replicas disagree

Data is replicated for availability, durability and read scale ([replication](/chapters/replication)). Replication takes time: a write is applied on one node and then shipped to others over a network that can delay, reorder or lose messages. During that window, replicas hold different values.

```mermaid
sequenceDiagram
    participant C as Client
    participant P as Primary
    participant R1 as Replica 1
    participant R2 as Replica 2
    C->>P: write balance = 80
    P-->>C: ack (async replication)
    P->>R1: replicate balance = 80
    Note over R2: still balance = 100 (not yet received)
    C->>R2: read balance
    R2-->>C: 100 (stale)
    P->>R2: replicate balance = 80
    Note over P,R2: converged: all replicas = 80
```
*Figure: with asynchronous replication, a read served by a lagging replica returns stale data until replication catches up.*

Whether this is acceptable depends on the feature. A stale "like" count is invisible; a stale account balance lets two withdrawals overdraw the account.

## The consistency spectrum

From strongest to weakest:

```mermaid
flowchart TB
    L["Linearizable (strong)<br/>one-copy illusion, real-time order"]
    S["Sequential<br/>one global order, may lag real time"]
    CA["Causal<br/>cause before effect everywhere"]
    S2["Session guarantees<br/>read-your-writes, monotonic reads,<br/>monotonic writes, writes-follow-reads"]
    E["Eventual<br/>converges if writes stop"]
    L --> S --> CA --> S2 --> E
```
*Figure: stronger models give simpler reasoning but cost more latency and availability.*

### Linearizability (strong consistency)

Every operation appears to take effect instantly at one point between its invocation and its response, and all clients agree on that order, which respects real time. If write W completes before read R starts, R sees W (or a later write). This is what "a single variable in memory" feels like, and what locks, leader election and unique-username checks need. Implemented via a single leader with synchronous replication, or consensus ([leader election and consensus](/chapters/leader-election-consensus)), or quorum with extra care. Cost: a coordination round trip per operation, and unavailability on the minority side of a partition.

Do not confuse it with **serializability**, which is an *isolation* property of multi-object transactions ("as if run one after another", see [isolation levels](/chapters/isolation-levels)). Serializability does not say the serial order matches real time; linearizability is about single objects and real time. A system with both is "strict serializable" (Spanner).

### Sequential and causal consistency

- **Sequential**: all processes see operations in one agreed order that preserves each process's own order, but not necessarily real-time order.
- **Causal**: operations that are causally related (B was issued after reading A's result) are seen in that order by everyone; unrelated (concurrent) operations may appear in different orders on different replicas. It is the strongest model that remains available during partitions. Example: a reply must never appear before the comment it answers. Tracked with version vectors or dependency metadata.

### Session guarantees (client-centric)

These matter most in day-to-day product work, because they match what users notice:

| Guarantee | Meaning | Violation the user sees |
|-----------|---------|-------------------------|
| **Read-your-writes** | After I write, my later reads see it | I edit my profile, refresh, and see the old one |
| **Monotonic reads** | Once I have seen a value, I never see an older one | A comment appears, then disappears on refresh (hit a lagging replica) |
| **Monotonic writes** | My writes are applied in the order I issued them | Update 2 applied before update 1, so old data wins |
| **Writes-follow-reads** | A write is ordered after the reads that influenced it | A reply sorted before the post it replies to |
| **Consistent prefix** | Reads see a prefix of the write history, never gaps or reorderings | See an answer before the question |

### Eventual consistency

The weakest useful guarantee: replicas converge **if updates stop**. It says nothing about how long that takes (in practice milliseconds to seconds) or what you see meanwhile. Fast and available because writes need not wait on other replicas.

### Bounded staleness

A quantified middle ground: reads lag by at most K versions or T seconds. Offered by Azure Cosmos DB ("bounded staleness") and implemented with replica lag monitoring or follower reads with timestamps (Spanner stale reads, "read at timestamp now minus 10 s").

## How systems implement each level

### Strong consistency mechanisms

1. **Single leader, synchronous replication**: the leader waits for follower acks before confirming. Reads from the leader are linearizable. Slower writes and the leader is a bottleneck and failure point.
2. **Consensus (Raft, Paxos, ZAB)**: a write commits once a majority has it. Linearizable reads need either going through the leader with a leadership check or a quorum read. Used by etcd, ZooKeeper, Spanner groups, CockroachDB.
3. **Quorums with R + W > N**: reading and writing overlapping majorities finds the latest write ([quorum](/chapters/quorum)). Note that quorum alone does not guarantee linearizability in all edge cases (sloppy quorums, concurrent writes, clock issues); it requires read repair done synchronously and careful design.
4. **Two-phase commit** for atomic cross-shard changes ([two-phase commit](/chapters/two-phase-commit)).

### Eventual consistency mechanisms

- **Asynchronous replication**: leader acks immediately; followers apply later. Reads from followers may be stale; a leader crash may lose unreplicated writes.
- **Read repair**: when a read contacts several replicas and sees differing versions, the coordinator writes the newest back to stale replicas.
- **Hinted handoff**: if a replica is down, another node stores the write as a "hint" and delivers it when the replica returns.
- **Anti-entropy with Merkle trees**: replicas compare hash trees of their key ranges to find and sync differing data efficiently, a background repair for rarely read data.
- **Gossip**: nodes spread updates and membership by random peer exchange.

### Resolving conflicts

Concurrent writes to the same key on different replicas produce conflicts that must be merged on convergence:

| Strategy | How | Caveat |
|----------|-----|--------|
| **Last-write-wins (LWW)** | Highest timestamp wins | Silent data loss; clock skew can pick the older write |
| **Version vectors / vector clocks** | Detect concurrent versions, keep siblings, ask app to merge | Application merge logic; sibling explosion |
| **CRDTs** | Data types whose merge is commutative, associative, idempotent (G-counter, PN-counter, OR-set, LWW-register) | Limited types; metadata growth |
| **Operational transformation / merge** | Used by collaborative editors | Complex |
| **Application rules** | "Cart = union of items", "max of two counters" | You must design it per entity |

```js
// A G-Counter CRDT: each replica increments only its own slot; merge = element-wise max.
class GCounter {
  constructor(id) { this.id = id; this.counts = {}; }
  inc(n = 1) { this.counts[this.id] = (this.counts[this.id] ?? 0) + n; }
  value() { return Object.values(this.counts).reduce((a, b) => a + b, 0); }
  merge(other) {
    for (const [k, v] of Object.entries(other.counts)) this.counts[k] = Math.max(this.counts[k] ?? 0, v);
  }
}
const a = new GCounter("a"), b = new GCounter("b");
a.inc(2); b.inc(3);          // concurrent increments on two replicas
a.merge(b); b.merge(a);      // merge in any order, any number of times
console.log(a.value(), b.value()); // 5 5: converged without coordination
```

## Giving users the guarantees they notice

You rarely need global linearizability. Typical, cheap techniques on top of an eventually consistent or lagging-replica setup:

- **Read-your-writes**: after a user writes, route their next reads to the primary for a short window (for example 5 to 10 seconds), or track the write's log position or timestamp and only read from replicas that have caught up. Or have the client remember the version it wrote and send it with reads.
- **Monotonic reads**: pin a user session to one replica (sticky by user id hash, see [consistent hashing](/chapters/consistent-hashing)), so they never travel back in time to a more lagging replica.
- **Consistent prefix**: write related records to the same partition so order is preserved; or use causal metadata.
- **Critical reads go to the leader**: balance before checkout, stock before purchase.
- **Make the stale window harmless**: optimistic UI updates, "processing" states, idempotent commands ([idempotency](/chapters/idempotency)).

```js
// Read-your-writes with a "recent writer" window (Express-style middleware, sketch).
const RECENT_MS = 10_000;
const lastWrite = new Map(); // userId -> timestamp (in production: Redis, shared across instances)

function chooseDb(userId, primary, replica) {
  const t = lastWrite.get(userId);
  return t && Date.now() - t < RECENT_MS ? primary : replica;
}
async function updateProfile(userId, data, primary) {
  await primary.query("UPDATE users SET data=$2 WHERE id=$1", [userId, data]);
  lastWrite.set(userId, Date.now());
}
```

Eventual consistency also shows up *outside* the database: a [cache](/chapters/cache-consistency) lags the source, a search index updated by [change data capture](/chapters/change-data-capture) lags the primary, read models in [CQRS](/chapters/cqrs) lag the write side, and downstream services reacting to events lag the publisher. Compensating failures in multi-service workflows is the [saga pattern](/chapters/saga-pattern), and reliable event publication is the [transactional outbox](/chapters/transactional-outbox).

## Choosing a level

| Domain | Need | Why |
|--------|------|-----|
| Bank balance, ledger, payments | Strong | Anomalies equal money errors |
| Inventory at checkout, seat booking | Strong on the decrement | Prevent oversell (or accept it and compensate) |
| Unique constraints (username, email) | Strong | Two replicas could both accept the same name |
| Leader election, locks, config | Strong | Coordination primitives ([distributed locking](/chapters/distributed-locking)) |
| User profile page | Read-your-writes | The user must see their own edit |
| Social feed, likes, view counts | Eventual | Staleness is invisible, counters can be CRDTs |
| Product catalogue, search results | Eventual or bounded staleness | Seconds of lag is fine |
| Chat messages | Causal or consistent prefix | Order matters, not instant global agreement |
| DNS, CDN content | Eventual with TTLs | Scale beats freshness |

## Real-world examples

- **DynamoDB**: reads are eventually consistent by default (cheaper, half the read capacity cost) with an opt-in `ConsistentRead` for strongly consistent reads from the leader of the partition.
- **Cassandra**: tunable per query. `ONE` is eventual; `QUORUM` for both reads and writes gives strong-ish behaviour (R + W > N); `LOCAL_QUORUM` keeps it within one datacenter.
- **MongoDB**: read and write concerns (`w: "majority"`, `readConcern: "majority"` or `"linearizable"`) plus causally consistent sessions; secondary reads are eventually consistent.
- **Google Spanner**: externally consistent (strict serializable) transactions across the globe using TrueTime and commit wait, at the price of write latency.
- **PostgreSQL with streaming replicas**: replicas lag the primary; reading from them gives eventual (bounded in practice) consistency, so ORMs and apps route "must be fresh" reads to the primary.
- **Amazon S3**: was eventually consistent for overwrites and deletes; since December 2020 it provides strong read-after-write consistency for all operations.
- **Social networks**: Facebook's TAO and others accept eventual consistency across regions with session routing so a user sees their own writes.
- **Collaborative editors (Google Docs, Figma)** use OT or CRDT-like convergence so all clients end in the same state.

## Trade-offs

- **Latency**: strong consistency needs round trips to a leader or quorum, possibly across regions; eventual reads and writes are local and fast ([PACELC in the CAP chapter](/chapters/cap-theorem)).
- **Availability**: strong consistency may reject requests during partitions; eventual stays up.
- **Throughput and scale**: weaker consistency allows more replicas to serve reads and writes independently, so it scales out more easily ([horizontal vs vertical scaling](/chapters/horizontal-vs-vertical-scaling)).
- **Developer complexity**: strong consistency is easy to reason about. Eventual pushes complexity onto the application: stale reads, conflicts, idempotency, UI states, repair.
- **Correctness risk**: weaker models allow anomalies (lost updates, write skew, stale reads) that must be designed out or tolerated.
- **Cost**: strongly consistent reads often cost more (DynamoDB doubles read cost; Cassandra QUORUM touches more nodes).

## Common pitfalls

1. **Assuming reads after writes see the write** when reading from replicas or caches.
2. **Using wall-clock last-write-wins** and losing writes to clock skew.
3. **Using eventual consistency for invariants** (unique names, non-negative balances, no double booking).
4. **Believing quorum means linearizable**: it often does not under concurrent writes, sloppy quorums or without read repair.
5. **Conflating isolation and consistency**: serializable transactions on a single DB say nothing about replicas lagging; linearizability says nothing about multi-object transactions.
6. **Not bounding replication lag**: no monitoring or alert on lag, so "eventual" quietly becomes minutes.
7. **Ignoring the stale-cache layer**: strong DB plus a cache with long TTL equals eventual consistency in practice ([cache invalidation](/chapters/cache-invalidation-ttl)).
8. **Dual writes** to the DB and a queue or cache without an outbox: they diverge on partial failure.
9. **Forgetting retries make duplicates** in async systems; consumers must be idempotent ([delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers)).

## Interview questions

**1. Explain strong vs eventual consistency.**
Strong (linearizable): once a write completes, every subsequent read anywhere returns it; it behaves like one copy. Eventual: replicas may differ temporarily but converge when writes stop; reads may be stale. Strong costs latency and availability; eventual is fast and available.

**2. Give an anomaly you can see under eventual consistency and how to fix it.**
Update profile, refresh, see old data (read from a lagging replica). Fix with read-your-writes: route the writer to the primary for a window or only to replicas past their write's log position.

**3. What are session guarantees?**
Read-your-writes, monotonic reads, monotonic writes, writes-follow-reads. They give a single client a sensible view without global strong consistency, and are implementable by session stickiness or version tokens.

**4. What is causal consistency and why is it useful?**
Causally related operations are seen in order by all nodes; concurrent ones may differ. It prevents confusing orderings (reply before post) and remains available under partitions, so it is the strongest model compatible with AP.

**5. How do eventually consistent stores converge?**
Replication, read repair, hinted handoff, and Merkle-tree anti-entropy, with a conflict resolution rule (LWW, version vectors, CRDTs).

**6. Why is last-write-wins dangerous?**
It discards concurrent writes, and with skewed clocks even a causally later write can lose. Prefer CRDT merges, version vectors, or logical/hybrid clocks, and use LWW only for overwrite-friendly data.

**7. Linearizability vs serializability?**
Linearizability: single-object, real-time ordering of operations. Serializability: multi-object transactions behave as some serial order, not necessarily real-time. Strict serializability is both.

**8. How would you choose for an e-commerce system?**
Payments, order state and stock decrements: strong (single primary, transactions). Catalogue, search, recommendations, view counts: eventual (replicas, caches, CDC-fed indexes). Cart: AP with set-union merge. Use sagas and outbox between services.

**9. Does R + W > N guarantee strong consistency?**
It guarantees read and write sets overlap, so a read sees at least one replica with the latest acknowledged write, but concurrent writes, sloppy quorums, failed partial writes, or non-synchronous read repair can still produce stale or non-linearizable results.

**10. How do you measure and bound staleness?**
Monitor replication lag (seconds or log positions), expose it as a metric with alerts, send reads to replicas only when lag is under a threshold, and attach versions or timestamps for bounded-staleness reads.

## Further reading

- *Designing Data-Intensive Applications*, chapters 5 (replication lag, session guarantees), 7 and 9 (consistency and consensus).
- Werner Vogels, *Eventually Consistent* (ACM Queue, 2008).
- Peter Bailis, *Highly Available Transactions* and the Jepsen consistency map at jepsen.io.
- Shapiro et al., *Conflict-free Replicated Data Types* (2011).
- Related chapters: [CAP theorem](/chapters/cap-theorem), [quorum](/chapters/quorum), [replication](/chapters/replication), [cache consistency](/chapters/cache-consistency).

## Hands-on practice

You will simulate a primary with an asynchronously replicated read replica, produce a read-your-writes violation, and then fix it with two techniques. This exercises the practical anomalies of eventual consistency and how session guarantees mitigate them.

### Setup

- Node.js 24, no dependencies. One file `lag.js`; run with `node lag.js`.

### Steps

1. Create a `Primary` and a `Replica`, each with a `Map` and a monotonically increasing `version`. Writes go to the primary, which sends them to the replica after a configurable delay (`setTimeout`, default 500 ms).
2. Write a client that writes `profile=v2` to the primary and immediately reads from the replica. Print what it sees and how often it is stale over 20 attempts.
3. Technique 1, read-your-writes: the client remembers the version returned by its write and the read sends `minVersion`; if the replica is behind, it falls back to the primary.
4. Technique 2, sticky reads: for 2 seconds after a write, the client reads only from the primary.
5. Create a monotonic-reads violation: two replicas with different lag, a client alternating between them sees the value go new then old. Fix it by pinning the client to one replica or sending a `minVersion`.
6. Measure the extra load on the primary caused by each fix when 90% of operations are reads.

### Done when

- [ ] Without fixes the client frequently reads its own old value right after writing.
- [ ] With `minVersion` fallback the client never sees a stale version of its own write.
- [ ] You can reproduce and then eliminate a read that goes backwards in time.
- [ ] You can state the cost of each fix in terms of primary load or latency.

### Stretch

- Implement two writers updating the same key on two primaries and resolve with last-writer-wins; find a case where it loses an update.
- See [quorum](/chapters/quorum) and make reads consult a majority instead of using `minVersion`.
