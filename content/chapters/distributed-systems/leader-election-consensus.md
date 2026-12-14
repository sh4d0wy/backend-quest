---
title: Leader Election & Consensus (Raft, Paxos)
slug: leader-election-consensus
category: distributed-systems
order: 9
must: false
xp: 10
summary: How a group of unreliable nodes agrees on one leader and one ordered log of decisions, using Raft and Paxos, and why majorities make it safe.
readingMinutes: 15
exercises: []
---

## TL;DR

- **Consensus** is getting a set of nodes to agree on a single value (or an ordered sequence of values) even when some nodes crash and messages are delayed or lost. **Leader election** is a special case: agree on *who* is leader.
- Algorithms: **Paxos** (Lamport, famous and notoriously hard to implement), **Multi-Paxos**, **Raft** (designed for understandability, used by etcd, Consul, CockroachDB, TiKV), **ZAB** (ZooKeeper), **Viewstamped Replication**.
- All rely on **majority quorums** ([quorum](/chapters/quorum)): any two majorities of N nodes overlap in at least one node, so a decision cannot be silently lost or contradicted. With 2f+1 nodes you tolerate f failures: 3 nodes tolerate 1, 5 tolerate 2.
- **FLP impossibility**: in a fully asynchronous network, no deterministic algorithm can guarantee consensus if even one node may crash. Real systems sidestep it with timeouts and randomisation: safety is always guaranteed, liveness only when the network is "well-behaved enough".
- **Split brain** (two nodes both believing they lead) is the danger. Terms/epochs and fencing tokens prevent a stale leader from doing damage.
- You rarely implement consensus; you **use** it through etcd, ZooKeeper or Consul for coordination, [distributed locks](/chapters/distributed-locking), leader election, config and metadata.

## Why we need it

Many designs want a single decision-maker for simplicity: one primary DB node accepting writes ([leader-follower replication](/chapters/replication)), one scheduler, one owner per partition. But the node can die. We need an automatic, safe way to:

1. detect failure,
2. pick exactly one replacement,
3. make sure the old one, if it comes back or was merely slow, cannot act as leader (**split brain**).

And a **replicated state machine** needs all replicas to apply the same commands in the same order: that is consensus on a **log**.

## Properties of consensus

- **Agreement (safety):** no two nodes decide differently.
- **Validity:** the decided value was proposed by someone.
- **Termination (liveness):** every non-faulty node eventually decides.

Failure model assumed: **crash-recovery** (nodes stop and may restart with durable state). **Byzantine** faults (nodes lie) need PBFT or blockchain-style protocols, a different and more expensive problem.

**CAP view:** consensus systems are CP. A minority partition cannot make progress, which is exactly what protects consistency ([CAP theorem](/chapters/cap-theorem)).

## Raft in depth

Raft decomposes consensus into leader election, log replication and safety.

**Roles:** every node is a *follower*, *candidate* or *leader*. Time is divided into **terms** (monotonically increasing integers). Each term has at most one leader.

### Leader election

- Leader sends periodic **heartbeats** (empty AppendEntries).
- A follower that hears nothing for a randomised **election timeout** (e.g. 150-300 ms) becomes a **candidate**: increments its term, votes for itself, sends `RequestVote` to others.
- A node grants **one vote per term**, and only to a candidate whose log is **at least as up-to-date** as its own (higher last term, or same term and longer log). This guarantees a new leader contains all committed entries.
- A candidate with votes from a **majority** becomes leader. If votes split, timeouts (randomised) fire again and a new term begins; randomisation makes repeated splits unlikely.
- Anyone who sees a higher term immediately steps down to follower.

```mermaid
stateDiagram-v2
    [*] --> Follower
    Follower --> Candidate: election timeout, no heartbeat
    Candidate --> Candidate: split vote, timeout, new term
    Candidate --> Leader: majority of votes
    Candidate --> Follower: sees current leader or higher term
    Leader --> Follower: sees higher term
```
*Figure: Raft node states and transitions.*

### Log replication

1. Client sends a command to the leader.
2. Leader appends it to its log and sends `AppendEntries` to followers.
3. Once a **majority** has stored the entry, it is **committed**; the leader applies it to its state machine and replies to the client.
4. Followers learn the commit index through later AppendEntries and apply it too.

```mermaid
sequenceDiagram
    autonumber
    participant Cl as Client
    participant L as Leader
    participant F1 as Follower 1
    participant F2 as Follower 2
    Cl->>L: SET x=5
    L->>L: append to log (index 7, term 3)
    L->>F1: AppendEntries(7)
    L->>F2: AppendEntries(7)
    F1-->>L: ok
    Note over L: majority (L + F1) has it, entry committed
    L->>L: apply to state machine
    L-->>Cl: OK
    F2-->>L: ok (late)
```
*Figure: a write in a 3-node Raft group commits as soon as 2 of 3 nodes have the entry; the slow follower does not delay it.*

The **log matching property**: if two logs contain an entry with the same index and term, the logs are identical up to that index. A follower whose log diverges is overwritten by the leader (the leader backs up `nextIndex` until it finds the match point).

**Safety rule:** a leader only commits entries from its *own term* by counting replicas; older-term entries become committed indirectly. This avoids a subtle bug in which an entry replicated on a majority could still be overwritten (Raft paper Figure 8).

### Other Raft features

- **Membership changes** via joint consensus or single-server changes, so the cluster never has two disjoint majorities during reconfiguration.
- **Snapshots / log compaction**, so logs do not grow forever.
- **Linearizable reads:** a leader serving reads must confirm it is still leader (ReadIndex, or leader leases) or it may return stale data after being deposed.
- **Pre-vote**, to stop a partitioned node from inflating the term and disrupting a healthy cluster upon rejoin.

## Paxos in brief

Single-decree **Paxos** agrees on one value using proposers, acceptors and learners.

- **Phase 1 (prepare):** a proposer picks a unique proposal number `n` and asks a majority of acceptors to *promise* not to accept anything numbered below `n`. Acceptors reply with any value they have already accepted (highest number).
- **Phase 2 (accept):** the proposer sends `accept(n, v)`, where `v` is the highest-numbered previously accepted value if any, else its own. A majority accepting means the value is **chosen**.

Rule that gives safety: once a value is chosen by a majority, every later proposal will discover it in phase 1 (majorities overlap) and be forced to re-propose the same value.

**Multi-Paxos** elects a stable leader that skips phase 1 for subsequent log slots, which looks very much like Raft. Raft's contribution was making leadership, log structure and membership change part of the spec so that it can be implemented correctly. Paxos variants run in Google Chubby, Spanner, and Cassandra's lightweight transactions.

| | Raft | Multi-Paxos |
|---|------|-------------|
| Designed for | Understandability | Proof elegance, flexibility |
| Leader | Strong, required | Optional optimisation |
| Log | Contiguous, no holes | May have holes, filled later |
| Spec completeness | Full (membership, snapshots) | Many gaps left to implementers |
| Used by | etcd, Consul, TiKV, CockroachDB, RabbitMQ quorum queues, Kafka KRaft | Spanner, Chubby, Megastore |

ZooKeeper uses **ZAB** (atomic broadcast), similar in spirit to Raft/Multi-Paxos.

## Leader election in practice

### Option A: build on a consensus service

Services acquire a **lease** in etcd/ZooKeeper/Consul. In etcd: create a key with a lease TTL if it does not exist (transaction `create_revision == 0`), keep the lease alive with heartbeats; losing the lease means losing leadership. ZooKeeper recipe: each candidate creates an **ephemeral sequential** znode; the smallest sequence is leader, others watch their predecessor.

```js
// Pseudocode: lease-based leader election against a linearizable KV store (etcd-like)
async function campaign(kv, name, nodeId, ttlSec = 10) {
  const lease = await kv.grantLease(ttlSec);
  const won = await kv.txn()
    .if(kv.createRevision(`/leaders/${name}`).equals(0))   // key absent
    .then(kv.put(`/leaders/${name}`, nodeId, { lease }))
    .commit();
  if (!won) { await kv.revoke(lease); return null; }
  const timer = setInterval(() => kv.keepAlive(lease).catch(stepDown), ttlSec * 333);
  return { lease, resign: () => { clearInterval(timer); return kv.revoke(lease); } };
}
```

### Option B: a lock in a database

A row with `leader_id` and `expires_at`, taken with `UPDATE ... WHERE expires_at < now()`. Simple, works for modest needs (cron-singleton), but its safety depends on clocks and the DB being the single source of truth.

### Fencing tokens: the stale leader problem

A leader may pause (GC, VM freeze), its lease expires, a new leader is elected, and the old one wakes up still believing it is leader. Leases alone cannot prevent that. **Fencing**: every leadership grant carries a monotonically increasing number (Raft term, ZooKeeper `zxid`, etcd revision). Resources reject writes with a token lower than the highest seen.

```mermaid
sequenceDiagram
    participant A as Old leader (token 33)
    participant B as New leader (token 34)
    participant S as Storage
    A->>A: long GC pause, lease expires
    B->>S: write (token 34)
    S-->>B: ok, max token = 34
    A->>S: write (token 33)
    S-->>A: rejected, stale token
```
*Figure: fencing tokens stop a deposed leader from corrupting data. See [distributed locking](/chapters/distributed-locking).*

### Other election styles

- **Bully algorithm / ring election**: textbook, assume reliable failure detection; not used for correctness-critical work.
- **Gossip-based** membership and election in Cassandra and Consul's SWIM-based failure detector, which detect failures but do not provide consensus by themselves.
- **Managed**: Kubernetes `Lease` objects for controller leader election; Kafka's controller election via KRaft (before that ZooKeeper).

## Real-world examples

- **etcd**: Raft; backs all Kubernetes cluster state. Typically 3 or 5 members.
- **Kafka KRaft**: metadata quorum replaces ZooKeeper; per-partition leader election uses in-sync replicas (ISR) managed by the controller.
- **PostgreSQL HA (Patroni)**: leader key in etcd/Consul; the replica that wins promotes itself, the old primary demotes or is fenced.
- **MongoDB replica sets**: Raft-like protocol elects a primary, requiring a majority to accept writes with `w: majority`.
- **Redis Sentinel / Cluster**: quorum of sentinels agrees a master is down and elects a replica; not a full linearizable consensus, so data loss on failover is possible (see [fault tolerance](/chapters/fault-tolerance-failover)).
- **Spanner**: Paxos group per shard with leader leases and TrueTime.

## Trade-offs

| Benefit | Cost |
|---------|------|
| Strong consistency and automatic failover | Needs a majority alive; a minority partition is unavailable for writes |
| Linearizable single source of truth | Every write needs a majority round trip, so latency of the median replica and disk fsyncs |
| Well-studied, mature implementations | Throughput limited to the leader; scaling needs sharding into many groups |
| Safe by construction (terms, quorums) | Operational complexity: membership changes, disk latency, clock/timeouts tuning |

Operational advice: odd cluster sizes (3 or 5); more than 7 rarely helps (more replication cost, not more throughput); place members in 3 failure domains (zones); keep consensus data on fast disks; never stretch a small consensus group across high-latency regions without understanding the RTT cost.

## Common pitfalls

1. **Even-sized clusters.** 4 nodes tolerate the same 1 failure as 3 but need 3 acks.
2. **Election timeouts too low** (relative to GC pauses, disk stalls or network jitter) causing leader flapping; too high causing slow failover.
3. **Believing a lease is enough** without fencing tokens.
4. **Reading from followers or an unconfirmed leader** and expecting linearizability.
5. **Using wall-clock expiry across machines** as the sole safety mechanism.
6. **Putting high-volume data into etcd/ZooKeeper.** They are for small coordination data, not a database.
7. **Rolling your own consensus.** Use a proven library (etcd raft, Hashicorp raft, Ratis).
8. **Mixing up failure detection with agreement.** A heartbeat timeout is only a suspicion; consensus is what turns suspicion into a single decision.
9. **Ignoring split brain in two-node setups.** Two nodes cannot form a majority after a partition; add a third voter or witness.

## Interview questions

**1. What is consensus and why is it hard?**
Getting nodes to agree on a value despite crashes and arbitrary message delay. Hard because you cannot tell a slow node from a dead one, and FLP shows no deterministic algorithm guarantees termination in an asynchronous system with a crash fault.

**2. Walk through a Raft leader election.**
Follower times out, increments term, votes for itself, requests votes. Others grant one vote per term to a candidate whose log is at least as up-to-date. Majority wins; leader heartbeats. Split votes resolve via randomised timeouts and a new term.

**3. Why do majorities guarantee safety?**
Any two majorities intersect, so a new leader's election quorum includes at least one node that has every committed entry; the up-to-date vote rule then ensures the winner has them.

**4. How many failures does a 5-node Raft cluster tolerate?**
Two. Majority is 3; losing 3 stops writes.

**5. What is split brain and how is it prevented?**
Two nodes both acting as leader. Prevent with majority-based election (only one majority exists), terms/epochs, and fencing tokens at resources.

**6. Raft vs Paxos?**
Equivalent in power. Raft is specified end to end with a strong leader and contiguous log, easier to implement correctly; Paxos is a more general, minimal core, and production Multi-Paxos fills many details ad hoc.

**7. How does a leader know it is still the leader when serving a read?**
It performs a heartbeat round to a majority (ReadIndex) or relies on a clock-based leader lease; otherwise a deposed leader could serve stale reads.

**8. Why does a client write need only a majority ack?**
A committed entry is on a majority; any future leader must have gotten votes from a majority, which overlaps. The slowest replicas do not delay commit.

**9. When would you not use consensus?**
When eventual consistency is acceptable and availability matters more, such as leaderless stores (Dynamo-style) with [quorums](/chapters/quorum) and conflict resolution, or caches.

**10. How do you elect a leader for a cron job running on 10 pods?**
Use a Kubernetes Lease, an etcd/ZooKeeper lease, or a database row lock, with a TTL and heartbeat, plus idempotent jobs and fencing since a paused leader can overlap with a new one.

## Further reading

- Diego Ongaro and John Ousterhout, "In Search of an Understandable Consensus Algorithm (Raft)", and raft.github.io (visualisation).
- Leslie Lamport, "Paxos Made Simple".
- Fischer, Lynch, Paterson, "Impossibility of Distributed Consensus with One Faulty Process" (FLP).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 9.
- etcd documentation: concurrency/election API; ZooKeeper recipes.

## Hands-on practice

You will implement a small lease-and-term leader election among three Node processes using only HTTP, then kill the leader and observe a new election. This exercises terms, majority votes and heartbeats from the chapter, and why a stale leader must step down.

### Setup

- Node.js 24, no dependencies. One file `node.js`.
- Run three copies: `ID=1 PORT=5001 PEERS=5002,5003 node node.js`, and likewise for the other two.

### Steps

1. Each node starts as a follower with `term = 0` and `votedFor = null`, and an election timeout chosen randomly between 1500 and 3000 ms.
2. Implement `POST /vote` taking `{ term, candidateId }`: grant if `term` is greater than yours (update your term) or equal and you have not voted for someone else; otherwise refuse.
3. When the election timeout fires with no heartbeat, become a candidate: increment `term`, vote for yourself, and ask peers for votes. A majority (2 of 3) makes you leader.
4. A leader sends `POST /heartbeat { term, leaderId }` every 500 ms; followers reset their timer and adopt the term. A node that sees a higher term in any message steps down to follower.
5. Print one line per state change: `node 2 term 4 -> leader`.
6. Kill the leader, watch a new leader appear, then restart the old one and check it rejoins as a follower. Also kill two nodes and confirm no leader is elected.

### Done when

- [ ] Exactly one leader exists per term across all runs you try.
- [ ] After the leader is killed, a new leader appears within a few seconds with a higher term.
- [ ] A restarted old leader steps down when it sees the higher term.
- [ ] With only one of three nodes alive, nobody becomes leader.

### Stretch

- Add a `/pause` endpoint that freezes the leader's heartbeats for 5 seconds, and verify the old leader steps down upon resuming.
- Run five nodes and test that two failures are tolerated while three are not.
