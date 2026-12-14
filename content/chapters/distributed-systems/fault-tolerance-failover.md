---
title: Fault Tolerance & Failover
slug: fault-tolerance-failover
category: distributed-systems
order: 12
must: false
xp: 10
summary: Designing systems that keep working when components fail, using redundancy, failure detection and automatic failover, and the split-brain and data-loss risks that come with it.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Fault tolerance** means the system continues to meet its requirements despite component failures. Failures are not exceptional at scale: disks, nodes, racks, zones and networks fail routinely.
- The core recipe is **redundancy + failure detection + failover + recovery**, applied at every layer (instances, databases, zones, regions).
- **Availability** is measured in nines: 99.9% allows about 8.8 hours of downtime per year, 99.99% about 52 minutes, 99.999% about 5 minutes. Serial dependencies multiply availability; redundancy in parallel raises it.
- Redundancy modes: **active-passive** (hot, warm, cold standby) and **active-active**. Stateless tiers fail over trivially behind a [load balancer](/chapters/load-balancing); stateful tiers need [replication](/chapters/replication) and careful promotion.
- Failover trades off **RPO** (data lost) against **RTO** (time to recover), see [disaster recovery](/chapters/disaster-recovery). Asynchronous replication fails over fast but can lose recent writes; synchronous does not, but is slower and less available.
- Dangers: **split brain**, **false positives** from imperfect failure detection, **cascading failure** and **untested failover**. Use consensus-based election and fencing ([leader election](/chapters/leader-election-consensus)), and rehearse with chaos engineering.

## Faults vs failures

- A **fault** is one component deviating from spec (a disk error, a crashed process).
- A **failure** is the system as a whole no longer delivering its service.

Fault tolerance is preventing faults from becoming failures. You cannot reduce fault probability to zero, so you design for it. Netflix's Chaos Monkey deliberately kills instances in production to ensure that is true.

Kinds of faults:

| Kind | Examples | Typical defence |
|------|----------|-----------------|
| Process / host crash | OOM kill, kernel panic, bad deploy | Restart, multiple instances, [health checks](/chapters/health-checks) |
| Disk / hardware | Disk failure, bit rot | RAID, replication, checksums |
| Network | Partition, packet loss, slow links | Timeouts, retries, [circuit breakers](/chapters/timeouts-retries-circuit-breakers) |
| Zone / region | Power, cooling, cloud outage | Multi-AZ, [multi-region](/chapters/multi-region-deployment) |
| Dependency | Downstream slow or down | [Bulkheads](/chapters/bulkhead-pattern), [graceful degradation](/chapters/graceful-degradation) |
| Software bug / overload | Memory leak, thundering herd | Load shedding, canaries, rollbacks |
| Human error | Wrong config, dropped table | Backups, reviews, staged rollouts |
| **Gray failure** | Node up but very slow or partly broken | Latency-aware health checks, outlier ejection |

Gray failures are the nastiest: a "up but slow" node passes simple liveness checks while ruining tail latency.

## Availability math

For components in **series** (all required): `A = A1 x A2 x ...`. A request path through 5 services of 99.9% each is `0.999^5 = 99.5%`, about 1.8 days down per year.

For redundant components in **parallel** (any one is enough): `A = 1 - (1-A1)(1-A2)`. Two independent 99% nodes give 99.99%.

The catch is *independence*. Two replicas on the same host, the same rack, or running the same buggy code fail together (**correlated failures**). That is why replicas go to separate failure domains: host, rack, availability zone, region.

## Redundancy patterns

### Stateless tier

Run N identical instances behind a load balancer with health checks. A dead instance is removed from rotation; autoscaling replaces it. Capacity planning rule: **N+1** (or N+2) so that losing one instance does not overload the rest.

### Stateful tier: standby models

| Model | Description | RTO | Cost |
|-------|-------------|-----|------|
| **Cold standby** | Backups and infrastructure-as-code; build the replacement on demand | Hours | Low |
| **Warm standby** | Scaled-down copy running, data replicated; scale up on failover | Minutes | Medium |
| **Hot standby / active-passive** | Full replica, continuously replicating, ready to be promoted | Seconds to a minute | High |
| **Active-active** | All sites serve traffic, each can absorb the other's load | Near zero | Highest, hardest (conflicts) |

Active-passive failover is simple to reason about; active-active improves utilisation and latency but requires conflict handling (multi-leader or leaderless, see [replication](/chapters/replication) and [quorum](/chapters/quorum)) or partitioned ownership.

## How failover works

```mermaid
sequenceDiagram
    autonumber
    participant App as App servers
    participant P as Primary DB
    participant M as Monitor / consensus
    participant R as Replica
    P--xM: heartbeats stop
    M->>M: suspect failure, wait grace period, quorum agrees
    M->>P: fence (STONITH, revoke lease, block writes)
    M->>R: promote to primary (new term)
    R-->>M: promoted
    M->>App: update endpoint (DNS, VIP, proxy config)
    App->>R: reconnect, resume writes
```
*Figure: a typical automatic database failover. Fencing the old primary is as important as promoting the new one.*

Steps:

1. **Detect.** Heartbeats, health probes, or lease expiry. Detection is always a *suspicion*: you cannot distinguish a crashed node from a slow or partitioned one ([consensus](/chapters/leader-election-consensus) turns suspicion into agreement).
2. **Decide.** Prefer a majority-based decision (etcd/Consul/ZooKeeper, Sentinel quorum), not a single monitor, to avoid false failovers when the monitor itself is partitioned.
3. **Fence.** Make sure the old leader cannot keep writing: revoke its lease, power it off (STONITH, "shoot the other node in the head"), cut its network, or use fencing tokens at the storage layer.
4. **Promote** the most up-to-date replica (highest replicated log position).
5. **Redirect traffic** via floating IP, DNS (beware TTL caching), proxy (HAProxy, PgBouncer, ProxySQL) or client-side discovery ([service discovery](/chapters/service-discovery)).
6. **Reconcile the old primary**: rejoin as a replica, rewinding or discarding writes the new leader never saw (`pg_rewind`).

### Failure detection is a trade-off

```mermaid
flowchart LR
    A[Short timeout] --> B[Fast detection]
    A --> C[More false positives]
    D[Long timeout] --> E[Slow detection and longer outage]
    D --> F[Fewer false positives]
    C --> G[Unneeded failover, load spikes, flapping]
```
*Figure: choosing a failure-detection timeout.*

A false positive is expensive: promoting a new primary while the old one is merely slow risks split brain and extra load from the failover itself. Adaptive detectors (phi-accrual in Cassandra and Akka) output a suspicion level instead of a binary answer.

### Split brain and data loss

- **Split brain:** both old and new primary accept writes, so data diverges. Prevented by quorum-based decisions, fencing and requiring a majority to write.
- **Async replication data loss:** the old primary acknowledged writes the replica had not received. After promotion those writes are gone (or must be reconciled manually). Mitigations: semi-synchronous replication (at least one replica acks before commit), Raft-style quorum commits, or accepting the RPO.
- **Auto-increment / sequence conflicts, duplicated IDs** if the new primary reuses values the old one handed out.
- **Stale caches and connections:** apps holding connections to the demoted node keep writing and failing; use connection retries, and a proxy that kills them.

## Fault-tolerance patterns inside the application

Failover handles whole-node loss; these handle partial failure:

- **Timeouts**: every remote call has one; a missing timeout is an outage waiting.
- **Retries with exponential backoff and jitter**, only for [idempotent](/chapters/idempotency) operations, with a retry budget to avoid retry storms.
- **Circuit breaker**: stop calling a failing dependency, fail fast, probe for recovery.
- **Bulkhead**: separate thread or connection pools per dependency so one slow dependency cannot exhaust all resources.
- **Load shedding and backpressure**: reject excess work early to stay alive ([load shedding](/chapters/load-shedding)).
- **Graceful degradation**: serve cached or reduced functionality when a dependency is down (hide recommendations, keep checkout).
- **Hedged requests**: send a duplicate to a second replica after the p95 latency to cut tail latency.
- **Replay and durable queues**: buffer work in a [message queue](/chapters/message-queues-kafka-basics) so a downstream outage delays rather than loses work.
- **Idempotent, restartable jobs** and [graceful shutdown](/chapters/graceful-shutdown) so deploys and restarts are non-events.

```js
// Retry with exponential backoff, full jitter, and a deadline
async function withRetry(fn, { retries = 4, baseMs = 100, capMs = 2000, deadlineMs = 5000 } = {}) {
  const start = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const exhausted = attempt >= retries || Date.now() - start > deadlineMs;
      if (exhausted || !err.retryable) throw err;
      const delay = Math.random() * Math.min(capMs, baseMs * 2 ** attempt); // full jitter
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
```

## Cascading failures

Failover can *cause* outages. When one node dies, its load shifts to the rest; if they were already near capacity they die too, then the next. Retries multiply load. Counters: keep headroom (N+1), shed load, use circuit breakers, bound retries, and make recovery gradual (slow start, warm-up caches, connection ramps to avoid thundering herds).

## Testing failure

An untested failover plan does not work. Practices:

- **Game days / DR drills**: fail over for real on a schedule.
- **Chaos engineering**: kill instances, add latency, drop packets (Chaos Monkey, Gremlin, AWS Fault Injection Service, Litmus). Start in staging, small blast radius, automatic abort.
- **Jepsen-style testing** of databases under partitions.
- **Backups are only real if restores are tested.**

## Real-world examples

- **AWS RDS Multi-AZ**: synchronous standby in another AZ; automatic failover typically 60-120 s, DNS endpoint flips to the standby. Aurora has storage-level quorum and faster failover (tens of seconds).
- **Kubernetes**: restarts failed containers, reschedules pods from dead nodes, uses readiness probes to pull pods from Services; control-plane state lives in a replicated etcd.
- **Patroni / Stolon for PostgreSQL**: leader key in etcd/Consul, automatic promotion and `pg_rewind`.
- **Redis Sentinel**: sentinels agree on master failure by quorum and promote a replica; async replication means acknowledged writes can be lost.
- **Kafka**: partition leader fails, controller elects a new leader from the in-sync replicas (ISR); with `acks=all` and `min.insync.replicas=2` committed messages survive.
- **Netflix**: multi-region active-active, regional evacuation drills, Chaos Monkey/Kong.
- **Cloud outages**: the 2017 S3 us-east-1 outage showed hidden dependencies and how a single operator command cascaded; many "multi-AZ" systems still depended on one region's control plane.

## Trade-offs

| Decision | Benefit | Cost |
|----------|---------|------|
| More replicas / zones | Higher availability, durability | Money, replication lag, complexity |
| Synchronous replication | RPO about 0 | Higher write latency; availability depends on the replica |
| Asynchronous replication | Fast writes; survives replica loss | Possible data loss on failover |
| Automatic failover | Low RTO | Risk of false positives and split brain |
| Manual failover | Human judgement | Slow; people are scarce at 3 a.m. |
| Active-active | Capacity, latency, instant failover | Conflicts, consistency anomalies ([CAP](/chapters/cap-theorem)) |
| Aggressive timeouts | Fast detection | Flapping and false failover |

The honest framing: you pay for fault tolerance with money, latency, and complexity, so buy only the level your SLO ([SLOs and SLAs](/chapters/slos-slas-alerting)) requires. Not every service needs five nines.

## Common pitfalls

1. **Single points of failure** hiding in plain sight: one load balancer, one DNS provider, one config store, one NAT gateway, one person.
2. **Redundancy without independence**: all replicas in one AZ, same bug, same deploy.
3. **No fencing** so a zombie primary keeps writing after promotion.
4. **Failover never tested**, or restores never tested.
5. **Retries without backoff, jitter or budget**, which amplify an outage.
6. **Timeouts missing or longer than the caller's timeout**, so work continues after nobody is waiting.
7. **Relying on DNS TTL for failover** while clients cache for far longer.
8. **Overlooking capacity**: failover target is smaller than the primary and falls over under real load.
9. **Treating "up" as healthy.** Shallow health checks (process alive) miss broken dependencies; deep checks that call every dependency can themselves cause cascading ejection. Separate liveness from readiness.
10. **Ignoring the human and deploy path**: bad config pushes hit every replica at once; roll out gradually.

## Interview questions

**1. What is the difference between fault tolerance, high availability and disaster recovery?**
Fault tolerance: keep operating through component faults, ideally invisibly. High availability: maximise uptime, brief interruption during failover acceptable. Disaster recovery: restore service after a catastrophic loss (region), characterised by RPO and RTO.

**2. How do you design a highly available service?**
Remove single points of failure: multiple stateless instances in at least 2-3 AZs behind a health-checked load balancer, replicated database with automatic failover, queues to absorb downstream outages, timeouts, retries and circuit breakers, autoscaling with headroom, tested runbooks and monitoring against an SLO.

**3. What is split brain and how do you prevent it during failover?**
Two nodes both acting as primary. Prevent with majority-based election, fencing the old primary (STONITH, lease revocation, tokens), and requiring quorum to accept writes.

**4. Active-passive vs active-active?**
Active-passive has a standby that takes over: simple, wastes capacity, failover takes time. Active-active serves traffic from all nodes: better utilisation and near-instant failover, but demands conflict resolution or partitioned data ownership and each site must absorb the other's load.

**5. A primary fails with asynchronous replication. What can go wrong?**
Acknowledged writes not yet replicated are lost; the old primary may return with divergent data; sequences and caches may be inconsistent. Mitigate with semi-sync, promote the most advanced replica, rewind the old primary, and be explicit about RPO.

**6. If each of three services in a call chain is 99.9% available, what is the overall availability?**
About 99.7% (`0.999^3`). Serial dependencies multiply; this motivates decoupling, caching, async messaging and graceful degradation.

**7. How do you detect that a node has failed?**
Heartbeats, health endpoints, lease expiry, gossip-based detectors (SWIM, phi-accrual). All are suspicion, tuned against false positives. Using multiple observers and quorum reduces mistakes.

**8. What is a cascading failure and how do you stop it?**
Overload spreading as failed capacity shifts load to survivors, compounded by retries. Headroom, load shedding, circuit breakers, retry budgets and gradual ramp-up.

**9. What is graceful degradation?**
Reducing functionality instead of failing: serving stale cached data, disabling non-critical features, queuing writes. See [graceful degradation](/chapters/graceful-degradation).

**10. How would you test your failover?**
Scheduled game days, chaos experiments with a controlled blast radius, regular restore drills, and measuring actual RTO and RPO against targets.

## Further reading

- Google SRE Book: "Addressing Cascading Failures" and "Embracing Risk".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 8 "The Trouble with Distributed Systems" and chapter 5 on failover.
- AWS Well-Architected Framework: Reliability Pillar.
- Netflix Tech Blog: Chaos Monkey and "The Netflix Simian Army".
- Hayashibara et al., "The phi accrual failure detector".
- Michael Nygard, *Release It!*, stability patterns.

## Hands-on practice

You will put a small health-checking proxy in front of a primary and a standby backend, kill the primary, and measure how long clients see errors before traffic moves. This exercises failure detection and failover: the detection threshold decides how fast you recover and how often you fail over by mistake.

### Setup

- Node.js 24, no dependencies. Create `backend.js`, `proxy.js`, `probe.js`.
- Start backends: `PORT=4001 node backend.js` and `PORT=4002 node backend.js`; each returns its port from `GET /` and `200` from `GET /health`.

### Steps

1. In `proxy.js` listen on 4000 and forward requests to the current target using `fetch` with a 500 ms timeout.
2. Every 500 ms call `/health` on the primary (4001). Count consecutive failures; mark it down after `FAIL_THRESHOLD` (start with 3) and switch to 4002.
3. Mark the primary up again after `RECOVER_THRESHOLD` consecutive successes (start with 2), and fail back.
4. Write `probe.js`, which calls `http://localhost:4000/` every 100 ms and prints a timestamped line with status and responding port.
5. Run the probe, kill the primary with Ctrl+C, and note the window of errors and the time to the first response from 4002.
6. Restart the primary and see when traffic returns. Then try `FAIL_THRESHOLD=1` and make the primary slow (`setTimeout` of 700 ms in `/health` for a few seconds) to trigger a false failover.

### Done when

- [ ] The probe shows an error window of roughly `interval x threshold` plus the timeout, not an indefinite outage.
- [ ] After the primary dies, all responses come from port 4002.
- [ ] After recovery, traffic returns only after the recovery threshold is met (no flapping).
- [ ] You can show a run where a too-sensitive threshold caused an unnecessary failover.

### Stretch

- Retry idempotent `GET`s once against the standby so clients never see the gap.
- Add a circuit breaker that stops sending to a backend after repeated timeouts.
