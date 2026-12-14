---
title: Multi-Region Deployment
slug: multi-region-deployment
category: devops-observability
order: 11
must: false
xp: 10
summary: Run a system in more than one geographic region for lower latency, higher availability and regulatory compliance, and manage the data consistency it costs.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Multi-region deployment** runs your application in two or more cloud regions (for example `us-east-1` and `eu-west-1`). Reasons: survive a **regional outage**, give users **lower latency**, meet **data residency** rules, and spread capacity.
- Stateless compute is easy to replicate. **Data is the hard part**: the speed of light (tens to hundreds of milliseconds between continents) forces a choice between strong consistency with slow writes and fast writes with eventual consistency, which is the [CAP theorem](/chapters/cap-theorem) and [PACELC](/chapters/strong-vs-eventual-consistency) in practice.
- Topologies, from simple to hard: **backup region (active-passive, cold or warm standby)**, **active-passive hot with replica**, **active-active with regional affinity** (each user has a home region), and **active-active with multi-writer** data (conflict resolution required).
- Traffic is steered with **DNS (latency, geo, failover routing), anycast, or a global load balancer/CDN**, using health checks to remove an unhealthy region.
- Define **RPO** (how much data you can lose) and **RTO** (how long you can be down) first; they decide the topology and cost. See [disaster recovery](/chapters/disaster-recovery).
- Most outages are not whole-region failures but bad deployments and dependency failures. Multi-region adds complexity that can cause its own outages, so adopt it deliberately.

## Why go multi-region

| Driver | What it means |
|---|---|
| **Availability / disaster recovery** | A region can fail (power, network, a control-plane bug). Single-region systems go down with it. Multi-AZ protects against a data-centre failure, multi-region against the whole region. |
| **Latency** | A user in Singapore talking to Virginia pays roughly 200+ ms round trip before any server work. Serving from nearby makes pages and APIs feel instant. Static content can use a [CDN](/chapters/cdn-object-storage); dynamic API calls need regional compute. |
| **Data residency and compliance** | GDPR-style rules, or national laws, may require some data to stay in a country or bloc. |
| **Capacity and cost** | Spread load, use regions with spare capacity or cheaper prices, avoid quota limits. |
| **Blast-radius isolation** | A bad release or poisoned data can be confined to one region (cell-based architecture). |

Before multi-region, check the cheaper steps: multi-AZ deployment inside one region gives most of the availability for far less complexity, and a CDN fixes most read latency.

## The topologies

```mermaid
flowchart TD
    subgraph P1["1. Backup and restore / pilot light"]
        direction LR
        A1["Primary region serves all traffic"] -. "backups, minimal core resources" .-> B1["Second region idle or minimal"]
    end
    subgraph P2["2. Warm or hot standby (active-passive)"]
        direction LR
        A2["Primary serves 100%"] -- "continuous replication" --> B2["Standby: scaled-down or full copy, no user traffic"]
    end
    subgraph P3["3. Active-active"]
        direction LR
        A3["Region A serves its users"] <-- "bidirectional replication" --> B3["Region B serves its users"]
    end
```
*Figure: from cheapest and slowest to recover, to most expensive and fastest. These match the four AWS disaster-recovery strategies (backup and restore, pilot light, warm standby, multi-site active-active).*

| Topology | RTO | RPO | Cost | Complexity |
|---|---|---|---|---|
| Backup and restore | Hours | Hours (last backup) | Lowest | Low |
| Pilot light (data replicated, compute off) | Tens of minutes | Seconds to minutes | Low | Medium |
| Warm standby (scaled-down full stack) | Minutes | Seconds | Medium | Medium |
| Active-active | Near zero | Near zero or small | Highest | High |

Active-active hides a design choice that matters:

- **Regional affinity (home region per user or tenant).** Each user or tenant has one authoritative region for writes, so there are no write conflicts; other regions may hold read replicas or serve read-through caches. Failover moves the user's home. This is the most common, most tractable form, and fits [multi-tenant architecture](/chapters/multi-tenant-architecture) well (tenant to region mapping).
- **True multi-writer.** Any region accepts writes to any data. You need conflict resolution: last-write-wins (loses updates), CRDTs, application-level merges, or a globally consistent database that pays cross-region latency on commit (Google Spanner, CockroachDB, YugabyteDB, using consensus such as [Paxos or Raft](/chapters/leader-election-consensus) and [quorums](/chapters/quorum)).

## Routing users to a region

```mermaid
flowchart LR
    U["User"] --> DNS["Global traffic management: latency or geo DNS, anycast, or global load balancer"]
    DNS -- "nearest healthy" --> RA["Region A: LB, app, cache"]
    DNS -- "failover when A unhealthy" --> RB["Region B: LB, app, cache"]
    RA --> DA[("Primary database")]
    RB --> DB2[("Replica or second primary")]
    DA -- "async replication" --> DB2
    HC["Health checks, deep and shallow"] -. "probe" .-> RA
    HC -. "probe" .-> RB
    HC -. "feeds" .-> DNS
```
*Figure: a global routing layer sends each user to the nearest healthy region, while data replicates between regions.*

Options:

- **DNS-based routing** (Route 53 latency, geolocation and failover records; Cloudflare, NS1): simple, widely available, but limited by DNS caching and TTLs, so failover takes tens of seconds to minutes, and some clients ignore TTLs. Use short TTLs for failover records.
- **Anycast / global load balancing** (Cloudflare, AWS Global Accelerator, Google Cloud global external load balancer): one IP address announced from many places; traffic enters the provider's network at the nearest edge and is forwarded to a healthy region, with failover in seconds and no DNS cache problem.
- **Client-side or SDK routing** for internal and mobile clients: the client holds a list of regional endpoints and fails over on error.

Health checks need care. A shallow check (`/healthz` returns 200) may pass while the database is unreachable; a deep check that includes dependencies can cause the whole region to be declared dead when a non-critical dependency blips, creating a cascading failover. See [health checks](/chapters/health-checks). Add **dampening** so flapping does not bounce traffic back and forth, and **capacity checks** so failing over does not overload the survivor.

## Data across regions

This is where most of the effort goes.

**Replication styles** (see [replication](/chapters/replication)):

| Style | Write latency | Data loss on region failure | Notes |
|---|---|---|---|
| Synchronous cross-region | Adds the inter-region round trip to every commit (about 70 ms US east to west, 80 to 150 ms US to Europe) | None (RPO 0) | Availability suffers if the remote region is unreachable, unless you use quorum-based systems |
| Asynchronous (primary and replicas) | Local-speed writes | Replication lag worth of writes (RPO is greater than 0) | Most common (Aurora Global Database, PostgreSQL streaming, MySQL replicas, typical lag under 1 second but not guaranteed) |
| Multi-master / multi-writer | Local-speed writes | Depends on conflict policy | DynamoDB global tables (last-writer-wins), Cassandra/Scylla, Cosmos DB, CRDT stores |
| Consensus-based global DB | Commit waits for a quorum across regions | None | Spanner, CockroachDB; you choose where replicas live to trade latency vs survivability |

Consequences you must design for:

- **Read-your-writes.** After a user writes in region A and the next request lands on region B's lagging replica, they do not see their own change. Fixes: sticky routing to the home region, read from the primary for a short time after a write (session tokens carrying a replication position or timestamp), or route all writes and subsequent reads to the home region. See [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency).
- **Failover with lag.** Promoting an async replica loses the unreplicated tail of writes. Decide whether that is acceptable (RPO), record what was lost, and reconcile later. Beware **split brain**: if the old primary comes back still believing it is primary, you have two writers. Use fencing tokens or consensus ([leader election](/chapters/leader-election-consensus)).
- **Conflicts** in multi-writer: two regions update the same row. Last-write-wins relies on clocks that skew; prefer partitioning ownership by key, CRDTs for counters and sets, or a domain-specific merge.
- **Unique IDs** must not collide across regions: use UUIDs, ULIDs, or region-prefixed ID generators ([unique ID generation](/chapters/unique-id-generation)).
- **Caches and queues are regional.** Cache invalidation does not cross regions on its own ([distributed caching](/chapters/distributed-caching)); a cold cache in the failover region may crush the database (see [cache stampede](/chapters/cache-stampede)). Message brokers need cross-region mirroring (Kafka MirrorMaker 2 or Cluster Linking), with the consumer offset translation problem to solve ([Kafka basics](/chapters/message-queues-kafka-basics)).
- **Object storage and CDN.** Enable cross-region replication for buckets (S3 CRR) and serve public assets from a CDN.
- **Sharding by region.** For data residency, partition by tenant or country so that data physically lives in the allowed region ([sharding](/chapters/sharding-partitioning)).

A small Node.js helper for the "read your writes" problem with async replicas:

```js
// After a write, remember the log position (e.g. Postgres LSN or a monotonic version) in the session.
// A replica serves the read only if it has replayed at least that position.
async function readUser(id, session, { primary, replica }) {
  const need = session.lastWritePos ?? 0;
  const pos = await replica.replayedPosition();         // cheap metadata query
  const db = pos >= need ? replica : primary;           // fall back to primary if the replica lags
  return db.query('SELECT * FROM users WHERE id = $1', [id]);
}
```

## Operating multiple regions

- **Deploy region by region.** Roll a change to one region, verify, then the next: the cloud-provider habit of "one box, one AZ, one region" is a regional [canary](/chapters/canary-releases), keeping a bad release from taking everything at once. Use [CI/CD](/chapters/ci-cd-pipelines) to enforce ordering and bake times.
- **Same code for every region.** Define the stack once and parameterise by region with [infrastructure as code](/chapters/infrastructure-as-code). Configuration drift between regions is a leading cause of failovers that do not work.
- **Avoid hidden global dependencies.** A "multi-region" service whose auth, config, feature-flag service or DNS lives in one region is single-region in disguise. Several well-known outages came from a global control plane in a single region. Map your dependencies, including third parties ([feature flags](/chapters/feature-flags) should cache locally).
- **Static stability.** Design so that the surviving region keeps working without needing to call control planes (launch new instances, change DNS) during the failure. Pre-provision capacity for failover, because API calls to scale up may themselves be impaired during a regional event.
- **Capacity planning for N+1 regions.** If two regions share load 50/50, each must be able to take 100% on failover, or you must shed load ([load shedding](/chapters/load-shedding)) and degrade gracefully ([graceful degradation](/chapters/graceful-degradation)).
- **Observe per region.** Dashboards, SLOs and alerts sliced by region, with synthetic probes from outside the provider ([logging, metrics and tracing](/chapters/logging-metrics-tracing), [SLOs](/chapters/slos-slas-alerting)). Cross-region [distributed tracing](/chapters/logging-metrics-tracing) shows which calls cross a region boundary, which are slow and expensive.
- **Practice failover.** Run game days; chaos-test region evacuation. An untested failover plan usually fails. Also test **failback**, which is often harder than failover because data must be re-synchronised.
- **Cost.** Inter-region data transfer is billed and can dominate the bill for chatty designs. Keep cross-region calls off the request hot path where possible.

```mermaid
sequenceDiagram
    autonumber
    participant HC as Health checks
    participant GLB as Global routing
    participant A as Region A (primary)
    participant B as Region B (standby)
    A--xHC: probes fail repeatedly
    HC->>GLB: mark Region A unhealthy
    GLB->>B: route traffic to B
    Note over B: Promote replica to primary, fence old primary
    B-->>GLB: serving, errors back to baseline
    Note over A,B: When A recovers, resync data, then fail back gradually
```
*Figure: an automated or semi-automated regional failover. The data promotion step, and preventing the old primary from accepting writes, is the risky part.*

## Real-world examples

- **Netflix** runs active-active across AWS regions and regularly evacuates a region in "Chaos Kong" exercises, shifting all traffic to the others in minutes. Its data layer (Cassandra) is built for multi-region replication.
- **Amazon DynamoDB global tables, Aurora Global Database, Azure Cosmos DB, Google Spanner** are managed building blocks for multi-region data, with different consistency and conflict stories.
- **The AWS us-east-1 outages** (notably December 2021 and October 2025, the latter tied to DNS issues around DynamoDB's regional endpoint) showed how many services and customers depend on one region's control plane or on global features homed there. They are the standard argument for both multi-region design and for finding hidden single-region dependencies.
- **Stripe, Shopify, Slack and others** use cell-based or regional isolation, routing each customer to a "cell" so incidents hit a fraction of users.
- **Global SaaS with data residency** (for example, EU customers pinned to EU regions) shard tenants by geography and keep a thin global directory service.
- **The AWS Well-Architected Reliability pillar** and whitepaper "Disaster Recovery of Workloads on AWS" define the four strategies used above.

## Trade-offs

| Benefit | Cost |
|---|---|
| Survive a regional failure | Doubling (or more) of infrastructure, data transfer and operational cost |
| Lower latency for distant users | Cross-region data consistency problems: lag, conflicts, read-your-writes |
| Data residency compliance | Complex tenant-to-region routing, backups and analytics restrictions |
| Isolation of bad deployments to a region | More deploy steps, more environments to keep identical, more places for drift |
| Option to move capacity | Failover logic is itself a failure source, and rarely exercised |
| Strong resilience story for customers | The extra complexity can reduce availability if done poorly |

Rule of thumb: pick the **simplest topology that meets RTO and RPO**. A warm standby with async replication and a rehearsed runbook beats an untested active-active.

## Common pitfalls

1. **Never testing failover.** The runbook is wrong, the replica is missing a table, quotas in region B are too low. Rehearse, including failback.
2. **Hidden single-region dependencies.** Auth, secrets, flags, CI/CD, DNS or monitoring tied to one region. Inventory and remove them. See [secrets management](/chapters/secrets-management) for regionally replicated secrets.
3. **Ignoring replication lag.** Users miss their own writes, or a failover silently loses recent transactions. Design for lag and measure it with alerts.
4. **Split brain.** The old primary comes back and accepts writes. Fence it with tokens or use a consensus-based store.
5. **Last-write-wins on important data.** Clock skew silently discards updates. Partition ownership or use mergeable types.
6. **Insufficient failover capacity.** The surviving region cannot absorb 100% of load, so failover becomes a full outage. Pre-provision, autoscale ([autoscaling](/chapters/autoscaling)) ahead of need, and shed load.
7. **Cold caches and connection storms** in the failover region after switch. Warm, and use backoff and jitter ([timeouts, retries, circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
8. **DNS TTL assumptions.** Failover takes far longer than the TTL suggests. Use anycast or global load balancers for fast failover and keep TTLs short.
9. **Chatty cross-region calls.** A service in region A calling a database in region B on every request adds latency and egress cost. Keep request paths regional.
10. **Doing it too early.** Multi-region for a system whose real outages come from bad deploys and database overloads. Fix those first, add multi-AZ, then evaluate multi-region.

## Interview questions

**1. Why would you deploy to multiple regions, and when not to?**
For availability beyond a single region, latency to distant users, data residency and blast-radius isolation. Not when multi-AZ plus a CDN already meets requirements, because multi-region adds data-consistency problems, cost and operational complexity.

**2. Explain active-passive versus active-active.**
Active-passive: one region serves traffic, the other is a standby (cold, pilot light, warm, or hot) and takes over on failure, with simpler data but nonzero RTO. Active-active: all regions serve traffic, giving better latency and near-zero RTO, but requiring either regional ownership of data or multi-writer conflict resolution.

**3. What are RPO and RTO, and how do they drive the design?**
RPO is the maximum tolerable data loss measured in time, RTO is the maximum tolerable downtime. Low RPO needs synchronous or very low-lag replication; low RTO needs a pre-provisioned, automated failover. Tighter targets cost more.

**4. How do you replicate data across regions, and what are the trade-offs?**
Synchronous gives zero loss but adds cross-region latency and couples availability. Asynchronous keeps writes fast but loses the lag window on failover and gives stale reads. Multi-master gives local writes but needs conflict resolution. Consensus databases give global consistency at the cost of commit latency.

**5. How do you route users to the right region and fail over?**
Latency or geo DNS routing and health checks, or anycast and global load balancers for faster failover. Add dampening, deep versus shallow checks, and capacity checks. DNS caching makes DNS failover slower than TTLs suggest.

**6. How do you handle read-your-writes with asynchronous replicas?**
Route the user's reads to the primary or home region for a window after a write, or carry a session token with the write position and only read from replicas that have caught up.

**7. What is split brain and how do you prevent it in a regional failover?**
Two regions both believe they are primary and accept writes, creating divergent data. Prevent it with fencing tokens, quorum or consensus-based leadership, and by making the old primary read-only or isolated before promoting the new one.

**8. How would you handle write conflicts in an active-active setup?**
Prefer avoiding them: give each key or tenant a home region. When unavoidable, use CRDTs, application-specific merge logic, or accept last-write-wins for data that tolerates loss, knowing clocks skew.

**9. How do you do deployments across regions safely?**
Sequentially, one region at a time with bake periods and automated analysis, using the same artifacts and IaC modules everywhere, so a bad release hits only a region. Start with a low-risk region.

**10. What makes a region failover plan trustworthy?**
Regular game days with real traffic shifts, tested failback, static stability (no dependency on control planes during failure), adequate pre-provisioned capacity, and no hidden single-region dependencies.

## Further reading

- AWS whitepaper, "Disaster Recovery of Workloads on AWS: Recovery in the Cloud", and the Well-Architected Reliability pillar.
- AWS Builders' Library, "Static stability using Availability Zones" and "Avoiding fallback in distributed systems".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 5 (replication), 8 (distributed systems trouble) and 9 (consistency and consensus).
- Corbett et al., "Spanner: Google's Globally-Distributed Database" (OSDI 2012).
- Netflix Tech Blog, "Active-Active for Multi-Regional Resiliency" and "Chaos Engineering".
- Google, *Site Reliability Engineering*, chapters on managing critical state and handling overload.

## Hands-on practice

Simulate two regions in Node.js with asynchronous replication, then fail over and measure what you lose. You will see replication lag, data loss at failover (RPO) and write conflicts first hand, and write a short failover runbook. This exercises the chapter's core idea: cross-region distance makes data the hard part, and every topology is a trade between latency, consistency and recovery.

### Setup

```bash
node --version   # v24.x
mkdir region-sim && cd region-sim && npm init -y
```

### Steps

1. Create `sim.js` with two in-memory key-value stores, `eu` and `us`, and a `replicate(from, to)` function that delivers each write after a configurable delay (start with 200 ms).
2. Implement active-passive: all writes go to `eu`, which replicates asynchronously to `us`. Write 1,000 items at 10 per second.
3. Kill `eu` at a random moment (stop accepting writes and stop replicating). Promote `us`, then count how many acknowledged writes are missing there. That count is your measured RPO.
4. Repeat with delays of 50 ms, 200 ms and 1,000 ms and tabulate lost writes.
5. Switch to active-active: both regions accept writes and replicate to each other. Have both write the same key within the lag window.
6. Resolve conflicts first with last-write-wins on timestamp. Skew the `us` clock by 500 ms and show an older write winning. Then try a version vector or a CRDT counter for a `likes` key and compare.
7. Write `RUNBOOK.md`: failover trigger, who decides, how to promote, how to fail back, the RPO and RTO you measured, and how you would prevent split brain.

### Done when

- [ ] The table shows lost writes growing with replication delay.
- [ ] You have a demonstrated case where last-write-wins with clock skew drops the newer write.
- [ ] The counter (CRDT) converges to the same value in both regions after concurrent updates.
- [ ] `RUNBOOK.md` states a numeric RPO and RTO and a rule for avoiding two primaries.

### Stretch

- Add synchronous replication to a second region and measure the added write latency per request.
- Model a regional DNS failover with a 60 second TTL and compute the real recovery time.
