---
title: Distributed Locking
slug: distributed-locking
category: distributed-systems
order: 6
must: true
xp: 20
summary: Mutual exclusion across processes and machines using leases, Redis, database locks or consensus stores, and why a lease without a fencing token is not safe.
readingMinutes: 17
exercises: []
---

## TL;DR

- A **distributed lock** gives at most one process (across many machines) access to a resource at a time: run a cron job once, process an order once, update a shared record safely, elect a worker.
- It is much harder than an in-process mutex, because of **partial failure**: the holder can crash, hang in a GC pause, or be partitioned away, and the system cannot tell "dead" from "slow". So locks are **leases** with a TTL (time to live) that expire automatically.
- A lease can expire while the holder is still running. Then two processes believe they hold the lock. The fix is a **fencing token**: a monotonically increasing number issued with each lock grant, checked by the protected resource, which rejects writes carrying an older token.
- Implementation options: a **database** (row lock, advisory lock, unique row), **Redis** (`SET key value NX PX ttl`, Redlock debated), or a **consensus store** such as ZooKeeper or etcd (ephemeral nodes, leases, revisions). Choose by the correctness you need.
- Two purposes: **efficiency** (avoid doing work twice; occasional duplicates are fine) versus **correctness** (duplicates corrupt data). For correctness, you need fencing or, better, make the operation [idempotent](/chapters/idempotency) or use [optimistic concurrency](/chapters/optimistic-vs-pessimistic-locking) so the lock is not the only line of defence.

## Why a normal lock is not enough

Within one process, a mutex works because the OS knows whether the holder is alive and memory is shared. Across machines:

- No shared memory: coordination is by messages that can be lost, delayed or duplicated.
- No reliable failure detector: a timeout cannot tell a crashed node from a slow one ([timeouts, retries and circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
- Clocks differ and drift, and processes pause (garbage collection, VM migration, swapping) for arbitrary time.

Typical use cases:

1. **Singleton jobs**: only one instance of N runs the nightly billing job.
2. **Preventing double processing**: two workers must not both ship the same order.
3. **Resource exclusivity**: one writer to a file or external API at a time, or rate-limited third-party calls.
4. **Leader election**: a long-held lock *is* a leader ([leader election and consensus](/chapters/leader-election-consensus)).
5. **Critical sections around read-modify-write** on shared data when you lack a transaction.

First ask whether you need a lock. Alternatives are often better: a single-partition queue consumer ([message ordering](/chapters/message-ordering)), a unique constraint, a conditional update (`UPDATE ... WHERE version = ?`), or an idempotency key ([idempotency](/chapters/idempotency)).

## Properties of a good distributed lock

- **Mutual exclusion (safety)**: at most one holder at any time.
- **Deadlock freedom (liveness)**: if a holder dies, the lock is eventually released (TTL or session expiry).
- **Fault tolerance**: the lock service survives node failures, so it needs replication, which in turn means consensus or a quorum ([quorum](/chapters/quorum)).
- **Fairness / no starvation** (optional): waiters acquire in order.
- **Reentrancy** (optional): the same owner can re-acquire.
- **Owner safety**: only the owner can release (compare the value before deleting).

## The lease and its fatal flaw

Because holders can disappear, a lock must expire: a **lease** (lock plus TTL). The holder must finish before expiry or renew ("heartbeat", "watchdog") it periodically. Now consider this timeline:

```mermaid
sequenceDiagram
    participant A as Client A
    participant L as Lock service
    participant B as Client B
    participant S as Storage
    A->>L: acquire lock (TTL 10s)
    L-->>A: granted (token 33)
    Note over A: long GC pause or network stall
    Note over L: lease expires after 10s
    B->>L: acquire lock
    L-->>B: granted (token 34)
    B->>S: write data (token 34)
    S-->>B: ok
    Note over A: wakes up, still thinks it holds the lock
    A->>S: write data (token 33)
    S-->>A: rejected: token 33 is older than 34
```
*Figure: with fencing tokens, the storage rejects the stale holder. Without tokens, A's late write would overwrite B's and corrupt the data.*

The lock service did nothing wrong: the lease expired as designed. The bug is that A cannot know its lease expired, since a pause can strike *after* the last check and *before* the write. No amount of "check the lock is still held, then write" in the client fixes this, because the pause can happen between the check and the write.

### Fencing tokens

The lock service returns a number that increases with every grant (a counter, a ZooKeeper `zxid` or node version, an etcd revision). Every operation on the protected resource carries the token, and the **resource** remembers the highest token seen and rejects anything lower.

```js
// The protected resource enforces ordering, not the client.
class FencedStore {
  constructor() { this.maxToken = 0; this.data = new Map(); }
  write(key, value, token) {
    if (token < this.maxToken) throw new Error(`stale token ${token} < ${this.maxToken}`);
    this.maxToken = token;
    this.data.set(key, value);
  }
}
```

In SQL terms: `UPDATE accounts SET balance = $1, fence = $2 WHERE id = $3 AND fence <= $2`. If the resource cannot check a token (a third-party API, an external email service), a lease-based lock cannot give strict safety, and you need idempotency instead.

## Implementations

### 1. Database locks

If the data you protect is in the database already, use its mechanisms; the DB is the single source of truth.

- **Row lock**: `SELECT ... FOR UPDATE` inside a transaction ([optimistic vs pessimistic locking](/chapters/optimistic-vs-pessimistic-locking), [ACID transactions](/chapters/acid-transactions)). The lock lives until commit or rollback; if the connection dies the DB releases it.
- **Advisory locks** (PostgreSQL): `SELECT pg_try_advisory_lock(key)` locks an arbitrary application-defined number; `pg_advisory_xact_lock` releases at transaction end. Session-level advisory locks vanish when the connection closes, which is a natural "lease". Beware connection poolers in transaction mode, which break session-level locks ([connection pooling](/chapters/connection-pooling)).
- **Lock table with unique key**: `INSERT INTO locks(name, owner, expires_at) ...` on conflict fail; release by delete; reap expired rows. Add a `version` column that increments per acquire to serve as a fencing token.
- **`SELECT ... FOR UPDATE SKIP LOCKED`**: lets workers grab different rows of a job table without blocking each other, a common queue implementation ([async processing and background jobs](/chapters/async-processing-background-jobs)).

Pros: simple, transactional with your data, no extra infrastructure. Cons: the database becomes the coordination bottleneck, and a single primary is a failure point (after failover, async replicas may have lost lock rows).

### 2. Redis

The standard single-instance recipe, as in Node.js:

```js
const crypto = require("crypto");

async function acquire(redis, name, ttlMs) {
  const token = crypto.randomUUID();            // unique owner id
  // NX = only if absent, PX = expire in ms: one atomic command
  const ok = await redis.set(`lock:${name}`, token, { NX: true, PX: ttlMs });
  return ok ? token : null;
}

// Release only if we still own it: check-and-delete must be atomic -> Lua script.
const RELEASE = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end`;

async function release(redis, name, token) {
  return redis.eval(RELEASE, { keys: [`lock:${name}`], arguments: [token] });
}

async function withLock(redis, name, ttlMs, fn) {
  const token = await acquire(redis, name, ttlMs);
  if (!token) throw new Error("lock busy");
  try { return await fn(); }
  finally { await release(redis, name, token); }
}
```

Why each piece matters:

- `SET ... NX PX` is a single atomic command. Doing `SETNX` then `EXPIRE` separately can leave a lock with no expiry if the client crashes in between.
- The random value identifies the owner. Without the compare in the release script, client A, whose lease expired and was re-granted to B, would `DEL` B's lock.
- The TTL guarantees eventual release, but must exceed worst-case work time, or be renewed by a watchdog.

Weaknesses of single-node Redis: if it fails over to a replica (replication is asynchronous), the new primary may not have the lock key, so a second client can acquire it: two holders. Redis also has no built-in fencing token (you can add one with `INCR` in the same Lua script).

**Redlock** is Redis's proposed algorithm: acquire the lock on a majority of N (usually 5) independent Redis instances, within a validity time computed from elapsed time and clock drift. It tolerates a minority failing. It is **controversial**: Martin Kleppmann argued that it depends on timing assumptions (bounded clock drift, bounded pauses) and provides no fencing tokens, so it is unsafe for correctness locks; Salvatore Sanfilippo (antirez) replied that its assumptions are reasonable in practice. The sensible summary: Redis locks are fine for **efficiency** purposes; for **correctness**, use a consensus system plus fencing, or avoid needing a lock.

### 3. ZooKeeper and etcd (consensus-backed)

These replicate through consensus ([leader election and consensus](/chapters/leader-election-consensus)), so the lock state survives node failure and is linearizable ([CP](/chapters/cap-theorem), [strong consistency](/chapters/strong-vs-eventual-consistency)).

- **ZooKeeper recipe**: each contender creates an **ephemeral sequential** znode under `/locks/job`. The one with the lowest sequence number holds the lock; others **watch only their immediate predecessor** (avoiding a thundering herd) and wake when it disappears. If a client's session dies, its ephemeral znode is removed automatically, which is the lease. The znode's `zxid`/sequence works as a fencing token.
- **etcd**: create a **lease** with a TTL, attach a key to it with a transaction "create only if absent", and keep the lease alive with heartbeats. The key's `mod_revision` is a monotonic fencing token. etcd's `concurrency` package provides `Mutex` and `Election`.
- **Consul** offers sessions with TTLs and `acquire` semantics on KV keys.

Pros: strong safety, built-in lease/session semantics, fencing-friendly revisions. Cons: extra infrastructure to run and secure; each lock operation is a consensus write (milliseconds, and limited throughput); sessions still expire during pauses, so fencing is still required for strict safety.

### Comparison

| Option | Safety | Throughput | Extra infra | Fencing token | Good for |
|--------|--------|------------|-------------|---------------|----------|
| Single Redis (`SET NX PX`) | Weak across failover | Very high | Often already present | Add via `INCR` | Efficiency locks, rate-limited jobs |
| Redlock (5 Redis) | Debated, timing-dependent | High | 5 instances | None built in | Efficiency, not strict correctness |
| Postgres row or advisory lock | Strong (single primary) | Moderate | None if you use Postgres | Version column | Locks tied to data already in the DB |
| ZooKeeper / etcd / Consul | Strong (consensus) | Lower | Yes | Yes (zxid, revision) | Leader election, correctness-critical coordination |

```mermaid
flowchart TD
    Q{"What is the lock protecting?"}
    Q -->|"Avoiding duplicate work,<br/>duplicates are harmless"| E["Efficiency lock:<br/>Redis SET NX PX is fine"]
    Q -->|"Data in your own DB"| D["Use the DB: FOR UPDATE,<br/>advisory lock, conditional UPDATE"]
    Q -->|"Correctness across services"| C{"Can the resource check<br/>a fencing token?"}
    C -->|Yes| Z["ZooKeeper / etcd lock<br/>+ fencing token"]
    C -->|No| I["Make the operation idempotent<br/>or redesign (queue, single writer)"]
```
*Figure: choosing a locking approach by what is at stake.*

## Operational concerns

- **Choose TTL carefully**: too short and healthy long jobs lose the lock; too long and a crash blocks everyone for the whole TTL. Use a moderately short TTL plus **renewal** (a watchdog that extends the lease while the work is alive, and aborts the work if renewal fails).
- **Retry with jitter**: waiters should back off randomly, not spin, or they hammer the lock service.
- **Timeouts on acquisition**: never wait forever; return an error or skip the job.
- **Lock granularity**: lock the narrowest key (`order:123`, not `orders`). Coarse locks serialize everything and kill throughput.
- **Avoid nested locks** and acquire in a consistent global order to prevent distributed deadlocks.
- **Monitor**: lock wait time, hold time, acquire failures, expired-while-held events.
- **Clock use**: rely on the lock service's TTL, not on comparing wall-clock times between machines.
- **On failover of the lock store**, assume locks may be duplicated; fencing or idempotency is the safety net.

## Real-world examples

- **Cron-style singleton jobs** in horizontally scaled services: a scheduler like Quartz in clustered mode or a Kubernetes `CronJob` with `concurrencyPolicy: Forbid`; or a Redis/Postgres lock so only one pod runs the nightly report. See [horizontal vs vertical scaling](/chapters/horizontal-vs-vertical-scaling).
- **Kubernetes leader election** uses a `Lease` object in etcd, renewed periodically; controllers and schedulers that must have one active instance use it.
- **Google Chubby** (the inspiration for ZooKeeper) is a coarse-grained lock service used for leader election in Bigtable and GFS, with sequencers acting as fencing tokens.
- **HBase and Kafka** historically used ZooKeeper for master election and metadata; Kafka now uses its own Raft-based KRaft.
- **Ticket and seat booking**: a short lock (or a conditional update) on `show:123:seat:A7` while payment completes, with a hold that expires so abandoned carts free the seat.
- **Payment processing**: lock per account or per idempotency key to serialise concurrent requests, backed by [idempotency keys](/chapters/idempotency) as the real safety net.
- **Cache stampede protection**: a per-key lock so only one request rebuilds an expired entry ([cache stampede](/chapters/cache-stampede)).
- **Schema migrations**: tools take an advisory lock so only one instance runs migrations at a time ([database migrations](/chapters/database-migrations)).

## Trade-offs

- **Safety vs liveness**: leases give liveness (no deadlock on crash) but allow two believers when they expire early; indefinite locks give safety but can block forever.
- **Simplicity vs strength**: Redis is trivial and fast but weak across failover; consensus stores are correct but heavier.
- **Throughput vs exclusivity**: every lock serialises work on a key; hot locks cap throughput ([hot keys](/chapters/hot-keys)). Prefer partitioning work so each partition has one owner.
- **Lock vs lock-free**: optimistic concurrency (versions, compare-and-swap) has no holder to crash, and wins when conflicts are rare; locks win when conflicts are frequent or work is expensive to repeat.
- **Another dependency**: the lock service becomes a critical dependency; if it is down, do you fail closed (stop work) or fail open (risk duplicates)? Decide deliberately ([graceful degradation](/chapters/graceful-degradation)).

## Common pitfalls

1. **No TTL**: a crashed holder blocks everyone forever.
2. **Releasing someone else's lock** by deleting without checking the owner value.
3. **`SETNX` then `EXPIRE` as two steps**: a crash between them leaves an immortal lock.
4. **Assuming the lease still holds** after a slow call or a pause. Always assume it may have expired, and use fencing or idempotency.
5. **TTL shorter than the work**, with no renewal, so duplicates run.
6. **Using Redlock or a single Redis for correctness** without fencing.
7. **Locking inside a transaction on a pooled connection** incorrectly: session-level advisory locks held by a connection that returns to the pool.
8. **Clock-based expiry compared across machines.**
9. **Coarse locks** that serialize unrelated work.
10. **Using locks to fix a missing constraint**: a unique index or conditional update is simpler and safer.
11. **Spin-wait without backoff**, hammering Redis or the database.

## Interview questions

**1. How would you ensure only one instance runs a scheduled job in a 10-instance service?**
Acquire a lock before running: Redis `SET lock NX PX ttl` with a unique value, or a Postgres advisory lock, or a leader elected via etcd. Release with an owner check, keep a TTL for crash safety, and make the job idempotent in case of rare duplicates.

**2. Why does a distributed lock need a TTL, and what problem does the TTL cause?**
Without it, a crashed holder blocks the lock forever. With it, a slow or paused holder may lose the lock while still running, so two processes act at once.

**3. What is a fencing token and how does it fix that?**
A monotonically increasing number issued on each grant. The protected resource tracks the highest token seen and rejects lower ones, so a stale holder's late writes are refused. The check must happen at the resource, not the client.

**4. How do you implement a Redis lock correctly?**
`SET key randomValue NX PX ttl` (atomic), and release with a Lua script that deletes only if the value matches. Add watchdog renewal for long tasks, and accept it is an efficiency lock because failover can lose the key.

**5. What is Redlock and what is the criticism?**
Acquire on a majority of independent Redis nodes within a computed validity time. Critics (Kleppmann) note it assumes bounded clock drift and pauses and gives no fencing token, so it is unsafe for correctness. Defenders say the assumptions are practical. Use consensus systems plus fencing for strict safety.

**6. How does ZooKeeper implement a lock?**
Ephemeral sequential znodes: lowest sequence holds the lock, each waiter watches its predecessor, and a client crash deletes its ephemeral node automatically. Linearizable and consensus-backed.

**7. Locks vs optimistic concurrency?**
A lock blocks others while you work; optimistic concurrency lets everyone try and rejects conflicting commits (version check). Optimistic suits low contention and has no crashed-holder problem. See [optimistic vs pessimistic locking](/chapters/optimistic-vs-pessimistic-locking).

**8. Can a distributed lock guarantee exactly-once processing?**
No. Pauses, expiry and retries mean duplicates are possible. Exactly-once effects come from idempotent operations or transactional checks at the resource. The lock reduces duplicates but is not the guarantee.

**9. What happens to a Postgres advisory lock if the app crashes?**
Session-level advisory locks are released when the connection ends, so a crashed process frees its lock when the DB notices the connection is gone (may take TCP keepalive time). Transaction-level ones release at commit or rollback.

**10. How do you avoid deadlocks across services?**
Use TTLs so no lock is held forever, acquire locks in a global order, avoid nesting, time out acquisitions, and prefer a single narrow lock per operation.

## Further reading

- Martin Kleppmann, *How to do distributed locking* (blog) and *DDIA* chapter 8 ("The Trouble with Distributed Systems": process pauses, fencing tokens).
- Redis documentation: *Distributed Locks with Redis* (Redlock) and antirez's reply.
- Mike Burrows, *The Chubby Lock Service for Loosely-Coupled Distributed Systems* (OSDI 2006).
- ZooKeeper recipes (locks) and etcd `concurrency` package docs.
- PostgreSQL docs: explicit locking, advisory locks, `SKIP LOCKED`.
- Related chapters: [leader election and consensus](/chapters/leader-election-consensus), [optimistic vs pessimistic locking](/chapters/optimistic-vs-pessimistic-locking), [idempotency](/chapters/idempotency), [CAP theorem](/chapters/cap-theorem).

## Hands-on practice

You will build a Redis lock with a TTL, show how a paused client can wrongly believe it still holds the lock, and then fix it with a fencing token checked by the resource. This exercises the chapter's main warning: a lock with a lease is not safe on its own without fencing.

### Setup

- Node.js 24 and Docker. Start Redis: `docker run -d --name redis -p 6379:6379 redis:7`.
- In a folder `lock-lab`: `npm init -y && npm i redis`. Files: `lock.js`, `storage.js`, `client.js`.

### Steps

1. In `lock.js`, acquire with `SET lock:job <token> NX PX 2000` where `token` is a random UUID. Release with a Lua script that deletes the key only if its value equals your token.
2. Write a `storage.js` HTTP server that holds a file-like value and accepts `PUT /data` with a body. At first it accepts every write.
3. In `client.js`, acquire the lock, then simulate a long pause (`await sleep(3000)`, longer than the TTL), then write to storage. Start a second client during the pause that acquires the (now expired) lock and writes.
4. Observe that the stale client overwrites the newer client's data. Record the order of events in a short log.
5. Add a fencing token: use `INCR fence:job` on every successful acquire and send the number with each `PUT`. Make storage remember the highest token seen and reject lower ones with `409`.
6. Rerun the scenario and confirm the stale write is now rejected.

### Done when

- [ ] Two clients never both succeed in `SET NX` while the first lock is unexpired.
- [ ] Releasing with the wrong token does not delete another client's lock.
- [ ] Without fencing, the paused client's late write lands; with fencing it gets `409`.
- [ ] Your log shows the token numbers for both clients.

### Stretch

- Add a renewal loop that extends the TTL while the work runs, and explain why it still does not remove the need for fencing.
- Compare with a Postgres advisory lock (`SELECT pg_try_advisory_lock(42)`) and note what happens when the client dies.
