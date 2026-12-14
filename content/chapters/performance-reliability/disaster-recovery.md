---
title: Disaster Recovery (RPO, RTO)
slug: disaster-recovery
category: performance-reliability
order: 12
must: false
xp: 10
summary: Planning and rehearsing how to restore service and data after a major failure, expressed through the recovery point objective (RPO) and recovery time objective (RTO).
readingMinutes: 13
exercises: []
---

## TL;DR

- **Disaster recovery (DR)** is the plan, tooling and practice for restoring a system after a failure too large for normal [fault tolerance](/chapters/fault-tolerance-failover) to absorb: a region outage, data corruption, ransomware, a destructive deploy, an accidental `DROP TABLE`.
- **RPO (Recovery Point Objective)**: how much data you can afford to lose, measured as time ("up to 5 minutes of writes"). It sets backup and replication frequency.
- **RTO (Recovery Time Objective)**: how long you can be down before service must be restored ("within 1 hour"). It sets how much standby infrastructure and automation you need.
- Lower RPO and RTO cost sharply more. Strategies run from **backup and restore** (hours, cheapest) through **pilot light** and **warm standby** to **multi-site active-active** (near zero, most expensive).
- **High availability is not DR.** Replication copies a bad `DELETE` to every replica instantly. You need **point-in-time recovery**, immutable backups, and, above all, **restores you have actually tested**. An untested backup is a hope, not a backup.

## HA versus DR versus backups

| Concept | Protects against | Mechanism | Typical recovery |
|---------|------------------|-----------|------------------|
| High availability | Instance, disk, AZ failure | Redundancy and automatic failover ([replication](/chapters/replication), [load balancing](/chapters/load-balancing)) | Seconds to minutes, no human |
| Backup | Data loss, corruption, human error | Periodic snapshots and logs stored elsewhere | Minutes to hours or days, human-driven |
| Disaster recovery | Loss of a whole site or region, large-scale corruption | Backups plus standby infrastructure plus runbooks | Defined by RTO and RPO |

Replication is not a backup: it faithfully replicates corruption, a bad migration or a malicious delete within seconds. And a backup alone is not DR: restoring terabytes and rebuilding everything around them is slow unless planned.

## RPO and RTO

```mermaid
flowchart LR
    LB[Last good backup / replicated write] -- "data loss window = RPO" --> D[Disaster]
    D -- "downtime = RTO" --> R[Service restored]
    R -.-> N[Normal operation]
```
*Figure: the timeline around a disaster. RPO looks backward from the disaster (data you lose), RTO looks forward (time until service returns).*

- **RPO** is set by how often data is copied. Nightly backups give RPO up to 24 h. Continuous archiving of the write-ahead log (PostgreSQL WAL archiving, MySQL binlog shipping) gives RPO of seconds to minutes. Synchronous replication to a second site gives RPO of zero, at the cost of write latency (see [CAP theorem](/chapters/cap-theorem), [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency)).
- **RTO** is set by how fast you can detect, decide, provision, restore data, repoint traffic and verify. Restoring a 2 TB database from object storage can take hours by itself.
- Both are **business decisions per system**, not engineering defaults. A payments ledger might need RPO 0 and RTO 15 min; an internal wiki can accept RPO 24 h and RTO 3 days. Tier your services (tier 0 to 3) and pay for each tier accordingly.
- Related targets: **MTTR** (mean time to recover) is what you measure; **RTO** is what you promise. **Maximum tolerable downtime** is the business limit above the RTO. **SLAs/SLOs** (see [SLOs, SLAs and alerting](/chapters/slos-slas-alerting)) express availability; DR covers the rare events beyond them.

## Strategies

AWS's whitepaper names four patterns, a useful vocabulary for interviews:

```mermaid
flowchart LR
    A["Backup and restore<br/>RPO hours, RTO hours-days<br/>cost: lowest"] --> B["Pilot light<br/>data replicated, core infra off<br/>RTO tens of minutes to hours"]
    B --> C["Warm standby<br/>scaled-down full copy running<br/>RTO minutes"]
    C --> D["Multi-site active-active<br/>full capacity in 2+ regions<br/>RTO near zero<br/>cost: highest"]
```
*Figure: the DR spectrum. Each step right cuts RTO/RPO and raises cost and complexity.*

1. **Backup and restore.** Regular backups copied to another region/account. On disaster, provision infrastructure (from [infrastructure as code](/chapters/infrastructure-as-code)) and restore. Cheap, slow.
2. **Pilot light.** The data layer is continuously replicated to the DR region; compute is defined but turned off (or minimal). On disaster, start and scale it, then switch traffic.
3. **Warm standby.** A scaled-down but fully functional stack runs in the DR region and serves a little (or no) traffic. Failover is scale-up plus DNS/traffic switch.
4. **Active-active (multi-site).** Both regions serve production traffic. A region loss means redistributing traffic, possibly with partial capacity. Hardest part is data: conflicts, replication lag and global consistency (see [multi-region deployment](/chapters/multi-region-deployment), [sharding](/chapters/sharding-partitioning), [distributed caching](/chapters/distributed-caching)).

## Backups done properly

- **Full + incremental/differential + continuous logs.** A weekly full, daily incrementals and continuous WAL gives point-in-time recovery (PITR): restore the base backup, then replay logs up to just before the mistake.
- **3-2-1 rule**: 3 copies, on 2 different media/systems, 1 off-site. Modern version adds **immutable/WORM** copies (S3 Object Lock, vault lock) and a separate account with separate credentials, since ransomware and a compromised admin delete reachable backups.
- **Encrypt** backups ([encryption at rest](/chapters/encryption-at-rest)), and protect keys separately: losing the key loses the backup. Backups also hold personal data, so retention and deletion obligations (GDPR) apply.
- **Consistency.** Snapshot a database consistently (filesystem snapshot with the engine quiesced, `pg_basebackup` with WAL, `mysqldump --single-transaction`) or you restore something that will not start. Multi-store systems (DB + object storage + search index + queue) need a coordinated story: which is the source of truth and which can be rebuilt (search indexes, caches and read models can be re-derived from the source; see [CQRS](/chapters/cqrs), [event sourcing](/chapters/event-sourcing), [change data capture](/chapters/change-data-capture)).
- **Retention** that covers slow-burning corruption: if a bug silently corrupts data for 10 days, 7-day retention leaves only corrupt backups.
- **Restore tests.** Regularly restore into an isolated environment, run integrity checks and application smoke tests, and time it: that measured time is your *real* RTO. GitLab's 2017 database incident is the textbook case: five backup/replication mechanisms were in place and none worked when needed.

PostgreSQL example of continuous archiving and a point-in-time restore:

```text
# postgresql.conf (primary)
wal_level = replica
archive_mode = on
archive_command = 'wal-g wal-push %p'     # ship WAL to object storage

# Restore to just before an accidental DELETE at 14:07:30
restore_command = 'wal-g wal-fetch %f %p'
recovery_target_time = '2026-12-09 14:07:00+00'
recovery_target_action = 'promote'
```

## Failover mechanics and the hard problems

- **Detection**: automated health signals ([health checks](/chapters/health-checks)) with enough hysteresis not to fail over on a blip. A false failover is itself an outage.
- **Decision**: fully automatic for AZ-level events; for a region failover many teams keep a **human in the loop**, because failing over costs data (async replication lag) and failing back is hard.
- **Split brain**: two sites both believe they are primary and accept writes. Prevent with fencing, quorum and a single authority ([leader election and consensus](/chapters/leader-election-consensus), [quorum](/chapters/quorum)).
- **Traffic switch**: DNS failover is slow and unreliable if clients and resolvers cache beyond TTL; global load balancers, anycast or a CDN layer switch faster. Lower TTLs *before* you need them.
- **Failback**: returning to the primary region requires reverse replication and reconciliation of data written during the failover. Plan it explicitly.
- **Dependencies**: DNS provider, identity provider, CI/CD, secrets ([secrets management](/chapters/secrets-management)), container registry, observability and the runbooks themselves must be available in the DR scenario. If your runbook lives in the wiki hosted in the failed region, you have a problem.
- **Capacity**: the DR site must absorb the full load, with quotas pre-approved in the cloud provider; "we'll scale up when needed" fails when everyone in the region does the same.
- **Cold caches and stale data**: expect a thundering herd on the database after failover (see [cache stampede](/chapters/cache-stampede)); use [load shedding](/chapters/load-shedding) and gradual traffic ramp.
- **Message systems**: queues and streams replicate asynchronously; consumers must tolerate replays and duplicates ([idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers)).

## Practising: the plan is the drill

A DR plan includes: scope and tiers with RTO/RPO per service, architecture of the DR site, roles and escalation (who declares a disaster), step-by-step **runbooks** with commands, communication templates (status page, customers, regulators), and a failback procedure.

Then exercise it: tabletop walkthroughs, restore drills, full **game days** where you fail a region (or simulate it), and chaos experiments. Measure achieved RTO/RPO, fix findings, repeat at least yearly and after major architecture changes. Compliance regimes (SOC 2, ISO 27001, PCI DSS, HIPAA) typically require documented and tested DR/backup procedures.

## Real-world examples

- **GitLab (Jan 2017)**: an engineer ran `rm -rf` on the wrong database host during replication troubleshooting; `pg_dump` backups had silently been failing and snapshot and replication safeguards did not cover the case. About six hours of data were lost. Their public postmortem made backup verification a standard lesson.
- **AWS us-east-1 outages** (for example 2017 S3 and 2021): services pinned to a single region went down, whereas those with tested multi-region failover coped; many discovered that their failover depended on us-east-1 control planes.
- **Code Spaces (2014)**: an attacker with access to the AWS console deleted data and backups stored in the same account and the company shut down: the case for separate accounts and immutable backups.
- **OVHcloud Strasbourg fire (2021)**: customers whose backups were in the same building as the primaries lost both, so backups need physical and logical separation.
- **Netflix** regularly evacuates an entire AWS region to practise regional failover (Chaos Kong), and runs active-active across regions so failover is routine.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Synchronous cross-region replication | RPO = 0 | Higher write latency, availability coupled to the link |
| Asynchronous replication | Fast writes | Possible data loss (RPO > 0) equal to the lag |
| Warm standby / active-active | Low RTO | You pay for idle or duplicated capacity and complexity |
| Backup and restore only | Cheap | Long RTO; restore time grows with data size |
| Automatic region failover | Fast | False positives, data loss, split-brain risk |
| Manual failover | Deliberate | Slower, depends on people being available |
| Long retention | Survives slow corruption | Storage cost, privacy and deletion obligations |
| Frequent drills | Real confidence | Engineering time and some risk |

## Common pitfalls

- **Never testing restores**, so the first real restore finds the corrupt, incomplete or key-less backup.
- **Treating replication or RAID as backup.**
- **Backups in the same account, region or credential domain** as production.
- **RTO/RPO numbers that nobody measured or agreed with the business.**
- **Forgetting everything around the database**: secrets, configs, DNS, certificates, object storage, queues, third-party integrations, and the people and tools needed to run the recovery.
- **No failback plan** or no plan for data written in the DR site.
- **Runbooks that are stale or live in the failed system.**
- **Region-pinned dependencies** (a control plane, an IAM endpoint, a single-region SaaS) hidden in the failover path.
- **Ignoring logical disasters**: bad deploys and bugs corrupt data in every region. Needs PITR, soft deletes, audit logs, and [database migration](/chapters/database-migrations) safety rather than only multi-region redundancy.
- **Quota and capacity surprises** in the DR region.
- **Backup of the database without the encryption keys** or without matching schema/application versions to read it.

## Interview questions

### Q: Define RPO and RTO and how they drive design.

RPO is the maximum acceptable data loss, in time; RTO is the maximum acceptable downtime. RPO decides how often data is captured or replicated (nightly backup, WAL shipping, synchronous replication). RTO decides how much infrastructure is pre-provisioned and automated (restore from backup, pilot light, warm standby, active-active). Both come from business impact and cost, per service tier.

### Q: Why isn't replication a backup?

Replication propagates every change including mistakes and corruption; a bad `DELETE` or ransomware encryption reaches the replicas within seconds. Backups are point-in-time, versioned, and ideally immutable and stored separately, so you can return to a state before the damage. Replication gives availability; backups give recoverability.

### Q: How would you design DR for a service needing RPO 1 minute and RTO 15 minutes?

Continuous replication to a second region (async replication or WAL shipping, lag monitored and alarmed below 1 min), a warm standby with the application stack running scaled down, infrastructure as code and automated failover runbooks, pre-reserved capacity, low DNS TTL or a global load balancer, plus separate immutable backups for logical corruption. Rehearse failover quarterly and measure achieved RTO/RPO.

### Q: What is split brain and how do you avoid it during failover?

Two sites both act as primary and accept diverging writes. Avoid it with fencing (make sure the old primary cannot write: revoke its storage access or power it off), quorum-based leader election, and a single source of authority for who is primary, plus requiring the old primary to rejoin as a replica after reconciliation.

### Q: How do you know your backups work?

Restore them, regularly and automatically: restore into a sandbox, run integrity checks (checksums, `pg_amcheck`, row counts, application smoke tests), time the restore, and alert if a backup job fails or the size changes abnormally. Monitor backup age against the RPO.

### Q: A bad migration corrupted data and it was noticed 3 hours later. What do you do?

HA does not help; the corruption is replicated. Stop writes to limit damage, restore a copy of the database to a point before the migration using PITR into a separate instance, then reconcile: either swap over (losing writes since) or extract the affected rows and merge them back into production. Decide using the RPO and business priorities, then write a postmortem and add migration safeguards.

### Q: Active-active across regions gives RTO of zero. What's the catch?

Data. Writes in two regions need either a single-writer per partition (users pinned to a home region), synchronous cross-region consensus (latency), or conflict resolution (CRDTs, last-write-wins with data loss risk). Plus cost, operational complexity, and the need to run each region at enough spare capacity to absorb the other's traffic.

## Further reading

- AWS Well-Architected Framework, Reliability Pillar, and the whitepaper "Disaster Recovery of Workloads on AWS: Recovery in the Cloud".
- Google SRE Book, chapter "Data Integrity: What You Read Is What You Wrote".
- GitLab, "Postmortem of database outage of January 31".
- PostgreSQL docs, "Continuous Archiving and Point-in-Time Recovery (PITR)".
- NIST SP 800-34, *Contingency Planning Guide for Federal Information Systems*.
- Kleppmann, *Designing Data-Intensive Applications*, chapters 5 and 9 (replication, failover, split brain).

## Hands-on practice

Do a real backup-and-restore drill on a small database and measure your actual RPO and RTO instead of guessing them. This is the chapter's core idea: a backup you have never restored is a hope, and RPO/RTO are measured numbers.

### Setup

Docker is the simplest way to get Postgres:

```bash
docker run -d --name dr-lab -e POSTGRES_PASSWORD=pw -p 5440:5432 postgres:17
export PGPASSWORD=pw
```

### Steps

1. Create a table `orders` and insert 100000 rows with `generate_series`.
2. Write a script `writer.js` (Node.js 24 plus `pg`, or just `psql` in a loop) that inserts one row with `now()` every 100 ms and logs the last id it committed.
3. Take a logical backup every minute: `docker exec dr-lab pg_dump -U postgres -Fc postgres > backup-$(date +%s).dump`. Keep a note of when each one finished.
4. While the writer runs, simulate the disaster: `docker rm -f dr-lab`.
5. Start a fresh container on port 5441, restore the newest dump with `pg_restore`, and time it with `time`.
6. Compare the latest id in the restored data with the last id the writer logged to compute data lost (your measured RPO), and add the time from failure to a working query (your measured RTO).
7. Write a one-page runbook listing the exact commands, in order, that someone could follow at 3 a.m.

### Done when

- [ ] You have a measured RPO in seconds and RTO in seconds or minutes, with the evidence.
- [ ] The restored database passes a row count and a checksum query against the last known good value.
- [ ] The runbook is complete enough that a teammate could execute it.
- [ ] You can state which requirement (for example RPO under 5 s) your setup fails and what you would change.

### Stretch

- Enable WAL archiving and do a point-in-time recovery to a chosen timestamp.
- Add a nightly "restore into scratch and verify" script.
