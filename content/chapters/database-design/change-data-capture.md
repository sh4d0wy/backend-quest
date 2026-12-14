---
title: Change Data Capture (CDC)
slug: change-data-capture
category: database-design
order: 13
must: false
xp: 10
summary: Stream every committed row change out of a database, usually by reading its transaction log, to keep caches, search indexes and other services in sync.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Change Data Capture (CDC)** turns a database's committed changes (inserts, updates, deletes) into an ordered **stream of events** that other systems consume: search indexes, caches, analytics warehouses, other services.
- Three approaches: **log-based** (read the database's own transaction log; the standard answer), **trigger-based** (triggers write to a change table), and **query-based** (poll with `updated_at` or a version column). Log-based is lowest overhead, captures deletes and has the right ordering.
- Typical pipeline: Postgres WAL (logical decoding) or MySQL binlog -> **Debezium** -> **Kafka** -> consumers. Each event carries `before`/`after` images, the operation and a log position.
- CDC fixes the **dual-write problem** (writing to the database *and* a broker non-atomically). The transactional **outbox pattern** plus CDC gives reliable event publication.
- Delivery is **at-least-once**, so consumers must be [idempotent](/chapters/idempotency). Watch for schema changes, replication slot lag, and the initial snapshot.

## The problem CDC solves

Your orders live in Postgres, but you also need them in Elasticsearch for search, Redis for caching, a warehouse for analytics, and a notification service. Options:

1. **Dual writes**: the app writes to Postgres, then to the other systems. They are not in one transaction, so a crash between the writes, or one failing, leaves them **permanently inconsistent**. Concurrent writers can also apply the two writes in different orders.
2. **Periodic batch ETL**: simple but stale (minutes to hours), heavy queries, and it misses deletes and intermediate states.
3. **CDC**: the database already has a durable, ordered record of every committed change (it needs one for crash recovery and [replication](/chapters/replication)). Expose it as a stream.

```mermaid
flowchart LR
    APP["Application"] -- "writes" --> DB[("PostgreSQL")]
    DB -- "WAL / logical decoding" --> DBZ["Debezium connector"]
    DBZ --> K[["Kafka topics: one per table"]]
    K --> ES["Search index consumer"]
    K --> CACHE["Cache invalidator"]
    K --> DW["Warehouse loader"]
    K --> SVC["Other microservice"]
```
*Figure: log-based CDC. The database log is the single source of truth; every downstream system consumes the same ordered stream.*

## CDC approaches

| Approach | How | Pros | Cons |
|----------|-----|------|------|
| **Log-based** | Read the WAL (Postgres logical decoding with `pgoutput`/`wal2json`), MySQL binlog (row format), SQL Server transaction log/CDC tables, MongoDB oplog/change streams | Low overhead; sees every committed change including deletes; preserves commit order; no app change | Needs DB config and privileges; log retention and slot management; format and schema evolution complexity |
| **Trigger-based** | `AFTER INSERT/UPDATE/DELETE` triggers copy changes to an audit/changes table, which something polls | Works anywhere with triggers; captures deletes | Adds write latency and load to every transaction; triggers must be maintained per table |
| **Query-based (polling)** | `SELECT ... WHERE updated_at > :last` on a schedule | Trivial, no special access | **Misses hard deletes**; misses rapid intermediate updates; clock and long-transaction pitfalls; load on the primary; not real-time |
| **Dual-write / application events** | App publishes events itself | Full control of event shape | Not atomic; the problem described above (fix with outbox) |

Polling pitfall worth knowing: a transaction that started earlier but commits later may write an `updated_at` *older* than your high-water mark, so the poller skips it forever. Log-based CDC sequences by commit, avoiding this.

## How log-based CDC works in Postgres

1. Set `wal_level = logical`. The WAL now contains enough information to reconstruct row changes.
2. Create a **publication** (which tables) and a **replication slot** (a server-side cursor that remembers the consumer's position and prevents the WAL it still needs from being deleted).
3. A connector (Debezium, or `pg_recvlogical` for experiments) connects with the replication protocol, receives decoded changes in commit order, and acknowledges positions (**LSN**, log sequence number).
4. The connector emits events to Kafka; on restart it resumes from the last acknowledged LSN.

```sql
-- Postgres setup sketch
ALTER SYSTEM SET wal_level = 'logical';          -- requires restart
CREATE PUBLICATION app_pub FOR TABLE orders, order_items;
SELECT pg_create_logical_replication_slot('app_slot', 'pgoutput');
-- Monitor lag and retained WAL:
SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal
FROM pg_replication_slots;
```

MySQL equivalent: enable the **binlog** with `binlog_format = ROW` and `binlog_row_image = FULL`; the connector reads it like a replica, tracking file and position or GTID.

A typical change event (Debezium envelope, simplified):

```json
{
  "op": "u",
  "ts_ms": 1733740800123,
  "source": { "db": "shop", "table": "orders", "lsn": 53919032, "txId": 8841 },
  "before": { "id": 42, "status": "pending", "total": 1999 },
  "after":  { "id": 42, "status": "paid",    "total": 1999 }
}
```

`op` is `c` (create), `u` (update), `d` (delete) or `r` (snapshot read). Deletes can be followed by a Kafka **tombstone** message (null value) so log compaction can drop the key.

### Initial snapshot

A stream only has changes from now on. Connectors first take a **snapshot** (consistent read of existing rows, emitted as `r` events) and then switch to streaming from the matching log position without gaps. Large tables take hours; Debezium supports incremental, chunked snapshots that can run concurrently with streaming.

## The outbox pattern

If the real goal is to **publish domain events** (not mirror table rows), write the event into an **outbox table in the same transaction** as the business change, and let CDC publish the outbox rows. Atomicity comes from the database transaction; delivery is the connector's job.

```mermaid
sequenceDiagram
    autonumber
    participant S as Order service
    participant DB as PostgreSQL
    participant C as CDC connector
    participant K as Kafka
    participant W as Consumer
    S->>DB: BEGIN
    S->>DB: INSERT INTO orders (...)
    S->>DB: INSERT INTO outbox (id, aggregate_id, type, payload)
    S->>DB: COMMIT (both rows or neither)
    DB-->>C: outbox row appears in WAL
    C->>K: publish OrderCreated (key = aggregate_id)
    K->>W: deliver (at-least-once)
    W->>W: dedupe on event id, apply effect
```
*Figure: the transactional outbox with CDC. The order and its event commit atomically; the connector relays the event afterwards.*

```js
// Service side: one transaction, no broker call inside it.
async function createOrder(pool, order) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [o] } = await client.query(
      "INSERT INTO orders (customer_id, total) VALUES ($1, $2) RETURNING id",
      [order.customerId, order.total]);
    await client.query(
      "INSERT INTO outbox (id, aggregate_id, type, payload) VALUES (gen_random_uuid(), $1, 'OrderCreated', $2)",
      [String(o.id), JSON.stringify({ orderId: o.id, total: order.total })]);
    await client.query("COMMIT");
    return o.id;
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
}

// Consumer side: dedupe because delivery is at-least-once.
async function handle(pool, event) {
  const r = await pool.query(
    "INSERT INTO processed_events (id) VALUES ($1) ON CONFLICT DO NOTHING", [event.id]);
  if (r.rowCount === 0) return; // already processed
  // ... apply effect (ideally in the same transaction as the dedupe insert)
}
```

Without CDC you can run a **polling relay** over the outbox table (`SELECT ... FOR UPDATE SKIP LOCKED`), simpler to operate but higher latency. See [event-driven architecture](/chapters/event-driven-architecture) and [Saga](/chapters/saga-pattern) for how these events drive workflows.

## Guarantees and ordering

- **At-least-once**: connector restarts, rebalances and Kafka retries can emit an event twice. Consumers dedupe using the event id or the source `lsn`/`txId`, or make effects idempotent (upserts keyed by primary key).
- **Per-key ordering**: key Kafka messages by primary key so all changes to a row land in one partition in order. Ordering **across** tables or partitions is not guaranteed; reassemble using transaction metadata if needed.
- **Eventual consistency**: downstream copies lag by milliseconds to seconds, so read-your-writes against a derived store is not guaranteed. See [CAP and consistency](/chapters/cap-theorem).
- **Exactly-once** is only achievable as "at-least-once plus idempotent processing" end to end.

## Operating CDC

- **Replication slot lag**: if the connector is down, Postgres retains WAL for the slot without limit and can **fill the disk** and crash the primary. Alert on retained WAL, set `max_slot_wal_keep_size`, and drop abandoned slots.
- **Schema changes**: adding a column flows through, but renames, type changes and drops can break consumers. Use a schema registry (Avro/Protobuf/JSON Schema) with compatibility rules, and coordinate with [database migrations](/chapters/database-migrations).
- **Large transactions and bulk updates** (backfills touching millions of rows) produce event floods; throttle or exclude them.
- **Replica identity**: Postgres only logs the old row's primary key by default for updates and deletes; set `REPLICA IDENTITY FULL` (or an index) if consumers need the full `before` image.
- **PII and secrets**: CDC copies everything in captured columns; mask or exclude sensitive columns at the connector.
- **Failover**: logical slots are not carried to standbys on older Postgres versions (Postgres 17 can sync slots to standbys), so plan connector recovery after promotion.

## Real-world examples

- **Debezium** (Red Hat, open source) is the most widely used CDC platform on Kafka Connect, with connectors for Postgres, MySQL, MongoDB, SQL Server, Oracle and more.
- **Cache and search sync**: LinkedIn's Databus and Netflix's DBLog were built to stream database changes into derived systems; Shopify and others use Debezium/Kafka for similar pipelines.
- **Cloud services**: AWS DMS and DynamoDB Streams, Google Datastream, Azure Cosmos DB change feed, and MongoDB change streams all expose CDC as a product.
- **Warehouse ingestion**: Fivetran, Airbyte and Snowflake/BigQuery connectors use CDC to replicate OLTP data to analytics without hammering the primary.
- **Strangler migrations**: CDC keeps a new service's database in sync with the legacy monolith while traffic moves over (see [monolith vs microservices](/chapters/monolith-vs-microservices)).

## Trade-offs

| Benefit | Cost |
|---------|------|
| Near-real-time propagation without app changes | Operational complexity: Kafka Connect, slots, monitoring |
| Atomic with the transaction (via log or outbox) | Consumers see eventual consistency and at-least-once duplicates |
| Low load on the source vs polling | Source needs `wal_level=logical`/binlog row format and WAL retention headroom |
| Captures deletes and every intermediate state | Table-shaped events leak your schema as a public contract (prefer an outbox for domain events) |
| Decouples producers and consumers | Schema evolution and backfills need discipline |

Use CDC for data replication and derived views; use explicit domain events (outbox) when the *meaning* of the change matters, because "row 42 column status changed" is not the same as "OrderPaid".

## Common pitfalls

- Polling `updated_at` and assuming nothing is missed (deletes, long transactions, clock skew).
- Dual-writing to the database and Kafka in the request handler.
- Leaving a replication slot unconsumed until the primary's disk fills.
- Consumers that are not idempotent, so a redelivery double-applies.
- Publishing raw table changes as a public API, so every column rename becomes a breaking change.
- Ignoring ordering: not keying by primary key and applying updates out of order.
- Forgetting `REPLICA IDENTITY` and getting delete events without useful data.
- Treating CDC lag as zero in application logic.

## Interview questions

### Q: What is CDC and why prefer log-based over polling or triggers?

CDC captures committed row changes as an event stream. Log-based CDC reads the database's transaction log, so it adds almost no load to transactions, sees deletes and every intermediate update, preserves commit order, and needs no application change. Polling misses deletes and intermediate states, burdens the primary and can skip rows because of in-flight transactions; triggers slow every write.

### Q: What is the dual-write problem and how does CDC/outbox solve it?

Writing to a database and a message broker is not atomic, so a crash or failure between them leaves inconsistent state. With the outbox pattern, the service writes the business row and an event row in one local transaction; a CDC connector (or polling relay) then publishes the outbox rows to the broker. Atomicity is local, delivery is at-least-once, and consumers dedupe.

### Q: How would you build a search index that stays in sync with your Postgres tables?

Enable logical decoding, run Debezium to Kafka keyed by primary key, and have an indexer consumer upsert documents into Elasticsearch (idempotent by id), and delete on `d` events. Do an initial snapshot for existing rows, handle schema changes through a registry, monitor connector and slot lag, and provide a full-reindex path for repair.

### Q: What can go wrong with a Postgres replication slot?

If the consumer stops, the slot keeps the primary from recycling WAL, so disk usage grows until it fills and the database goes down. Mitigate with monitoring on retained WAL, `max_slot_wal_keep_size`, alerts on inactive slots, and removing slots for decommissioned consumers.

### Q: Does CDC give exactly-once delivery?

No. Connectors and brokers provide at-least-once (Kafka transactions can narrow it inside Kafka), so end-to-end exactly-once means idempotent consumers, deduplicating on event id or log position or using upserts.

### Q: How do you preserve ordering in a CDC pipeline?

Within a single source, the log is totally ordered by commit. In Kafka, order is guaranteed only inside a partition, so key by primary key (or aggregate id) so all changes for an entity go through the same partition. Cross-entity ordering generally is not preserved; use transaction ids or design consumers not to depend on it.

### Q: CDC vs event sourcing?

Event sourcing makes the event log the source of truth and derives state from it; events are domain facts designed by the application. CDC derives events from a state-based database after the fact, producing low-level row changes. CDC is retrofit-friendly; event sourcing is a deliberate architecture.

## Further reading

- Debezium documentation: architecture, PostgreSQL and MySQL connectors, outbox event router.
- PostgreSQL docs: "Logical Decoding" and "Logical Replication".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (change data capture, event sourcing, derived data).
- Chris Richardson, microservices.io, "Transactional outbox" pattern.
- Netflix Tech Blog, "DBLog: A Generic Change-Data-Capture Framework".

## Hands-on practice

Consume Postgres logical decoding output to see change data capture first-hand: every insert, update and delete shows up as an ordered event read from the WAL, with no triggers or polling.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17 -c wal_level=logical
docker exec -it pg psql -U postgres
```

### Steps

1. Create `orders(id serial primary key, status text, total int)`.
2. Create a slot: `SELECT pg_create_logical_replication_slot('cdc', 'test_decoding');`.
3. Run an insert, an update that changes `status`, and a delete in a transaction.
4. Read the events without consuming: `SELECT * FROM pg_logical_slot_peek_changes('cdc', NULL, NULL);`. Note the transaction `BEGIN`/`COMMIT` markers and the ordering.
5. Run `ALTER TABLE orders REPLICA IDENTITY FULL;` and repeat an update/delete. Compare what old-row data appears.
6. Consume with `pg_logical_slot_get_changes`, then confirm that a second call returns nothing. Check `pg_replication_slots` and note `restart_lsn`.
7. Write a small Node.js script that polls `pg_logical_slot_get_changes` every second and prints parsed events.

### Done when

- [ ] You saw insert, update and delete events in commit order.
- [ ] You can show the difference REPLICA IDENTITY FULL makes for old values.
- [ ] A consumed change is not returned again.
- [ ] You explain why an unused slot makes the WAL grow (and drop it with `pg_drop_replication_slot`).

### Stretch

- Implement the outbox pattern: write an `outbox` row in the same transaction as the order and read only that table's events.
