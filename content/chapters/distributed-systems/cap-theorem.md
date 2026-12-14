---
title: CAP Theorem
slug: cap-theorem
category: distributed-systems
order: 4
must: true
xp: 20
summary: When a network partition happens, a replicated system must choose between consistency and availability, and PACELC extends that to the normal case where the trade-off is latency versus consistency.
readingMinutes: 16
exercises: []
---

## TL;DR

- **CAP** says a replicated data system cannot guarantee all three of **Consistency** (linearizability: every read sees the latest write), **Availability** (every request to a non-failed node gets a non-error response) and **Partition tolerance** (the system keeps working despite messages between nodes being lost or delayed) at the same time.
- Partitions are not optional in a real network, so the real choice is: **when a partition happens, do you give up consistency (AP) or availability (CP)?** "Pick any two of three" is a misleading slogan: with no partition you can have both C and A.
- **CP** systems refuse or delay some requests during a partition to avoid returning stale or conflicting data (ZooKeeper, etcd, HBase, MongoDB with majority concerns, Spanner). **AP** systems keep answering on both sides and reconcile later (Dynamo-style: Cassandra, Riak, DynamoDB with eventual reads, DNS).
- CAP's "C" is not the "C" in [ACID](/chapters/acid-transactions), and its "A" is stricter than everyday uptime. Read the definitions carefully, since interviewers probe exactly this.
- **PACELC** adds the everyday case: if there is a **P**artition, choose **A** or **C**; **E**lse, choose **L**atency or **C**onsistency. Most of the time, the real cost of consistency is latency.

## The three letters, precisely

Proven by Gilbert and Lynch (2002) following Eric Brewer's conjecture (2000). The formal definitions are narrower than the folk versions:

- **Consistency (C)**: **linearizability**. The system behaves as if there is a single copy of the data and each operation takes effect atomically at some point between its start and its end. Once a write completes, every later read, from any node, returns that write or a newer one. This is the strongest single-object model; see [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency) for the spectrum. It is **not** the ACID "consistency" (which means application invariants hold after a transaction).
- **Availability (A)**: *every* request received by a *non-failing* node must eventually produce a (non-error) response. Note this has no latency bound in the theorem, and it applies to each node, so "the majority side keeps working but the minority side returns errors" is **not** available in the CAP sense.
- **Partition tolerance (P)**: the system continues to operate even when the network drops or delays an arbitrary number of messages between nodes.

### Why P is not optional

Networks do fail: switches crash, cables are cut, a GC pause or overloaded node looks exactly like a partition to its peers, cross-region links break. A system on a single node avoids partitions but also avoids being distributed. Once you have replicas across a network, partitions will occur, so you must tolerate them. The real question is the behaviour during one. A "CA" system is only meaningful for something that is not partition-prone, effectively a single node, or a system that will simply break (lose consistency or availability, unpredictably) when a partition happens.

## The proof in one picture

Two replicas, N1 and N2, store `x = 0`. A partition cuts the link between them. A client writes `x = 1` to N1, then another client reads `x` from N2.

```mermaid
sequenceDiagram
    participant W as Client 1
    participant N1 as Node N1
    participant N2 as Node N2
    participant R as Client 2
    Note over N1,N2: Initially x = 0 on both
    N1--xN2: network partition
    W->>N1: write x = 1
    N1-->>W: ack
    R->>N2: read x
    alt CP choice
        N2-->>R: error / timeout (unavailable)
    else AP choice
        N2-->>R: x = 0 (stale, inconsistent)
    end
```
*Figure: N2 cannot know about the write. It must either refuse (give up availability) or answer with old data (give up consistency). N1 could have refused the write instead, which also gives up availability.*

There is no third option: N2 cannot return `1` because it never received it, and it cannot wait for N1 without becoming unavailable. That is the whole theorem.

## CP vs AP behaviour

```mermaid
flowchart TB
    P{"Network partition<br/>splits the cluster"}
    P --> CP["CP choice: protect consistency"]
    P --> AP["AP choice: protect availability"]
    CP --> CP1["Majority side continues<br/>(has quorum)"]
    CP --> CP2["Minority side rejects<br/>or blocks requests"]
    AP --> AP1["Both sides accept reads and writes"]
    AP --> AP2["Replicas diverge"]
    AP2 --> AP3["After healing: reconcile<br/>(last-write-wins, vector clocks,<br/>CRDTs, app merge)"]
```
*Figure: the decision tree after a partition.*

**CP in practice.** Systems built on consensus ([leader election and consensus](/chapters/leader-election-consensus): Raft, Paxos, ZAB) need a majority quorum to commit a write. The side of the partition with a majority carries on; the minority side stops serving writes (and linearizable reads). Examples: etcd, ZooKeeper, Consul, HBase, Google Spanner (which uses synchronous replication and TrueTime). Use for: coordination, locks ([distributed locking](/chapters/distributed-locking)), leader election, money ledgers, inventory where overselling is unacceptable.

**AP in practice.** Every replica accepts writes, so both sides of the split keep going. Conflicts are possible: two clients write different values to the same key on opposite sides. After the partition heals the system must reconcile with last-write-wins (simple, may silently lose a write), version vectors that surface conflicts to the application (Dynamo, Riak), or CRDTs that merge automatically (counters, sets). Examples: Cassandra, Riak, Dynamo, DNS, many caches, shopping carts. Use for: carts, feeds, likes, session presence, anything where "a little stale" beats "down".

**It is often per-operation, not per-database.** Cassandra with `QUORUM` reads and writes behaves CP-ish; with `ONE` it is AP. DynamoDB offers eventually consistent reads (AP flavour) and strongly consistent reads (which can fail if the leader is unreachable). See [quorum](/chapters/quorum).

## What CAP does not say

CAP is often misused. Common misreadings:

1. **"Pick two out of three".** You only give up one of C or A *during a partition*. The rest of the time you can have both.
2. **"MongoDB is CP, Cassandra is AP" as a permanent label.** Behaviour depends on configuration (write concern, read concern, consistency level) and on version. Treat labels as defaults and say which settings you mean.
3. **It's about latency.** CAP says nothing about latency; PACELC covers that.
4. **It covers all consistency models.** CAP's C is only linearizability. Weaker models (causal, read-your-writes, eventual) are all compatible with availability under partitions: the "consistency spectrum".
5. **Availability means 99.99% uptime.** CAP's A means *every non-failing node* answers. Real uptime ([SLOs and SLAs](/chapters/slos-slas-alerting)) is a different thing.
6. **Partitions are rare, so ignore CAP.** Partitions plus slow nodes and long GC pauses are frequent enough, and you design for the behaviour when they occur.
7. **Single-node databases are "CA".** They have no distribution problem to speak of, but also no fault tolerance. Add a replica and you must choose.

## PACELC: the normal-operation trade-off

Daniel Abadi observed that even without a partition, replication forces a choice, between **latency** and **consistency**. To return the latest data, a read or write must coordinate with other replicas (wait for acknowledgements), which costs a round trip, perhaps cross-region (tens to hundreds of milliseconds).

> If **P**artition: **A** or **C**. **E**lse: **L**atency or **C**onsistency.

| System | During a partition (PAC) | Normal operation (ELC) | Notes |
|--------|--------------------------|------------------------|-------|
| Dynamo, Cassandra, Riak (defaults) | PA | EL | Available and fast, eventual consistency |
| MongoDB (default config) | PC | EC | Single primary, reads from primary are consistent |
| PNUTS (Yahoo) | PC | EL | Consistent during partition, low latency otherwise |
| Spanner, VoltDB, HBase | PC | EC | Pay latency (synchronous replication, commit wait) for consistency |

These classifications are simplifications of default behaviour, and they change with settings. The value of PACELC is the framing: *the consistency level is a latency dial*.

## Designing with CAP in mind

1. **Decide per feature, not per system.** Payments and inventory decrement need C. A "likes" counter and the activity feed do not. Mixed architectures are normal.
2. **Make the failure mode explicit.** What does the user see when the minority side cannot serve? An error, a read-only mode, a banner, queued writes?
3. **Design for reconciliation in AP paths.** Choose merge semantics up front: commutative operations (increment, add-to-set) merge cleanly; overwriting a field needs a rule. Make writes [idempotent](/chapters/idempotency).
4. **Compensate when you give up C.** Business-level repair: overbooking with apology/refund, [saga pattern](/chapters/saga-pattern) compensations, reconciliation jobs, [transactional outbox](/chapters/transactional-outbox) for dependable propagation.
5. **Use the stronger tool only where needed.** Keep a small CP core (a lock service, a ledger, leader election) and let the rest be AP and cache-friendly.
6. **Test partitions.** Tools like Jepsen inject partitions and check claimed guarantees; chaos testing in staging reveals the real behaviour ([fault tolerance and failover](/chapters/fault-tolerance-failover)).

A tiny illustration of an AP write path with last-write-wins and why it can lose data:

```js
// Each replica stores { value, ts }. Merge = keep the higher timestamp.
const merge = (a, b) => (a.ts >= b.ts ? a : b);

const replicaA = { value: "cart: [shoes]", ts: 1000 };       // written during partition on side A
const replicaB = { value: "cart: [hat]",   ts: 1001 };       // written during partition on side B
console.log(merge(replicaA, replicaB)); // keeps [hat], silently drops [shoes]
// Better for a cart: model it as a set and take the UNION of both sides (a CRDT-style merge).
```

Wall-clock timestamps also suffer clock skew between machines, so LWW can discard the "newer" write. Hybrid logical clocks or version vectors avoid that.

## Real-world examples

- **Amazon's shopping cart (Dynamo)**: the original motivating AP design. "Add to cart" must always succeed, even in a partition; conflicting carts are merged (union), accepting that a deleted item may occasionally reappear.
- **etcd/ZooKeeper behind Kubernetes and Kafka**: CP stores that hold cluster state. During a partition the minority side cannot make progress, which is what you want from a lock service or controller election.
- **Google Spanner**: presents itself as CP with very high availability in practice, because Google's private network makes partitions rare and handles them with Paxos groups across zones. Eric Brewer's "Spanner, TrueTime and the CAP Theorem" explains that it is technically CP but effectively "CA" because of operational availability above five nines. It still pays commit latency for strong consistency (PACELC: PC/EC).
- **DNS**: AP by design. Records are cached and replicated with TTLs, so answers may be stale but resolution almost always works.
- **Banking**: the ATM in a partitioned branch may dispense up to a limit offline (availability), then reconcile and apply overdraft fees if the balance was exceeded. A business-level compensation for giving up C.
- **Payment idempotency and double-booking**: ticket booking systems pick consistency for the seat inventory (CP-like, a single primary or lock) even if it means "try again" errors under stress.

## Trade-offs

- **Consistency vs availability under partition**: the headline trade-off. CP returns errors; AP returns possibly stale data and later conflicts.
- **Consistency vs latency in normal operation** (PACELC): synchronous cross-replica coordination is slower; asynchronous replication is faster but may lose recent writes on failover.
- **Complexity vs correctness**: AP needs conflict resolution in application logic; CP needs quorum configuration and graceful error handling.
- **Single region vs multi-region**: strong consistency across regions costs a WAN round trip on writes ([multi-region deployment](/chapters/multi-region-deployment)).
- **Operational reality**: a well-run CP system on a reliable network can be available enough for most business needs; do not choose AP just because it sounds scalable if you cannot tolerate the anomalies.

## Common pitfalls

1. **Saying "CA system"** for a distributed database. In an interview this signals you missed that partitions are unavoidable.
2. **Calling a system CP or AP without qualifiers.** State the configuration and operation (read vs write).
3. **Confusing ACID's C with CAP's C.**
4. **Ignoring partial failures** (slow nodes, asymmetric partitions where A sees B but B does not see A): these are murkier than clean splits.
5. **Using last-write-wins everywhere** and discovering silent data loss.
6. **Assuming async replication is consistent.** After a primary fails, un-replicated writes are lost or replicas diverge.
7. **Treating timeouts as failures.** A timeout means "unknown": the write may have happened ([idempotency](/chapters/idempotency)).
8. **No client behaviour defined for the CP error path**: the user sees a raw 500 instead of a graceful message ([graceful degradation](/chapters/graceful-degradation)).

## Interview questions

**1. State the CAP theorem.**
In the presence of a network partition, a distributed data store can provide either linearizable consistency or availability for requests on all non-failed nodes, but not both. Since partitions are unavoidable, you choose C or A when they occur.

**2. Why can't you have all three?**
Take two replicas separated by a partition. A write lands on one. A read from the other either returns stale data (breaking C) or must wait or fail (breaking A). Partition tolerance means you cannot assume the partition away.

**3. Is a "CA" distributed system possible?**
Not in a meaningful way. Without P tolerance, a partition breaks the system's guarantees. A single-node database is "CA" only because it is not distributed.

**4. Give examples of CP and AP systems and when to use each.**
CP: etcd, ZooKeeper, HBase, Spanner: coordination, locks, ledgers. AP: Cassandra, Dynamo, Riak, DNS: carts, feeds, telemetry. State that many support tunable consistency.

**5. How does the ACID "C" differ from the CAP "C"?**
ACID consistency means a transaction moves the database between states satisfying its integrity constraints. CAP consistency is linearizability across replicas: single-copy behaviour. See [ACID transactions](/chapters/acid-transactions) and [isolation levels](/chapters/isolation-levels).

**6. What is PACELC?**
Partition: Availability or Consistency; Else: Latency or Consistency. It captures that even without failures, stronger consistency costs latency.

**7. How do AP systems resolve conflicts?**
Last-write-wins (simple, loses data), version vectors with application-level merge, CRDTs (automatic convergence for suitable data types), read repair and anti-entropy to propagate fixes. Quorums reduce but do not remove conflicts.

**8. How would you design a booking system with respect to CAP?**
Inventory (seat count) needs consistency: one authoritative store or consensus-backed lock, accept errors during partitions. Browsing, search and recommendations can be AP with caches. Use [optimistic or pessimistic locking](/chapters/optimistic-vs-pessimistic-locking) and a [saga](/chapters/saga-pattern) for the cross-service flow.

**9. Can a system change its CAP behaviour at runtime?**
Yes, per request. Cassandra's consistency levels, DynamoDB's strongly consistent reads, and MongoDB's read and write concerns let clients choose C or availability/latency per operation.

**10. During a partition in a Raft cluster of 5, what happens?**
A 3-node side can elect a leader and commit; the 2-node side cannot reach a majority, so it cannot commit writes and linearizable reads fail or time out. That is CP behaviour, and after healing the minority catches up from the leader's log.

## Further reading

- Gilbert and Lynch, *Brewer's Conjecture and the Feasibility of Consistent, Available, Partition-Tolerant Web Services* (2002).
- Eric Brewer, *CAP Twelve Years Later: How the Rules Have Changed* (IEEE Computer, 2012).
- Daniel Abadi, *Consistency Tradeoffs in Modern Distributed Database System Design* (PACELC, 2012).
- Martin Kleppmann, *Please stop calling databases CP or AP* (blog), and *DDIA* chapters 5, 7 and 9.
- Related chapters: [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency), [quorum](/chapters/quorum), [leader election and consensus](/chapters/leader-election-consensus), [replication](/chapters/replication).

## Hands-on practice

You will run a three-node key-value store as three Node processes on different ports, cut one node off from the others, and watch what the store does in two modes: CP (refuse writes it cannot replicate to a majority) and AP (accept the write locally and reconcile later). This exercises the core choice in the CAP theorem: during a partition you give up either consistency or availability.

### Setup

- Node.js 24, no dependencies. Create a folder `cap-lab` with one file `node.js`.
- Start nodes with `PORT=3001 PEERS=3002,3003 MODE=cp node node.js`, and likewise for 3002 and 3003.

### Steps

1. Each node keeps a `Map` of `key -> { value, version }` and exposes `PUT /kv/:key`, `GET /kv/:key` using `node:http`.
2. On `PUT`, the node replicates to each peer with `fetch` (use `AbortSignal.timeout(300)` as the signal) and counts acknowledgements.
3. Add a `POST /partition` endpoint that takes a list of blocked peer ports; replication and reads to those ports are skipped (simulated network cut).
4. In `MODE=cp`, a write succeeds only if acks (including self) reach a majority (2 of 3); otherwise return `503`. Reads on a minority node also return `503`.
5. In `MODE=ap`, always accept the write locally, return `200`, and queue the failed replications for retry.
6. Partition node 3001 from the other two. Write `x=1` to 3001 and `x=2` to 3002, then read `x` from all three nodes, in both modes.
7. Heal the partition (`POST /partition` with an empty list) and, in AP mode, resolve the conflict with last-writer-wins on `version`. Note which write is lost.

### Done when

- [ ] In CP mode the isolated node returns `503` for writes and reads, while the majority side keeps serving.
- [ ] In AP mode both sides accept writes and a read from 3001 returns a different value from 3002 during the partition.
- [ ] After healing, all three nodes converge on one value in AP mode.
- [ ] You can say in one sentence which letter of CAP each mode sacrificed.

### Stretch

- Replace last-writer-wins with a version vector that detects the conflict and returns both siblings.
- Add a `MODE=ap` read option `?quorum=1` that makes reads consult a majority.
