---
title: Transactional Outbox
slug: transactional-outbox
category: messaging
order: 9
must: false
xp: 10
summary: Write the business change and the event to publish in one database transaction, then ship the event to the broker separately, so neither can be lost.
readingMinutes: 11
exercises: []
---

## TL;DR

- The **dual-write problem**: a service must update its database *and* publish an event to a broker. These are two systems with no shared transaction, so a crash between them leaves them inconsistent (order saved but no event, or event sent but the order rolled back).
- The **transactional outbox** fixes it: in the *same local DB transaction* as the business write, insert the event into an `outbox` table. A separate **relay** reads the table and publishes to the broker, then marks the row sent.
- The relay is **at-least-once**: it can crash after publishing and before marking, so it publishes again. Consumers must be [idempotent](/chapters/delivery-guarantees-idempotent-consumers); the event carries a unique ID for deduplication.
- Two relay styles: **polling** (a loop with `SELECT ... FOR UPDATE SKIP LOCKED`) or **log tailing** with [change data capture](/chapters/change-data-capture) (Debezium reading the WAL).
- Ordering per aggregate is preserved if you publish in outbox order and key the broker message by aggregate ID.
- Its mirror image on the consuming side is the **inbox** table, which stores processed message IDs.

## The dual-write problem

An order service must save an order and tell the rest of the system via Kafka. The naive code:

```js
await db.query("INSERT INTO orders ...");
await kafka.send({ topic: "orders", messages: [{ value: JSON.stringify(evt) }] });
```

```mermaid
sequenceDiagram
    participant S as Order service
    participant DB as Database
    participant K as Kafka
    S->>DB: INSERT order, COMMIT
    DB-->>S: ok
    S--xK: publish OrderCreated (process crashes / broker down)
    Note over DB,K: Order exists, event never sent.<br/>Inventory, email, billing never hear about it.
```
*Figure: with two independent writes, any crash between them loses the event.*

Reversing the order is no better: publish first and the DB commit fails, and the world hears about an order that does not exist. Wrapping both in a try/catch does not help because the crash can happen anywhere, including after both succeed but before you know. Distributed transactions ([two-phase commit](/chapters/two-phase-commit)) would solve it in theory, but most brokers and many databases do not participate, and 2PC hurts availability. The outbox sidesteps the problem by turning two writes into one.

## The pattern

1. In one [ACID transaction](/chapters/acid-transactions): write the business rows **and** insert an `outbox` row describing the event.
2. Commit. Either both exist or neither does. Atomicity is local, which databases are good at.
3. A **relay** process reads unsent outbox rows in order, publishes each to the broker, and marks them sent (or deletes them).

```mermaid
flowchart LR
    subgraph DBTX[One local transaction]
        BIZ[(orders table)]
        OB[(outbox table)]
    end
    SVC[Order service] --> DBTX
    OB --> REL[Relay: poller or CDC]
    REL --> BRK[[Kafka / RabbitMQ / SNS]]
    BRK --> C1[Inventory consumer]
    BRK --> C2[Email consumer]
    C1 --> IN[(inbox: processed IDs)]
```
*Figure: the business write and outbox insert commit together; the relay delivers asynchronously; consumers dedupe.*

A typical table in PostgreSQL:

```sql
CREATE TABLE outbox (
  id            BIGSERIAL PRIMARY KEY,         -- relay order
  event_id      UUID NOT NULL UNIQUE,          -- for consumer dedup
  aggregate_type TEXT NOT NULL,
  aggregate_id  TEXT NOT NULL,                 -- Kafka message key
  event_type    TEXT NOT NULL,
  payload       JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ                    -- NULL = pending
);
CREATE INDEX outbox_pending ON outbox (id) WHERE published_at IS NULL;
```

Writing with node-postgres:

```js
async function createOrder(pool, order) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO orders (id, user_id, total) VALUES ($1,$2,$3)",
      [order.id, order.userId, order.total]);
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES (gen_random_uuid(), 'order', $1, 'OrderCreated', $2)`,
      [order.id, JSON.stringify(order)]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
}
```

## Relay option 1: polling publisher

```js
async function relayOnce(pool, producer) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM outbox WHERE published_at IS NULL
       ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`);
    for (const r of rows) {
      await producer.send({ topic: r.aggregate_type, messages: [{
        key: r.aggregate_id, value: JSON.stringify(r.payload),
        headers: { event_id: r.event_id, type: r.event_type } }] });
    }
    if (rows.length)
      await client.query("UPDATE outbox SET published_at = now() WHERE id = ANY($1)",
        [rows.map(r => r.id)]);
    await client.query("COMMIT");
    return rows.length;
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
}
```

`FOR UPDATE SKIP LOCKED` lets several relay instances run without blocking or double-claiming the same rows. Poll every 100 ms to 1 s; back off when empty. Delivery is at-least-once: if the process dies after `send` and before `COMMIT`, the rows are published again on the next run.

Caveat on ordering: with multiple relays and `SKIP LOCKED`, two batches for the same aggregate can interleave. If per-aggregate order matters, partition relays by `hash(aggregate_id)` or run a single relay per shard. Also, sequence values are assigned at insert, not commit, so a lower `id` can commit *after* a higher one; a poller reading `id > last_seen` can skip it. The `published_at IS NULL` approach above avoids this because it never advances a cursor.

## Relay option 2: log tailing with CDC

Instead of querying the table, tools like **Debezium** read the database's write-ahead log (PostgreSQL logical decoding, MySQL binlog) and emit each inserted outbox row to Kafka. Advantages: no polling load, low latency, commit order preserved, and rows can be deleted right after insert since the WAL already captured them. Cost: operating Kafka Connect and Debezium, and replication-slot management (an unconsumed slot makes Postgres retain WAL and fill the disk). Debezium ships an "outbox event router" transform that maps columns to topic, key and payload. See [change data capture](/chapters/change-data-capture).

| | Polling | CDC (log tailing) |
|---|---|---|
| Infra | Just your app + DB | Debezium / Kafka Connect |
| Latency | Poll interval | Near real time |
| DB load | Repeated queries | Reads the log |
| Ordering | Needs care | Commit order |
| Failure mode | Slow index scans if table bloats | Replication slot lag |

## The consumer side: inbox and idempotency

Because the relay is at-least-once, consumers see duplicates. Make them idempotent with an **inbox** (dedup) table written in the same transaction as the side effect:

```js
await client.query("BEGIN");
const ins = await client.query(
  "INSERT INTO inbox (event_id) VALUES ($1) ON CONFLICT DO NOTHING", [eventId]);
if (ins.rowCount === 1) await applyEffect(client, evt);   // only first delivery applies
await client.query("COMMIT");
```

Together, outbox + inbox yield **effectively-once** processing; see [idempotency](/chapters/idempotency).

## Cleanup

An outbox grows forever. Delete or archive published rows on a schedule (batch deletes by `published_at < now() - interval '7 days'`, or partition by day and drop old partitions). Keep a few days for replay and debugging.

## Real-world examples

- **Order and payment flows** at e-commerce companies: `OrderPlaced` is inserted with the order and consumed by inventory, shipping and email services.
- **Debezium's outbox pattern** is a documented standard for Kafka-based microservices ("Reliable Microservices Data Exchange With the Outbox Pattern").
- **Saga orchestrators** publish commands and events through an outbox so a step's state change and its message commit together (see [saga pattern](/chapters/saga-pattern)).
- **Fan-out jobs** (feeds, notifications) use an outbox to enqueue work reliably after a write; see [fan-out](/chapters/fan-out-push-vs-pull).

## Trade-offs

- **Pro:** removes the dual-write window with only local transactions; no 2PC; works with any broker.
- **Con:** extra table, extra writes in the hot path, and an extra moving part (the relay) to monitor. Publish latency is no longer zero.
- **At-least-once only.** You cannot get exactly-once publishing; you get duplicates and must dedupe.
- **Schema coupling.** The outbox payload becomes a public contract; version it like an API.
- **Alternative:** event sourcing makes the event log the source of truth, so there is no second write at all, at a much larger design cost (see [event sourcing](/chapters/event-sourcing)).
- **Alternative:** "listen to yourself" (publish first, consume your own event to write the DB) avoids dual writes but makes your own state eventually consistent.

## Common pitfalls

- Publishing from inside the transaction and assuming rollback "unpublishes" it. It does not.
- Marking rows sent *before* publishing (loses events on crash). Always publish first, then mark.
- Using `id > last_seen` cursors with sequences, which can skip late-committing rows.
- Forgetting consumer dedup, then treating duplicates as bugs.
- No retention policy, so the outbox becomes the largest table in the DB.
- Unbounded retries of a poison row that blocks all later rows; after N attempts move it aside or to a [DLQ](/chapters/dead-letter-queue).
- Losing ordering by publishing with a random Kafka key. Use the aggregate ID (see [message ordering](/chapters/message-ordering)).

## Interview questions

### Q: What problem does the transactional outbox solve?

The dual-write problem: updating a database and publishing a message cannot be made atomic across the two systems, so a crash between them loses or invents events. The outbox makes the event part of the same local transaction as the state change, then delivers it asynchronously.

### Q: Does the outbox give exactly-once delivery?

No. The relay may publish, crash before marking the row, and publish again. It guarantees the event is never lost (at-least-once). Exactly-once effect comes from idempotent consumers with event IDs and an inbox table.

### Q: Polling vs CDC for the relay?

Polling is simple and needs no extra infra but adds latency and DB load and needs care for ordering. CDC via Debezium reads the WAL in commit order with low latency but adds operational burden (Connect cluster, replication slots). Start with polling; move to CDC at scale.

### Q: How do you keep events for one aggregate in order?

Use a monotonically increasing outbox ID, publish in order, and use the aggregate ID as the Kafka key so all its events go to one partition. With multiple relay workers, shard by aggregate ID so one worker owns each aggregate.

### Q: Why not just use 2PC between the DB and the broker?

Most brokers do not support XA; 2PC blocks if the coordinator fails and reduces availability and throughput. The outbox needs only a local transaction. See [two-phase commit](/chapters/two-phase-commit).

### Q: What happens if the relay is down for an hour?

Events accumulate in the table, and business writes continue to succeed. When the relay returns it drains the backlog. Downstream sees delay, not loss. Alert on the oldest unpublished row age.

## Further reading

- Chris Richardson, *Microservices Patterns*, "Transactional outbox" and microservices.io pattern page.
- Debezium docs and blog, "Reliable Microservices Data Exchange With the Outbox Pattern".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 11 and 12 (derived data, exactly-once).
- PostgreSQL docs, "SELECT ... FOR UPDATE SKIP LOCKED".

## Hands-on practice

Fix a dual-write bug with a transactional outbox: write the order and its event in one Postgres transaction and publish through a polling relay. It exercises atomicity between state change and event, and at-least-once publishing with a deduplicating consumer.

### Setup

Node.js 24, Docker, and `npm i pg`. A simple in-process "broker" (an array or `EventEmitter`) is enough.

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
```

### Steps

1. Create `orders(id, total)` and `outbox(id bigserial, aggregate_id, type, payload jsonb, created_at, published_at)`.
2. Write the buggy version first: insert the order, then call `broker.publish(...)`, with a random `throw` between them. Create 100 orders and count the ones that are in the DB but never published.
3. Write the fixed version: insert the order and the outbox row in one transaction. Keep the random throw in the middle and verify neither row exists after a failure.
4. Write the relay: loop that does `SELECT ... FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`, publishes each, then sets `published_at`.
5. Make the relay crash after publishing but before marking, and see the duplicate. Add a consumer that dedups on outbox `id`.
6. Run two relay instances at once and confirm no event is published twice by both at the same moment (SKIP LOCKED) and none is skipped.
7. Add cleanup that deletes rows published more than 1 minute ago.

### Done when

- [ ] The buggy version loses events, the outbox version loses none across 100 orders.
- [ ] A crash between publish and mark leads to a duplicate delivery that the consumer ignores.
- [ ] Two concurrent relays still deliver every event.
- [ ] The final consumer state shows each order effect exactly once.

### Stretch

- Replace polling with `LISTEN/NOTIFY` as a wake-up signal.
- Preserve per-aggregate ordering in the relay and explain what that costs in parallelism.
