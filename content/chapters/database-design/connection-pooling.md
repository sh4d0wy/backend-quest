---
title: Connection Pooling
slug: connection-pooling
category: database-design
order: 10
must: true
xp: 20
summary: Reuse a bounded set of database connections instead of opening one per request, and size the pool so the database stays fast under load.
readingMinutes: 19
exercises: []
---

## TL;DR

- Opening a database connection is **expensive** (TCP, TLS, authentication, and in Postgres a whole new server process) and the database can only serve a **limited number** of them. A **connection pool** keeps a bounded set of open connections and lends them out to requests.
- A bigger pool is **not** a faster pool. Past a small number (roughly cores x 2 plus disk parallelism on the DB server), more connections just cause contention. Size from the *database's* capacity, not from the number of app threads or requests.
- Always **release** connections (`finally`), set **timeouts** (acquire, idle, statement), and keep transactions short: a leaked or held connection is the commonest cause of "the app froze".
- With many app instances, serverless functions or Postgres, put an **external pooler** (PgBouncer, RDS Proxy, Supavisor) in front. Know its modes: **transaction pooling** gives the best multiplexing but breaks session state (session-level advisory locks, `SET`, `LISTEN`, some prepared-statement setups).
- Capacity rule: `instances x pool size <= database max connections - headroom`. Exhausting it shows up as queueing, timeouts and `too many clients` errors.

## Why pooling exists

Without a pool, each request does: DNS lookup, TCP handshake, TLS handshake, authentication, session setup, query, close. That setup costs several milliseconds to tens of milliseconds, often more than the query itself.

On the server side it is worse. **PostgreSQL forks one OS process per connection** (a few MB of memory each, plus per-process caches and catalog lookups), and `max_connections` defaults to 100. MySQL uses a thread per connection and is more tolerant but still has limits (`max_connections` default 151). Thousands of mostly idle connections waste memory and make the scheduler, lock manager and snapshot computation slower.

A pool fixes both sides: connections are created once, reused thousands of times, and capped.

```mermaid
flowchart LR
    subgraph App["Node.js process"]
        R1["request 1"]
        R2["request 2"]
        R3["request 3"]
        R4["request 4 (waits)"]
        P["Pool: max 3 connections"]
        R1 --> P
        R2 --> P
        R3 --> P
        R4 -. "queued until a connection is released" .-> P
    end
    P --> C1["conn 1"]
    P --> C2["conn 2"]
    P --> C3["conn 3"]
    C1 --> DB[("PostgreSQL")]
    C2 --> DB
    C3 --> DB
```
*Figure: many requests share a few long-lived connections; extra requests queue inside the pool instead of piling onto the database.*

## How a pool works

A pool is a small state machine around three sets: **idle** connections, **in-use** connections and **waiters** (requests waiting for one).

1. `acquire()`: if an idle connection exists, health-check (optionally) and return it. Else if `in-use + idle < max`, open a new one. Else enqueue the caller, with an **acquire timeout**.
2. The caller runs queries on that connection.
3. `release()`: the connection returns to idle (after a reset, e.g. rolling back an open transaction) or hands directly to the first waiter.
4. Background: close connections idle too long (**idle timeout**), cap total lifetime (**max lifetime**, so connections rebalance after failovers, and DNS or credentials rotations take effect), remove broken ones, and keep a **minimum** warm.

The important property is **backpressure**: when the pool is full, new work waits (or fails fast) in the application, where it is cheap, instead of overwhelming the database.

## Using a pool in Node.js

Library: `pg` (`Pool`), `mysql2` (`createPool`), `knex`/`Prisma`/`Drizzle` (wrap those). Defaults worth knowing for `pg`: `max` = 10, `idleTimeoutMillis` = 10000, `connectionTimeoutMillis` = 0 (**wait forever** for a connection unless you set it). For `mysql2`: `connectionLimit` = 10, `queueLimit` = 0 (unbounded queue).

```js
import pg from "pg";

const pool = new pg.Pool({
  host: process.env.PGHOST,
  max: 10,                        // sized from DB capacity, see below
  idleTimeoutMillis: 30_000,      // close connections idle this long
  connectionTimeoutMillis: 2_000, // fail fast if no connection frees up (default is no timeout)
  maxLifetimeSeconds: 1800,       // recycle long-lived connections (newer pg-pool versions)
  statement_timeout: 5_000,       // server-side cap per statement, ms
  idle_in_transaction_session_timeout: 10_000,
});

// Prevent an unhandled 'error' on an idle client from crashing the process.
pool.on("error", (err) => console.error("idle client error", err));

// 1. One-off query: the pool acquires and releases for you. Preferred when you can.
const { rows } = await pool.query("SELECT id, email FROM users WHERE id = $1", [id]);

// 2. Transaction: you MUST use the same connection for all statements, and ALWAYS release.
async function placeOrder(userId, items) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [order] } = await client.query(
      "INSERT INTO orders (user_id) VALUES ($1) RETURNING id", [userId]);
    for (const it of items) {
      await client.query(
        "INSERT INTO order_items (order_id, sku, qty) VALUES ($1, $2, $3)",
        [order.id, it.sku, it.qty]);
    }
    await client.query("COMMIT");
    return order.id;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release(); // forgetting this leaks the connection forever
  }
}
```

Two classic Node mistakes visible here:

- **`pool.query("BEGIN")` then `pool.query("INSERT ...")`**: the two calls may use *different* connections, so the transaction is meaningless. Transactions require one checked-out `client`.
- **Skipping `release()` on an error path.** After `max` leaks the pool is empty and every request waits until `connectionTimeoutMillis` (or forever).

Also create **one pool per process**, at module scope, not per request. In frameworks with hot reload (Next.js dev), cache it on `globalThis` or you will open a new pool on every reload and hit `too many clients`.

## Sizing the pool

The surprising truth: **small pools are faster**. A database server with N CPU cores can truly run roughly N queries at once; beyond that, extra concurrent queries just time-slice, thrash caches and contend for locks. The HikariCP wiki ("About Pool Sizing") popularized the starting point:

```
connections = (core_count * 2) + effective_spindle_count
```

for the **database server** (SSD/cached workloads: use the lower end). A 4-core DB server is happy with maybe 10-20 active connections, not 200. This is a *starting point* to benchmark from, not a law.

Then apply **Little's law** to your own traffic:

```
connections_in_use ≈ requests_per_second x average_connection_hold_time
```

If you serve 500 req/s and each holds a connection for 10 ms, you need about 5 connections on average. If a request holds a connection for 200 ms (because it also calls an HTTP API inside its transaction), you need 100, and the real fix is to shorten the hold time, not grow the pool.

The fleet-wide budget is the binding constraint:

```
(app instances) x (pool max) + (workers, cron, migrations, admin) <= max_connections - reserved
```

Ten Node instances with `max: 20` is 200 connections: already over Postgres's default 100. Autoscaling multiplies this: **scaling out the app can take down the database**.

```mermaid
flowchart TD
    A["Pool exhaustion symptoms: acquire timeouts, rising latency"] --> B{"Are connections held while doing non-DB work?"}
    B -- "yes" --> C["Shorten holds: release before HTTP calls, no transactions around slow work"]
    B -- "no" --> D{"Any leaks? in-use count never returns to idle"}
    D -- "yes" --> E["Fix missing release, add idle_in_transaction timeout"]
    D -- "no" --> F{"DB CPU saturated or queries slow?"}
    F -- "yes" --> G["Pool is not the bottleneck: fix queries and indexes, or scale the DB; a bigger pool makes it worse"]
    F -- "no" --> H["Raise pool size moderately, within the fleet budget, or add an external pooler"]
```
*Figure: diagnosing pool exhaustion. Growing the pool is the last resort, not the first.*

## External poolers: PgBouncer, RDS Proxy, Supavisor

An in-process pool is per application instance. When you have dozens of instances, serverless functions (each cold start opens its own connections), or multiple services sharing a database, in-process pools add up to too many server connections. An **external pooler** sits between all clients and Postgres: thousands of client connections are multiplexed over a few dozen server connections.

```mermaid
flowchart LR
    A1["App instance 1: pool of 10"] --> PB
    A2["App instance 2: pool of 10"] --> PB
    L1["Lambda / serverless x 500"] --> PB
    PB["PgBouncer: 1000+ client connections"] -- "multiplexes onto ~30 server connections" --> PG[("PostgreSQL")]
```
*Figure: an external pooler turns many client connections into a few real server connections.*

PgBouncer pooling modes:

| Mode | Server connection is held for | Multiplexing | What breaks |
|------|-------------------------------|--------------|-------------|
| **Session** | the whole client session | little (like no pooler, but caps and reuses) | nothing |
| **Transaction** | one transaction | **high**; the usual choice | session state: `SET` (without `LOCAL`), session-level advisory locks, `LISTEN/NOTIFY`, temp tables, `WITH HOLD` cursors; named prepared statements historically (PgBouncer 1.21+ supports protocol-level prepared statements in transaction mode when `max_prepared_statements` is set) |
| **Statement** | one statement | highest | multi-statement transactions are not allowed |

Practical guidance:

- Use **transaction mode** for web workloads and avoid session state; use `SET LOCAL` and `pg_advisory_xact_lock` (transaction-scoped) instead of their session versions.
- Run migrations, `LISTEN/NOTIFY` listeners and `pg_dump` through a **direct** connection, not the pooler.
- **Prisma** needs `?pgbouncer=true` with PgBouncer in transaction mode; some ORMs use named prepared statements by default. `node-postgres` uses unnamed statements unless you pass a `name`.
- Managed options: **AWS RDS Proxy**, **Supabase Supavisor** and Neon's built-in pooler, **Azure** built-in PgBouncer, **Cloud SQL** managed connection pooling. For MySQL, **ProxySQL**; Vitess has its own.
- The pooler is another component to run, monitor and size (and another hop of latency, usually sub-millisecond). Run it redundantly.

## Serverless and short-lived runtimes

Functions-as-a-service ([serverless](/chapters/serverless)) break the "one pool per long-lived process" model: each concurrent invocation is its own process, so 500 concurrent Lambdas with a pool of 5 try to open 2500 connections. Mitigations:

- Set the in-function pool to **1** (`max: 1`) and reuse it across warm invocations (create the pool outside the handler).
- Put RDS Proxy / PgBouncer / a provider's pooler in front.
- Use HTTP-based database APIs (Neon serverless driver, PlanetScale, Supabase REST, Data API) that multiplex internally.
- Cap function concurrency so it cannot exceed the DB budget.

## Failure modes and resilience

- **Connection leak**: forgetting `release()`. Symptom: in-use count climbs and never drops; requests time out. Find with pool metrics and `pg_stat_activity` showing `idle in transaction`.
- **Pool starvation by long work**: a few slow endpoints hold every connection; fast endpoints queue behind them. Use separate pools (or limits) for slow reporting queries vs OLTP traffic (**bulkheads**).
- **Idle in transaction**: a transaction opened and then abandoned holds locks and blocks vacuum. Set `idle_in_transaction_session_timeout`.
- **Stale or broken connections**: after a database failover, a firewall idle timeout, or a restart, pooled connections are dead. Pools validate on checkout (`SELECT 1`/driver ping), set TCP keepalive, and recycle by max lifetime. In `pg`, a broken idle client emits `'error'` on the pool: handle it.
- **Thundering herd on restart**: all instances reconnect at once. Use jittered backoff and warm up gradually.
- **Deadlock between pool and work**: code that holds one connection and requests a second from the *same* pool (nested `pool.connect()` inside a transaction) can deadlock when all connections are each waiting for a second one. Pass the existing client down instead.
- **Queue growth without a bound**: with an unbounded wait queue, overload turns into huge latency instead of fast errors. Prefer a bounded queue and an acquire timeout so you shed load (return 503) early.

```js
// Expose pool health: wire these into metrics/alerts.
setInterval(() => {
  console.log({
    total: pool.totalCount,     // clients created
    idle: pool.idleCount,       // available now
    waiting: pool.waitingCount, // requests queued for a connection (alert if > 0 for long)
  });
}, 10_000);
```

## Real-world examples

- **HikariCP** (Java) is the de facto JDBC pool; its documentation argues for small, fixed-size pools and gave the sizing formula above.
- **Instagram and others on Postgres** put PgBouncer in front of their primaries, because per-process connection cost caps direct connections.
- **Supabase and Neon** ship a pooler by default and document two connection strings: pooled (transaction mode) for the app, direct for migrations and tools.
- **Rails** sizes `pool:` to the number of threads per process (Puma threads), and the common production incident is `ActiveRecord::ConnectionTimeoutError`: more threads than pool slots, or leaked connections.
- **Serverless on AWS**: RDS Proxy was introduced for the Lambda-connection-storm problem and also speeds up failover by holding client connections while the DB switches primaries.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Larger pool | Fewer waits at moderate load | More DB contention and memory; can reduce throughput; multiplies by instance count |
| Smaller pool | Protects the DB; higher throughput per connection | Queueing at spikes; needs timeouts and fast queries |
| External pooler (transaction mode) | Massive multiplexing; absorbs serverless fan-out | Session features unavailable; extra hop, extra component; subtle prepared-statement caveats |
| Session mode | Full compatibility | Little multiplexing |
| Long max lifetime | Fewer reconnects | Slower to pick up failovers/credential rotation |
| Per-workload pools (bulkheads) | One slow workload cannot starve others | More total connections to budget |

## Common pitfalls

- **Raising the pool size to fix slowness** when the real cause is slow queries, missing [indexes](/chapters/indexing), or connections held during non-DB work.
- **Not releasing on error paths**, or releasing twice.
- **Using `pool.query` for the statements of a transaction.**
- **No acquire timeout**, so overload becomes an unbounded pile of waiting requests.
- **Calling external APIs inside a transaction**, pinning a connection for the call's whole duration.
- **Opening a pool per request** (or per hot reload).
- **Forgetting the fleet-wide arithmetic** (instances x pool x autoscaling) and finding out at 3 a.m.
- **Session state through a transaction-mode pooler**: `SET timezone`, session advisory locks, `LISTEN`, temp tables behave unpredictably because the next statement may run on a different server connection.
- **Not handling the idle-client `'error'` event** in `pg`.
- **Running `max_connections` into the thousands** on Postgres instead of adding a pooler.

## Interview questions

### Q: Why use a connection pool? What happens without one?

Connection setup (TCP, TLS, auth, and a server process or thread on the DB) costs more than many queries, and each connection consumes server memory. Without a pool you pay setup per request and can exceed `max_connections` under load. A pool reuses connections and caps concurrency, giving backpressure: excess requests queue in the app instead of hurting the database.

### Q: How do you size a connection pool?

Start from the database, not the app: roughly `cores x 2 + spindles` active connections for the DB server, then benchmark. Check with Little's law (`rps x hold time`) how many you actually need, and divide the DB budget across all app instances (`instances x pool max` plus workers must stay under `max_connections`). Often the correct move is shortening connection hold time, not growing the pool.

### Q: Your service hangs and logs "timeout acquiring connection" but the database CPU is idle. What do you suspect?

A connection leak (missing `release` on an error path), connections held across slow non-DB work (HTTP calls inside transactions), transactions left `idle in transaction`, or a nested acquisition deadlock. Check pool stats (`idle`, `waiting`), `pg_stat_activity` for idle-in-transaction sessions, and review code paths around `pool.connect()`.

### Q: What is PgBouncer's transaction pooling mode, and what are its limitations?

The server connection is assigned to a client only for the duration of a transaction, then returned to the pool, so thousands of clients share few server connections. Limitations: anything relying on session state across transactions breaks: `SET` without `LOCAL`, session-level advisory locks, `LISTEN/NOTIFY`, temporary tables, cursors `WITH HOLD`, and (before PgBouncer 1.21 or without `max_prepared_statements`) named prepared statements.

### Q: Why can adding more connections make the database slower?

The DB has limited CPU, I/O and lock/latch resources. Beyond its parallelism, extra active connections add context switching, cache pressure, lock contention and snapshot overhead, so throughput flattens or drops while latency rises. Queueing excess work in a small pool is more efficient than letting it all run at once.

### Q: How do you handle database connections in AWS Lambda?

Each concurrent invocation is a separate process, so connections multiply with concurrency. Create the client outside the handler to reuse it across warm invocations, use a pool size of 1, cap function concurrency, and front the database with RDS Proxy or PgBouncer (or use an HTTP/data API). Keep migrations and admin tools on direct connections.

### Q: Why does a transaction in Node need `pool.connect()` rather than `pool.query()`?

Each `pool.query` call may check out a different connection, and a transaction lives on one connection. `BEGIN`, the statements and `COMMIT` must all run on the same client, which you acquire with `pool.connect()` and must `release()` in `finally`.

### Q: What is the relationship between pooling and isolation/locking?

A transaction pins one pooled connection from `BEGIN` to `COMMIT`, so long transactions, held row locks and [pessimistic locks](/chapters/optimistic-vs-pessimistic-locking) directly reduce effective pool capacity. At higher [isolation levels](/chapters/isolation-levels), snapshots held by long transactions also have a cost. Short transactions help both.

## Further reading

- HikariCP wiki, "About Pool Sizing" (and the linked "Oracle Real-World Performance" video on connection storms).
- PgBouncer documentation: pooling modes, `pool_mode`, `max_prepared_statements`, features not supported in transaction mode.
- `node-postgres` documentation: Pooling, Transactions (the `pool.query` vs `pool.connect` distinction).
- PostgreSQL wiki, "Number Of Database Connections".
- AWS documentation, "Using Amazon RDS Proxy with AWS Lambda".

## Hands-on practice

Observe connection exhaustion and fix it with a pool: hit Postgres from Node.js with one connection per request, watch it fail at `max_connections`, then compare with a bounded `pg.Pool`.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17 -c max_connections=20
mkdir pool && cd pool && npm init -y && npm i pg
```

### Steps

1. Write `server.mjs` with `node:http` whose handler creates `new Client()`, connects, runs `SELECT pg_sleep(0.2)`, and ends.
2. Fire 100 concurrent requests (`Promise.all` of `fetch`). Count how many return errors like `too many clients`.
3. Switch to a shared `new Pool({ max: 10 })` and `pool.query`. Rerun and count errors and total time.
4. Reduce to `max: 2` and observe the latency pattern (requests queue); set `connectionTimeoutMillis: 500` and see timeouts.
5. Show a leak: acquire with `pool.connect()` on an error path without `release()`, then watch the pool lock up.
6. Check server side with `SELECT count(*), state FROM pg_stat_activity GROUP BY state;` during the load.

### Done when

- [ ] The per-request-connection version produces connection errors.
- [ ] The pooled version completes all 100 requests with zero errors.
- [ ] You reproduced a pool leak and fixed it with `try/finally`.
- [ ] You can state why `max` should be small relative to `max_connections` and CPU cores.

### Stretch

- Put PgBouncer in transaction mode in front and see what breaks with session-level `SET`.
