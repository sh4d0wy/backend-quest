---
title: Quorum (R + W > N)
slug: quorum
category: distributed-systems
order: 10
must: false
xp: 10
summary: How replicated stores tune consistency and availability with read and write quorums, and why R + W > N makes reads overlap the latest write.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **quorum** is the minimum number of replicas that must take part in an operation for it to count. With **N** replicas, a write waits for **W** acknowledgements and a read queries **R** replicas.
- If **R + W > N**, every read set overlaps every write set in at least one replica, so a read sees the most recent successful write (given sane conflict resolution). This is **quorum consistency**.
- Typical: N=3, W=2, R=2 (balanced, tolerates 1 node down). N=3, W=3, R=1 (fast reads, writes need all nodes). N=3, W=1, R=3 (fast writes, slow reads). W=1, R=1 gives **eventual consistency** and best latency.
- Majority quorum (`floor(N/2)+1`) is also what [Raft/Paxos](/chapters/leader-election-consensus) use. Dynamo-style stores (Cassandra, Riak, DynamoDB internals, Voldemort) use *tunable* quorums.
- **R + W > N is not linearizability.** Sloppy quorums, concurrent writes, clock-based last-write-wins and failed partial writes all break the clean story.

## The idea

With replication ([leader-follower](/chapters/replication) or leaderless), the same data lives on N nodes. Waiting for *all* replicas on every write makes the system unavailable when one node is down; waiting for *one* risks reading stale data. A quorum is the middle path: wait for *enough* replicas that any two operations must share a node.

**Overlap argument.** Write touches W of N nodes, read touches R of N. If R + W > N, the sets cannot be disjoint (pigeonhole), so at least one node in the read set holds the latest write. The coordinator compares versions (timestamps, vector clocks) and returns the newest.

```mermaid
flowchart LR
    subgraph Replicas[N = 3 replicas]
        A[Node A: v2]
        B[Node B: v2]
        C[Node C: v1 stale]
    end
    W[Write v2, W = 2] --> A
    W --> B
    R[Read, R = 2] --> B
    R --> C
    R --> Res[Newest wins: v2]
```
*Figure: the write reached A and B, the read asked B and C. Node B is in both sets, so the read returns v2 even though C is stale.*

## Choosing R and W

| N | W | R | R+W>N | Behaviour |
|---|---|---|-------|-----------|
| 3 | 2 | 2 | yes | Balanced. Survives 1 node down for both reads and writes. |
| 3 | 3 | 1 | yes | Fast reads; any node down blocks writes. |
| 3 | 1 | 3 | yes | Fast writes; any node down blocks reads. |
| 3 | 1 | 1 | no | Fastest and most available; reads may be stale (eventual consistency). |
| 5 | 3 | 3 | yes | Survives 2 nodes down. |
| 5 | 1 | 1 | no | Eventual. |

- **Availability:** writes survive `N - W` failures; reads survive `N - R` failures.
- **Latency:** the operation takes as long as the W-th (or R-th) fastest replica, so a larger quorum is dominated by slow nodes (tail latency).
- Cassandra names: `ONE`, `TWO`, `QUORUM` (majority), `LOCAL_QUORUM` (majority in the local data centre, avoids cross-region latency), `EACH_QUORUM`, `ALL`. Reading and writing at `QUORUM` gives R+W>N.
- DynamoDB: a default read is eventually consistent; `ConsistentRead=true` reads from the leader (which holds the latest committed write).

## How a write and read actually run

```mermaid
sequenceDiagram
    autonumber
    participant Cl as Client
    participant Co as Coordinator
    participant A as Replica A
    participant B as Replica B
    participant C as Replica C
    Cl->>Co: write k=v2 (W=2)
    par send to all N
        Co->>A: write
        Co->>B: write
        Co->>C: write (slow or down)
    end
    A-->>Co: ack
    B-->>Co: ack
    Note over Co: 2 acks = W, success returned
    Co-->>Cl: OK
    Note over C: gets the write later (hinted handoff or repair)
```
*Figure: the coordinator sends the write to all replicas but only waits for W acks.*

Writes are sent to **all N** replicas; the quorum only governs how many acks to wait for. The remaining replicas catch up via:

- **Read repair:** when a read sees diverging versions, the coordinator writes the newest back to stale replicas.
- **Hinted handoff:** a coordinator stores writes meant for a down node and replays them when it returns.
- **Anti-entropy:** background comparison of replicas using **Merkle trees** to find and fix differences.

```js
// Quorum read with version comparison and read repair (simplified)
async function quorumRead(replicas, key, R) {
  const results = await settleFirst(replicas.map((r) => r.get(key)), R); // first R successes
  const newest = results.reduce((a, b) => (b.version > a.version ? b : a));
  for (const [i, res] of results.entries()) {
    if (res.version < newest.version) replicas[i].put(key, newest); // read repair
  }
  return newest.value;
}
```
(`settleFirst` resolves once R promises have succeeded.)

## Why R + W > N is not the whole story

1. **Sloppy quorums and hinted handoff.** If the "home" nodes are unreachable, the write is accepted by other nodes temporarily. W acks were collected but not on the N replicas a reader will query, so overlap is **not guaranteed** until handoff completes. Cassandra and Dynamo prefer availability this way.
2. **Concurrent writes.** Two clients write the same key at once to different replicas. Which wins? Last-write-wins by timestamp can silently drop a write when clocks skew; vector clocks keep siblings for the application to merge; CRDTs merge automatically.
3. **Partial write failures.** A write that reached only 1 of 3 replicas and reported failure to the client can still be read (and then propagated by read repair) later. The "failed" write may appear.
4. **Read-then-write races** and no atomic compare-and-set at plain quorum level; Cassandra needs lightweight transactions (Paxos) for that.
5. **Clock dependence.** LWW with wall clocks inherits skew problems ([see unique ID generation](/chapters/unique-id-generation)).
6. **Quorum reads can be non-linearizable** even when overlapping: a reader might see the new value from one replica, then a later reader sees the old value from a different quorum if the first write was still propagating. Linearizability needs read repair before returning or a consensus protocol.

In consistency-model terms ([strong vs eventual consistency](/chapters/strong-vs-eventual-consistency)): a strict quorum gives something close to, but not exactly, strong consistency. For true linearizability use a single leader or Raft/Paxos.

## Quorum in consensus and elsewhere

- **Majority quorum** in Raft/Paxos/ZooKeeper: `floor(N/2)+1` for both reads and writes (and elections). Any two majorities intersect, so there can never be two leaders in the same term. 5 nodes: majority 3, tolerate 2 failures.
- **Flexible Paxos**: only the election quorum and replication quorum must intersect, not each with itself, allowing small write quorums with large election quorums.
- **Kafka**: `acks=all` plus `min.insync.replicas` form a quorum-like write guarantee over the in-sync replica set (see [Kafka basics](/chapters/message-queues-kafka-basics)).
- **MongoDB**: `w: "majority"` and `readConcern: "majority"`.
- **Witness / tie-breaker nodes**: a lightweight vote-only node so an even number of data centres can still form majorities.
- **Weighted quorums**: give more votes to reliable nodes.

During a [network partition](/chapters/cap-theorem), the side with a quorum keeps working; the minority side must refuse (CP) or accept sloppy writes (AP).

## Real-world examples

- **Cassandra**: per-query consistency level; `LOCAL_QUORUM` for both reads and writes is the common production default for multi-DC deployments.
- **DynamoDB (paper and service)**: N=3 across availability zones, writes need 2 acks.
- **Riak / Voldemort**: configurable N, R, W per bucket.
- **etcd / ZooKeeper / Consul**: majority quorums for the whole cluster.
- **Amazon Aurora**: 6 copies across 3 AZs, write quorum 4, read quorum 3 (4+3 > 6), which tolerates a full AZ loss for reads plus one more node, and an AZ loss for writes.

## Trade-offs

| Choose larger R/W | Choose smaller R/W |
|-------------------|--------------------|
| Stronger consistency | Lower latency |
| Better durability (more copies before ack) | Higher availability under failures |
| Slower, tail-latency sensitive | Stale reads, lost updates on LWW |

Tune per operation: ledger writes at `QUORUM`, like counters or "recently viewed" at `ONE`.

## Common pitfalls

1. Assuming R + W > N means linearizable.
2. Forgetting sloppy quorums (hinted handoff) weaken the guarantee.
3. Using wall-clock LWW with skewed machines, silently dropping writes.
4. Even N: N=4 majority is 3, same fault tolerance as N=3.
5. Mixing consistency levels across clients (writer at `ONE`, reader at `ONE`) and then being surprised by staleness.
6. Ignoring tail latency: a QUORUM across regions inherits cross-region RTT; use `LOCAL_QUORUM`.
7. Never running repairs (anti-entropy), so deleted data resurrects (tombstones expiring before a lagging replica sees them).

## Interview questions

**1. What does R + W > N guarantee?**
That the set of replicas read overlaps the set that acknowledged the latest write, so at least one has the newest version. It does not by itself give linearizability.

**2. Pick N, R, W for a read-heavy workload that must tolerate one node failure.**
N=3, W=2, R=1 gives R+W=3, not >3. So R=2 with W=2, or W=3, R=1 (writes then fail if any node is down). For read-heavy tolerant of one failure with strong overlap: N=3, W=2, R=2, or accept eventual consistency with R=1, W=2, relying on repair.

**3. How many failures can N=5, W=3, R=3 tolerate?**
Two, for both reads and writes (`N - W = 2`).

**4. What is a sloppy quorum?**
A write quorum collected from any W reachable nodes rather than the key's designated replicas, with hinted handoff later. Higher availability, weaker consistency.

**5. Explain read repair and anti-entropy.**
Read repair fixes stale replicas discovered during a read; anti-entropy uses Merkle trees to compare and sync replicas in the background.

**6. How does a quorum relate to Raft?**
Raft uses majority quorums: commit needs a majority of replicas, and election needs a majority of votes. Majorities overlap, so committed entries survive elections.

**7. Why could a failed write still show up later?**
It may have reached fewer than W replicas; the coordinator returns an error, but those replicas keep it, and a read touching them can return and propagate it.

**8. How does Aurora pick 6 copies with write 4 and read 3?**
So that W + R > N (7 > 6) and W > N/2 (4 > 3), meaning two writes also overlap and cannot both succeed on disjoint sets.

## Further reading

- DeCandia et al., "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 5 "Leaderless Replication".
- Apache Cassandra docs: consistency levels, read repair, hinted handoff.
- Howard et al., "Flexible Paxos: Quorum intersection revisited".
- Verbitski et al., "Amazon Aurora: Design Considerations for High Throughput Cloud-Native Relational Databases".

## Hands-on practice

You will build a five-replica in-process key-value store with configurable `N`, `W` and `R`, inject replica failures, and check when reads see the latest write. This exercises the quorum rule: when `R + W > N` read and write sets overlap, otherwise stale reads are possible.

### Setup

- Node.js 24, no dependencies. Files: `replicas.js` and `quorum.test.js` (run with `node --test`).

### Steps

1. Model a replica as `{ id, up: true, data: new Map() }` where each value is `{ value, version }`.
2. Write `write(key, value, W)`: pick a new version (a global counter), send to all `up` replicas, but only wait for the first `W` to be chosen as acknowledgers (pick them at random to emulate the others being slow). Fail if fewer than `W` are up.
3. Write `read(key, R)`: query `R` random `up` replicas and return the value with the highest version. Fail if fewer than `R` are up.
4. Add `readRepair` as an option: after a read, write the newest value back to the stale replicas that responded.
5. Run 10,000 write-then-read pairs with `N=5` for `(W,R)` in `(1,1)`, `(3,3)`, `(2,2)`, `(5,1)`, `(1,5)`, and count how often the read returns the latest version.
6. Kill replicas one at a time with `(W,R) = (3,3)` and find the point where reads or writes start failing.

### Done when

- [ ] Configurations with `R + W > 5` never return a stale value in your simulation.
- [ ] `(1,1)` and `(2,2)` produce measurable stale reads; you have the percentages.
- [ ] With `(3,3)` the system tolerates two down replicas, and fails on the third.
- [ ] Turning on read repair reduces stale reads for `(2,2)` over repeated reads.

### Stretch

- Add sloppy quorum: when replicas are down, write to substitute replicas and show that the overlap guarantee is lost.
- Compare latency by modelling each replica with a random delay and waiting for the `W`th fastest.
