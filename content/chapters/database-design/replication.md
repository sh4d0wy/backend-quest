---
title: Replication (Leader-Follower, Multi-Leader)
slug: replication
category: database-design
order: 5
must: true
xp: 20
summary: Keeping copies of data on several nodes for availability and read scale, and the consistency problems that replication lag, failover and multi-writer conflicts create.
readingMinutes: 24
exercises: []
---

## TL;DR

- **Replication** keeps copies of the same data on multiple nodes. It serves three goals: **high availability** (survive a node failure), **read scalability** (spread reads over copies) and **lower latency** (place copies near users). It does **not** increase write capacity (that is [sharding](/chapters/sharding-partitioning)) and it is **not a backup** (a bad `DELETE` replicates instantly).
- **Leader-follower** (primary-replica) is the default: all writes go to one leader, which streams its change log to followers. Followers serve reads. Simple and consistent, but followers lag.
- **Synchronous** replication waits for followers to confirm (no data loss on failover, higher latency, availability risk); **asynchronous** replication does not wait (fast, but a failover can lose recent writes). Many systems use **semi-synchronous**: wait for one follower.
- Asynchronous followers cause **replication lag** anomalies: reading your own writes fails, time seems to go backwards, causality breaks. Fix with read-your-writes routing, monotonic reads, or reading from the leader when it matters.
- **Multi-leader** (several writable nodes, common across regions) and **leaderless** (Dynamo-style quorum writes) improve write availability and latency but introduce **write conflicts** that must be resolved.
- **Failover** (detecting a dead leader and promoting a follower) is where most real incidents happen: split brain, lost writes, stale clients. See [Fault Tolerance & Failover](/chapters/fault-tolerance-failover).

## Why replicate

```mermaid
flowchart LR
    App[Application]
    App -- writes --> L[(Leader)]
    App -- reads --> F1[(Follower 1)]
    App -- reads --> F2[(Follower 2)]
    L -- replication stream --> F1
    L -- replication stream --> F2
    L -. replication stream .-> F3[(Follower in other region<br/>async, for DR and local reads)]
```
*Figure: single-leader replication. Writes funnel through one node; followers receive the same change stream and serve read traffic.*

Typical reasons:

- A read-heavy product (95% reads): add followers instead of a bigger leader.
- Survive hardware failure, an availability-zone outage, even a region outage.
- Run heavy analytics or backups on a follower without hurting production.
- Serve users in Europe from a European replica ([Multi-Region Deployment](/chapters/multi-region-deployment)).

## How the leader ships changes

Followers are brought up to date by consuming the leader's change log. The main methods:

| Method | What is shipped | Notes |
|--------|-----------------|-------|
| **Statement-based** | The SQL statements | Breaks with non-deterministic functions (`NOW()`, `RAND()`), auto-increment order, triggers. Mostly historical (older MySQL). |
| **Write-ahead log (WAL) shipping** | The low-level physical log of byte changes | Postgres streaming replication, Oracle. Exact copy, but tied to storage format/version, so hard for zero-downtime major upgrades. |
| **Logical / row-based** | Row-level changes (insert row X, update row Y) | MySQL binlog `ROW` format, Postgres logical replication. Decoupled from storage, allows partial replication, version differences, and feeds [CDC](/chapters/change-data-capture). |
| **Trigger-based** | Application-defined | Flexible, slow, rarely used now. |

A new follower is initialized from a **snapshot** of the leader taken at a known log position, then it **catches up** by replaying the log from that position.

## Synchronous vs asynchronous

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant S as Sync follower
    participant A as Async follower
    C->>L: write
    L->>L: append to local WAL
    par stream to followers
        L->>S: log record
        L->>A: log record
    end
    S-->>L: ack (flushed)
    Note over L: semi-sync: wait for ONE follower
    L-->>C: commit OK
    A-->>L: ack later (not awaited)
    Note over A: Async follower may lag by ms to seconds
```
*Figure: semi-synchronous replication. The commit waits for one durable copy, so the leader's loss cannot lose the acknowledged write.*

| Mode | Commit waits for | Durability on leader crash | Write latency | Availability |
|------|------------------|----------------------------|---------------|--------------|
| **Asynchronous** | Nothing | Acknowledged writes may be lost | Lowest | Leader keeps going if followers die |
| **Synchronous** | All followers | No loss | Highest; slowest follower sets pace | One dead follower can stall writes |
| **Semi-synchronous / quorum** | At least one (or N of M) | No loss if the promoted follower is the up-to-date one | Moderate | Tolerates the loss of the others |

Postgres exposes `synchronous_commit` and `synchronous_standby_names` (including `ANY 1 (s1, s2)` quorum syntax); MySQL has semi-sync plugin and Group Replication; Aurora replicates storage across AZs with a quorum of 4 of 6 copies; Raft-based systems such as CockroachDB or etcd are synchronous to a majority by construction ([Quorum](/chapters/quorum), [Leader Election & Consensus](/chapters/leader-election-consensus)).

## Replication lag and the anomalies it causes

With asynchronous followers the system is only **eventually consistent** with respect to reads from followers. Lag is usually milliseconds but can reach seconds or minutes under load, long-running queries on the follower or a big batch write.

### 1. Read-your-writes (read-after-write) violation

A user posts a comment (written to the leader), the page reloads and reads from a lagging follower: the comment is missing.

Mitigations:
- Read from the **leader** for data the user just modified (for a short window, e.g. 10 s after a write, or for their own profile).
- Track the **log position (LSN/GTID)** of the user's last write and only read from a follower that has applied at least that position (or wait for it).
- Sticky sessions to the leader after writes.

### 2. Monotonic reads violation

A user refreshes and hits a fresher follower, then a staler one, and sees data **disappear**. Fix: route each user (or session) consistently to the same follower (hash of user id).

### 3. Consistent prefix reads (causality)

Answer appears before the question because the two writes went to different partitions replicated independently. Fix: causally related writes go to the same partition, or use stronger ordering.

```js
// Sketch: read-your-writes with a "recent writer" window.
const RECENT_MS = 10_000;
const lastWriteAt = new Map(); // userId -> ts (in reality: a cookie or Redis key)

function poolFor(userId, isWrite) {
  if (isWrite) { lastWriteAt.set(userId, Date.now()); return leaderPool; }
  const t = lastWriteAt.get(userId);
  return t && Date.now() - t < RECENT_MS ? leaderPool : followerPool;
}
```

For the underlying models see [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency).

## Failover

When the leader dies, promote a follower:

1. **Detect** failure (heartbeat timeout; too short means false positives during GC pauses or network blips, too long means a long outage).
2. **Choose a new leader**: the most up-to-date follower (consensus election in Raft-based systems, an orchestrator such as Patroni, Orchestrator, or a managed service like RDS Multi-AZ).
3. **Reconfigure**: clients and other followers now write to and replicate from the new leader (via DNS, virtual IP, proxy such as PgBouncer/HAProxy/ProxySQL, or a service registry).

What goes wrong:

- **Lost writes:** with async replication the new leader may be missing the old leader's last transactions. If the old leader returns, its extra writes conflict; they are usually discarded, which can violate external expectations (an auto-increment id already handed out; a key reused in Redis).
- **Split brain:** two nodes both believe they are leader and accept writes, leading to divergent data. Prevention: **fencing** (STONITH, fencing tokens, lease expiry), quorum-based leader election, and clients that verify the epoch/term.
- **Timeout tuning:** too aggressive failover turns a transient pause into an outage plus data risk.
- **Stale connection pools** still pointing at the old leader ([Connection Pooling](/chapters/connection-pooling)).

## Multi-leader replication

Multiple nodes accept writes and replicate to each other, typically **one leader per datacenter/region**.

```mermaid
flowchart LR
    subgraph EU["Region EU"]
        LE[(Leader EU)] --- FE[(Follower)]
    end
    subgraph US["Region US"]
        LU[(Leader US)] --- FU[(Follower)]
    end
    UEU[EU users] --> LE
    UUS[US users] --> LU
    LE <-- async, bidirectional --> LU
```
*Figure: multi-leader across regions. Each region has local write latency and survives losing the other region, but concurrent writes to the same row in both regions must be reconciled.*

Use cases: multi-region apps wanting local write latency and region-failure tolerance; **offline-capable clients** (a phone or a calendar app is effectively a leader, with sync as replication); collaborative editing.

The central problem is **write conflicts**: two leaders update the same row concurrently.

| Strategy | Idea | Caveat |
|----------|------|--------|
| **Avoid conflicts** | Route all writes for a given record to one leader (home region per user) | Fails when that region is unreachable and users move |
| **Last-write-wins (LWW)** | Highest timestamp wins | Silent data loss; depends on clocks (skew) |
| **Merge values** | Combine (union of sets, sum of counters) | Needs a defined merge function |
| **CRDTs** | Data types designed to merge deterministically (counters, sets, text) | Constrained data types, metadata overhead |
| **Version vectors + app resolution** | Detect concurrency and keep siblings for the app/user to resolve | Complexity pushed onto the application |
| **Operational transformation** | Transform concurrent edits (Google Docs) | Hard to implement correctly |

Also problematic in multi-leader: auto-increment keys collide (use ids from [Unique ID Generation](/chapters/unique-id-generation)), constraints (uniqueness) cannot be checked globally, and triggers/secondary indexes can behave surprisingly. Many practitioners treat multi-leader as "dangerous; use only when necessary".

## Leaderless replication

Dynamo-style systems (Cassandra, Riak, DynamoDB internals) let **any replica** accept writes. A client or coordinator writes to **W** of **N** replicas and reads from **R**; if **W + R > N** the read and write sets overlap, so at least one replica in a read has the latest value.

- Typical `N=3, W=2, R=2`. Latest-timestamp or vector clocks decide among versions returned.
- **Read repair** (fix stale replicas upon a read) and **anti-entropy** (background Merkle-tree comparison) converge replicas; **hinted handoff** stores writes for a temporarily down replica.
- Even with quorums, edge cases (sloppy quorums, concurrent writes, clock skew) mean the guarantee is not linearizability.

Details in [Quorum](/chapters/quorum) and [CAP Theorem](/chapters/cap-theorem).

## Replication vs backup vs sharding

| | Replication | Backup / PITR | Sharding |
|---|------------|---------------|----------|
| Purpose | Availability, read scale | Recovery from mistakes or corruption | Write and storage scale |
| Data per node | Full copy | Snapshot plus log | A subset |
| Protects from `DROP TABLE`? | No (replicated immediately) | Yes (point in time) | No |
| Delayed replica | Optional (e.g., 1 hour delay as a safety net) | n/a | n/a |

You need **all** of them at large scale, plus tested restores ([Disaster Recovery](/chapters/disaster-recovery)).

## Real-world examples

- **GitHub and many MySQL shops** run a primary with several read replicas and an orchestrator (Orchestrator, or their own tooling) for automated failover. Their public postmortems (the 2018 24-hour incident) trace to a 43-second network partition between data centers that triggered promotion of a cross-coast primary, leaving writes on both sides that had to be reconciled, a real split-brain-style lesson about failover automation and async replication.
- **Amazon Aurora** separates compute from a distributed storage layer that keeps 6 copies across 3 AZs and acknowledges writes with a 4-of-6 quorum. Up to 15 read replicas share the same storage, so replica lag is typically tens of milliseconds rather than log-replay lag.
- **Cassandra and DynamoDB global tables** use leaderless/multi-writer replication across regions; global tables resolve conflicts with last-writer-wins.
- **Google Spanner and CockroachDB** use Paxos/Raft groups per range: synchronous replication to a majority, giving strong consistency across regions at the cost of cross-region commit latency.
- **Slack, Instagram, Facebook** route recently-writing users to the primary region and others to local replicas to hide lag (read-your-writes by region routing).

## Trade-offs

| Choice | Gain | Price |
|--------|------|-------|
| More followers | More read capacity, more failover candidates | More replication bandwidth and leader load; lag |
| Synchronous replication | No acknowledged-write loss | Latency and availability coupling |
| Asynchronous replication | Speed, isolation from slow followers | Lost writes on failover, stale reads |
| Multi-leader | Local writes, region resilience | Conflicts, no global constraints |
| Leaderless | No failover, high write availability | Tunable-but-weak consistency, repair logic |
| Cross-region replicas | Low-latency reads, DR | Higher lag, egress cost |

## Common pitfalls

- **Treating replicas as backups.** A destructive statement or corrupted data replicates everywhere within seconds.
- **Sending read-your-writes-sensitive reads to followers** (checkout, "my settings") and getting phantom bugs that appear only under load.
- **Ignoring lag metrics.** Alert on replication lag in seconds and bytes; a stuck replica can cause the leader's WAL to pile up (replication slots in Postgres can fill the disk).
- **Long queries on followers** that conflict with replay (Postgres `max_standby_streaming_delay`) or inflate lag.
- **Automatic failover without fencing**, producing split brain.
- **LWW as a default conflict strategy** in multi-leader or leaderless systems, silently discarding updates.
- **Assuming replica reads in the same transaction are consistent** with the writes made earlier on the leader in that transaction.
- **Forgetting schema changes** need a plan across leaders and followers; long-running DDL can stall replication.
- **Not testing failover.** An untested failover is a hope. Run game days.

## Interview questions

### Q: Explain leader-follower replication and its main trade-offs.

All writes go to one leader that appends them to a log and streams the log to followers, which apply it in order. Reads can go to followers to scale read throughput. Trade-offs: the leader is a write bottleneck and a single point of failure until failover; asynchronous followers lag, so reads can be stale; synchronous replication removes loss but couples write latency and availability to followers.

### Q: What is the difference between synchronous and asynchronous replication, and what is semi-sync?

Synchronous: the leader acknowledges a commit only after followers confirm they have the data, so no acknowledged write is lost but a slow or dead follower blocks writes. Asynchronous: the leader acknowledges immediately, which is fast but risks losing recent writes if the leader fails before followers receive them. Semi-synchronous waits for at least one (or a quorum) follower and lets the rest be async, balancing durability and availability.

### Q: A user updates their profile and then sees the old data. Why, and how do you fix it?

Read-your-writes violated by replication lag: the read hit a follower that had not yet applied the write. Fixes: read from the leader for a window after the user writes, track the user's last write log position and only use followers that have reached it, or use sticky routing. For monotonic reads, pin a user to one follower.

### Q: What is split brain and how do you prevent it?

Two nodes both act as leader, typically after a network partition or a mistaken failover, and accept conflicting writes. Prevent with quorum-based election (only the partition holding a majority may elect a leader), fencing tokens or leases so the old leader's writes are rejected, STONITH to power off the old node, and clients/proxies that honor the current term or epoch.

### Q: When would you use multi-leader replication and how do you handle conflicts?

For multi-region deployments needing local write latency and region-level fault tolerance, and for offline-capable clients. Best strategy is to avoid conflicts by giving each record a home leader. Otherwise use merge functions or CRDTs for data types with natural merges, version vectors with application resolution, and use LWW only when losing a concurrent write is acceptable.

### Q: What does W + R > N mean?

In a leaderless system with N replicas, writing to W and reading from R replicas guarantees that every read set overlaps the latest successful write set, so at least one replica returns the newest value (the client picks it by version). With N=3, W=2, R=2 you tolerate one failure for both reads and writes. It still does not guarantee linearizability because of concurrent writes, sloppy quorums and clock issues.

### Q: How is replication different from sharding?

Replication copies the full dataset to multiple nodes for availability and read scale; every node holds everything. Sharding splits the dataset so each node holds a subset, scaling storage and write throughput. Production systems combine them: each shard is itself a replicated group. See [Sharding & Partitioning](/chapters/sharding-partitioning).

### Q: How do you handle replication lag for a read-heavy dashboard where freshness matters little but a checkout flow where it matters a lot?

Route by use case: dashboards and search go to followers (lag tolerated, optionally a delayed analytics replica); checkout and anything just written read from the leader or from a follower verified to have caught up to a known LSN. Monitor lag and fail reads over to the leader if a follower exceeds a threshold.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 5 (Replication), the standard reference for lag anomalies, multi-leader and leaderless.
- PostgreSQL documentation, "High Availability, Load Balancing, and Replication"; MySQL documentation, "Replication".
- Verbitski et al., "Amazon Aurora: Design Considerations for High Throughput Cloud-Native Relational Databases" (SIGMOD 2017).
- GitHub engineering, "October 21 post-incident analysis".
- Shapiro et al., "Conflict-free Replicated Data Types" (2011).

## Hands-on practice

Run a Postgres leader and follower with Docker, watch streaming replication work, then create replication lag and see a read-your-writes anomaly from a stale follower.

### Setup

```bash
docker network create rep
docker run -d --name leader --network rep -e POSTGRES_PASSWORD=pw -p 5442:5432 postgres:17 \
  -c wal_level=replica -c max_wal_senders=5 -c hot_standby=on
```

Create a replication user on the leader, then clone it:

```bash
docker exec leader psql -U postgres -c "CREATE ROLE rep REPLICATION LOGIN PASSWORD 'pw';"
docker exec leader bash -c "echo 'host replication rep all scram-sha-256' >> \$PGDATA/pg_hba.conf" && docker exec leader psql -U postgres -c "SELECT pg_reload_conf();"
docker run -d --name follower --network rep -e PGPASSWORD=pw -p 5443:5432 --user postgres postgres:17 bash -c \
  "chmod 700 /var/lib/postgresql/data; [ -s /var/lib/postgresql/data/PG_VERSION ] || pg_basebackup -h leader -U rep -D /var/lib/postgresql/data -R -X stream; exec postgres -c hot_standby=on"
```

### Steps

1. Check that the follower runs (`docker logs follower`). It runs as the `postgres` user because Postgres refuses to start as root, `chmod 700` is needed because the server rejects a data directory that others can read, and `pg_basebackup` runs only when the directory is still empty, so `docker start follower` works later. If it fails anyway, remove it with `docker rm -fv follower` (this drops its volume) and run it again.
2. On the leader create a table and insert a row; read it from the follower (`psql -h localhost -p 5443 -U postgres`).
3. Try an `INSERT` on the follower and note the read-only error.
4. Pause replay on the follower with `SELECT pg_wal_replay_pause();`, write on the leader, read on the follower (stale), then `SELECT pg_wal_replay_resume();`.
5. Check `SELECT * FROM pg_stat_replication;` on the leader for lag columns.
6. Write a Node.js script that writes to the leader and immediately reads from the follower; print how often the read misses under load.
7. Implement read-your-writes: after a write record the leader LSN (`pg_current_wal_lsn()`) and read from the follower only when `pg_last_wal_replay_lsn()` has passed it, else use the leader.

### Done when

- [ ] A write on the leader appears on the follower.
- [ ] Writes on the follower are rejected.
- [ ] You observed a stale read during paused replay.
- [ ] Your LSN-checking read path never returns stale data.

### Stretch

- Stop the leader, promote the follower with `pg_ctl promote`, and note what happens to writes that were not replicated.
