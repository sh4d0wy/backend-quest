---
title: Design Distributed Key-Value Store
slug: design-key-value-store
category: system-design
order: 15
must: false
xp: 10
summary: "Design a Dynamo-style distributed key-value store: partitioning, replication, tunable consistency, failure handling and the storage engine."
readingMinutes: 16
exercises: []
---

## TL;DR

- A key-value store exposes `put(key, value)` and `get(key)` and scales horizontally by **partitioning** keys across nodes (consistent hashing) and **replicating** each key to N nodes.
- You cannot have everything. Per the [CAP theorem](/chapters/cap-theorem), when the network partitions you choose between consistency and availability. **Dynamo-style** stores (Cassandra, Riak, DynamoDB's ancestor) choose **availability** with **tunable consistency**: with N replicas, read quorum R and write quorum W, `R + W > N` gives overlap between reads and the latest write.
- Failure handling is the design: **sloppy quorum and hinted handoff** for temporary failures, **read repair and Merkle-tree anti-entropy** for permanent divergence, **gossip** for membership and failure detection, **vector clocks** (or last-write-wins) for conflicts.
- Each node's storage engine is typically an **LSM tree**: write-ahead log, memtable, immutable SSTables, compaction ([B-tree vs LSM](/chapters/btree-vs-lsm-storage)).
- The alternative branch: a **CP, leader-based** store (etcd, ZooKeeper, Spanner) uses consensus ([Leader Election and Consensus](/chapters/leader-election-consensus)) per partition and trades availability for linearizability.

## 1. Requirements

Clarify what kind of store: a cache, a system of record, or a coordination store? Assume a **general-purpose, highly available, durable** store (Dynamo-like) used by many services.

**Functional**
- `put(key, value)`, `get(key)`, `delete(key)`. Small values (up to ~10s of KB per item).
- Optionally range scans (that pushes you to ordered partitioning, a different design; assume not).

**Non-functional**
- **High availability**: writes succeed even during node failures and partitions.
- **Horizontal scalability**: add nodes to increase capacity and throughput, with minimal data movement.
- **Low latency**: single-digit ms at p50, tens of ms at p99.
- **Tunable consistency**: let callers trade latency for stronger reads.
- **Durable**: a successful write survives node loss.
- **Automatic** membership, failure detection and recovery (no manual operations on node loss).

## 2. Estimates

Say 100 TB of data, 1 million operations/s peak, 1 KB average value, replication factor N=3.

- Physical storage: 100 TB x 3 = 300 TB. At about 4 TB of usable data per node (leaving headroom for compaction, which needs temporary extra space), about **75-100 nodes**.
- Throughput: 1 M ops/s over 100 nodes = 10,000 ops/s per node, comfortable for SSD-backed LSM nodes. Write amplification from compaction is a bigger limit than raw IOPS (see [B-tree vs LSM](/chapters/btree-vs-lsm-storage)).
- Network: 1 M x 1 KB = 1 GB/s client traffic, multiplied by about 3 for replica writes. Estimation method: [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

Frame the whole discussion with the [System Design Interview Framework](/chapters/system-design-interview-framework).

## 3. API

```
put(key, value, context?)  -> ack | error      // context carries version info (e.g. vector clock) from a prior get
get(key)                   -> (values[], context) // may return several conflicting versions
delete(key)                -> ack                 // implemented as a tombstone write
```

Optional per-request knobs: `consistency = ONE | QUORUM | ALL` (Cassandra style), or a boolean "strongly consistent read" (DynamoDB style). The `context` for conflict resolution is returned from `get` and passed back into `put`, as in the original Dynamo paper.

## 4. Data model

The model is trivial: `key -> opaque bytes + metadata (version, timestamp, tombstone flag)`. The key is hashed to a position on a ring; the value is never interpreted. That is the point: it removes joins and secondary structure, so that data can be spread arbitrarily (compare [SQL vs NoSQL](/chapters/sql-vs-nosql)). Items needing a secondary index or a multi-key transaction belong in a different system, or require extra layers.

## 5. High-level design

```mermaid
flowchart TB
    C[Client] --> Coord[Any node acts as coordinator]
    subgraph Ring[Hash ring, N=3 replicas]
      direction LR
      A((Node A))
      B((Node B))
      D((Node D))
      E((Node E))
    end
    Coord --> A
    Coord --> B
    Coord --> D
    A <-. gossip .-> B
    B <-. gossip .-> D
    D <-. gossip .-> E
    E <-. gossip .-> A
```
*Figure: every node is equal (no leader). A client request reaches a coordinator, which forwards it to the key's N replica nodes on the ring; nodes learn cluster state via gossip.*

Key properties:

- **Symmetric**: any node can coordinate any request; no master to fail or bottleneck.
- **Partitioning**: hash(key) places the key on the ring; its first N distinct nodes clockwise form its **preference list** ([Consistent Hashing](/chapters/consistent-hashing)). Each physical node owns many **virtual nodes** (tokens), spreading load evenly and letting a new node take small slices from many neighbors.
- **Replication**: each key is stored on N replicas, ideally in different racks and availability zones ([Replication](/chapters/replication)).

## 6. Deep dives

### 6.1 Quorums and tunable consistency

With N replicas, a write is acknowledged once **W** replicas confirm; a read consults **R** replicas and returns the newest. If **R + W > N**, any read set overlaps any acknowledged write set in at least one node, so the read sees the latest write (absent concurrent writes and failures during the operation). See [Quorum](/chapters/quorum).

| N | W | R | Behavior |
|---|---|---|---|
| 3 | 2 | 2 | Balanced; tolerates 1 node down for both reads and writes |
| 3 | 3 | 1 | Fast reads, writes need all replicas; read-heavy workloads |
| 3 | 1 | 3 | Fast writes, slow reads; write-heavy, risk of data loss if the single acker dies |
| 3 | 1 | 1 | Fastest, no guarantee, eventual consistency only |

Note what a quorum is **not**: it is not linearizability. Edge cases (sloppy quorums, concurrent writes, a write that failed on some replicas but is later read) allow stale or odd results. See [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency).

```mermaid
sequenceDiagram
    participant C as Client
    participant Co as Coordinator
    participant R1 as Replica 1
    participant R2 as Replica 2
    participant R3 as Replica 3
    C->>Co: put(k, v)
    par send to all N
      Co->>R1: write(k, v, version)
      Co->>R2: write(k, v, version)
      Co->>R3: write(k, v, version)
    end
    R1-->>Co: ack
    R2-->>Co: ack
    Note over Co: W=2 reached
    Co-->>C: success
    R3-->>Co: ack (late, or hint stored if down)
```
*Figure: a write goes to all N replicas but returns after W acks; the slow or failed third replica catches up later.*

### 6.2 Handling temporary failures: sloppy quorum and hinted handoff

If a replica in the preference list is down, a strict quorum would fail writes. Dynamo instead writes to the **next healthy node on the ring** (a "sloppy quorum") along with a **hint** naming the intended owner. When the owner returns, the stand-in hands the data back. This maximizes write availability, at the cost of weaker guarantees (a `R + W > N` read may miss data that is parked on a stand-in node).

### 6.3 Conflicts: vector clocks vs last-write-wins

In an AP system two clients can write the same key on different sides of a partition. Options:

- **Last-write-wins (LWW)** by timestamp: simple, but clocks skew and concurrent writes are silently dropped. Cassandra uses it per cell.
- **Vector clocks**: each version carries a map `node -> counter`. Version A *descends from* B if all of A's counters are >= B's; otherwise they are *concurrent* (siblings), and the store returns both for the application to merge (Dynamo's shopping cart merges by union). Cost: clock growth (truncate old entries) and client complexity.
- **CRDTs**: data types that merge deterministically (counters, sets), removing the need for application merge logic (Riak data types).

```js
// Compare two vector clocks: returns "before", "after", "equal" or "concurrent".
function compare(a, b) {
  let aLess = false, bLess = false;
  for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[n] || 0, y = b[n] || 0;
    if (x < y) aLess = true;
    if (x > y) bLess = true;
  }
  if (aLess && bLess) return "concurrent";
  if (aLess) return "before";
  if (bLess) return "after";
  return "equal";
}
console.log(compare({ A: 2, B: 1 }, { A: 2, B: 2 })); // before
console.log(compare({ A: 2 }, { B: 1 }));             // concurrent
```

### 6.4 Repairing divergence

- **Read repair**: when a read gets differing versions from replicas, the coordinator returns the newest and asynchronously writes it to stale replicas.
- **Anti-entropy with Merkle trees**: each replica keeps a hash tree over its key ranges. Two replicas compare root hashes, descend only into differing subtrees, and so transfer just the differing keys, avoiding a full data comparison. Run in the background to repair data nobody has read.
- **Tombstones** for deletes: a delete is a write of a marker, kept long enough (for example Cassandra's `gc_grace_seconds`, 10 days) for all replicas to learn about it; otherwise a replica that missed the delete would resurrect the value.

### 6.5 Membership and failure detection

Nodes **gossip** their view of the ring and each other's liveness every second or so with a few random peers, so information spreads in O(log N) rounds with no central registry. A **phi-accrual failure detector** (Cassandra, Akka) gives a suspicion level rather than a binary verdict, adapting to network jitter. Distinguish a *temporary* failure (hinted handoff, no rebalance) from a *permanent* one (operator or policy removes the node and data is re-replicated). Compare the coordination-service approach in [Service Discovery](/chapters/service-discovery).

### 6.6 The storage engine on each node

A write path optimized for sequential I/O:

```mermaid
flowchart LR
    W[Write] --> WAL[(Commit log / WAL<br/>append, fsync)]
    W --> Mem[Memtable<br/>sorted, in memory]
    Mem -- full --> Flush[Flush]
    Flush --> SS1[(SSTable L0)]
    SS1 --> Comp[Compaction<br/>merge, drop tombstones]
    Comp --> SS2[(SSTable L1..Ln)]
    R[Read] --> Mem
    R --> BF{Bloom filter per SSTable}
    BF --> SS1
    BF --> SS2
```
*Figure: LSM write path (log, memtable, flush, compaction) and read path (memtable, then SSTables guarded by Bloom filters).*

- Writes append to a **commit log** (durability) and insert into the in-memory **memtable**.
- When full, the memtable flushes to an immutable sorted file (**SSTable**). Background **compaction** merges files, removes overwritten values and expired tombstones.
- Reads check the memtable, then SSTables newest first; a **Bloom filter** per SSTable skips files that cannot contain the key. Cost: read and write amplification and compaction I/O spikes. Detailed in [B-tree vs LSM](/chapters/btree-vs-lsm-storage).

### 6.7 The CP alternative

If the requirement is "never return stale data" (configuration, locks, leader state), partition the keyspace into ranges and run a **consensus group (Raft or Paxos) per range**. Writes go through the range leader and commit on a majority; reads go through the leader (or leased reads). This is etcd, Consul, TiKV, CockroachDB and Spanner. Under a partition the minority side cannot write. Contrast with the AP design above; this is the central trade-off in [CAP Theorem](/chapters/cap-theorem).

## 7. Scaling and bottlenecks

- **Adding capacity**: a new node takes virtual-node tokens from neighbors and streams only those ranges; rate-limit the streaming so it does not starve live traffic.
- **Hot keys**: a single celebrity key lives on N replicas only. Mitigate with client-side or edge caching, key splitting (`key#0..key#9`) for counters, or adaptive load splitting ([Hot Keys](/chapters/hot-keys)).
- **Compaction and GC pauses** cause latency tail spikes. Hedged or speculative reads (send a second request after the p95 time) reduce the tail.
- **Cross-datacenter**: use local quorum (`LOCAL_QUORUM`) for reads and writes and replicate asynchronously across regions ([Multi-Region Deployment](/chapters/multi-region-deployment)).
- **Unique IDs/versions** across coordinators need care; see [Unique ID Generation](/chapters/unique-id-generation) for approaches such as hybrid logical clocks.

## Real-world examples

- **Amazon Dynamo** (2007 paper): the origin of this design for the shopping cart; **DynamoDB** is a separate, managed successor with a different internal architecture.
- **Apache Cassandra** and **ScyllaDB**: consistent hashing, vnodes, gossip, tunable consistency, LSM storage.
- **Riak**: vector clocks and CRDTs.
- **etcd** (Raft) and **ZooKeeper** (Zab): CP stores for coordination metadata.
- **Redis Cluster**: 16,384 hash slots mapped to nodes, asynchronous replication (so not strongly consistent).

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Consistency model | AP with tunable quorums: always writable, may serve stale or conflicting data | CP with consensus: linearizable, unavailable on the minority side of a partition |
| Conflict resolution | LWW: simple, can lose writes | Vector clocks / CRDTs: no silent loss, more complexity |
| Quorum | `R+W>N`: stronger reads, higher latency | `R=W=1`: low latency, eventual only |
| Storage engine | LSM: high write throughput, compaction cost | B-tree: predictable reads, slower random writes |
| Partitioning | Hash: even spread, no range scans | Range: efficient scans, hotspot risk |
| Replication | Sync to all: durable, slow and fragile | Quorum or async: fast, risk of loss window |

## Common pitfalls

- Believing `R + W > N` means linearizable. It does not under sloppy quorums, concurrent writes, or partial write failures.
- Relying on wall-clock LWW with unsynchronized clocks, then losing "newer" writes.
- Deleting by simply removing data: without tombstones, repair brings it back.
- Putting all replicas in one rack or zone, so a single failure removes the quorum.
- Too few virtual nodes: uneven load and huge data movement on topology change.
- Choosing a KV store when you need transactions or ad hoc queries; see [ACID Transactions](/chapters/acid-transactions).
- Forgetting that re-replication after a node loss adds load exactly when the cluster is weakened.

## Interview questions

### Q: How does the store decide which nodes hold a key?

Hash the key onto a ring; walk clockwise to the first N distinct physical nodes (skipping vnodes of the same host or rack). That preference list is the replica set. Every node can compute it from its gossiped view of the ring, so there is no central lookup.

### Q: Explain R, W and N. How do you get strong-ish consistency and what does it cost?

N is the replica count, W the acks needed for a write, R the replicas read. `R + W > N` makes read and write sets intersect, so reads see the latest acknowledged write. Cost: latency is set by the slowest of the quorum, and availability drops if fewer than W (or R) replicas are reachable. It is still not linearizable in all cases.

### Q: What happens when a node is down during a write?

With a strict quorum the write still succeeds if W of the N replicas are up. With a sloppy quorum a stand-in node accepts the write with a hint; when the owner returns the hint is replayed. If the node never returns, anti-entropy and re-replication restore the replica count.

### Q: How do you detect and resolve conflicting writes?

Vector clocks detect concurrency (neither version dominates). Resolution is by the application (merge siblings), by a deterministic rule such as LWW, or by CRDTs. LWW risks dropping a legitimate write when clocks are skewed.

### Q: How do you detect that two replicas differ without comparing all data?

Merkle trees: compare root hashes; if different, descend the children that differ, until the differing key ranges are found. The data transferred is proportional to the differences, not the data size.

### Q: Why use an LSM tree for the node-local engine?

Writes become sequential appends (commit log plus memtable flush), giving very high write throughput on disks and SSDs. Reads cost more, mitigated by Bloom filters and compaction. Replication is already handling durability and a large write rate is the main workload.

### Q: How would the design change for strong consistency?

Use per-partition consensus (Raft). A leader orders writes; commit needs a majority; reads go via the leader or a lease. You lose availability on the minority side of a partition and pay extra round trips, but you gain linearizability and often transactions.

### Q: How do you add a node without downtime?

The node joins, takes token ranges (vnodes) from existing nodes, streams data for those ranges while the old owners still serve, then flips ownership via gossip. Throttle streaming; reads and writes continue throughout.

## Further reading

- DeCandia et al., "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007).
- Lakshman and Malik, "Cassandra: A Decentralized Structured Storage System" (2009).
- Chang et al., "Bigtable" (2006) for the SSTable and memtable model.
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 3, 5, 6, 9.
- Ongaro and Ousterhout, "In Search of an Understandable Consensus Algorithm" (Raft).
- Alex Xu, *System Design Interview*, chapter "Design a Key-Value Store".

## Hands-on practice

Build a small Dynamo-style key-value store core: a consistent-hash ring, N replicas per key, and quorum reads and writes with last-write-wins. It exercises partitioning, replication, and tunable consistency (R + W > N).

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `kv.mjs` with a `Node` class holding `Map<key,{value,ts}>` and an `up` flag you can toggle to simulate failure.
2. Build a ring: hash each node name with 64 virtual points using `node:crypto` (take the first 4 bytes as an unsigned int) and keep points sorted.
3. Implement `preferenceList(key, N=3)`: walk the ring clockwise and collect N distinct physical nodes.
4. Implement `put(key, value, W)` writing `{value, ts: Date.now()}` to all N replicas and succeeding when at least W acknowledge; `get(key, R)` reads from the replicas, requires R responses, and returns the highest `ts`.
5. Test with 5 nodes, N=3: set R=W=2, take down one replica, and confirm reads and writes still succeed; take down two and confirm they fail.
6. Test staleness: with R=1, W=1, write, take the written node down, bring up a stale replica, and show a stale read. Then show R=W=2 prevents it.

### Done when

- [ ] Keys spread across nodes within roughly 2x of each other (print the counts for 10000 keys).
- [ ] With one node down and R=W=2, operations succeed; with two down, they fail.
- [ ] You can reproduce a stale read with R=W=1 and show it disappears with R=W=2.
- [ ] You wrote down what hinted handoff and read repair would add.

### Stretch

- Implement read repair: after a quorum read, write the newest value to stale replicas.
- Replace timestamps with vector clocks and detect a concurrent write.
