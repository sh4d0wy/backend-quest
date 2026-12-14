---
title: Message Ordering
slug: message-ordering
category: messaging
order: 6
must: false
xp: 10
summary: What ordering a broker can promise, why total order does not scale, and how keys, partitions and version checks keep related events in order.
readingMinutes: 11
exercises: []
---

## TL;DR

- **Total order** (every consumer sees every message in one global sequence) does not scale: it forces a single log, single writer and single reader.
- Real systems offer **partial order**: order **per key / partition / message group**. Kafka orders within a partition, SQS FIFO within a message group ID, Google Pub/Sub within an ordering key, Kinesis within a shard.
- What you usually need is **causal order per entity** (events of one order, one account), not global order. Route by entity ID so related events share a partition.
- Ordering is easily broken by: **multiple partitions without a key**, **concurrent processing inside a consumer**, **retries and DLQs**, **multiple producers or producer retries without idempotence**, **partition count changes**, and **competing consumers** on a plain queue.
- Defence in depth: partition by key **and** make consumers tolerate disorder with **version numbers / state-machine checks**, so an out-of-order event is ignored or parked rather than corrupting state.

## Why order matters

`OrderCreated`, `OrderPaid`, `OrderShipped`, `OrderCancelled`: processing `Shipped` before `Created` would fail or corrupt state. A balance computed from `Deposit +100` then `Withdraw -80` differs if reversed against a rule "no overdraft". So we need order **between events about the same thing**. Events about *different* things (order 7 and order 9) usually do not care about each other, which is exactly why partial order is enough.

## Where each system gives order

| System | Ordering scope | Notes |
|---|---|---|
| Kafka | Per partition | Key to partition mapping; one consumer per partition per group |
| SQS Standard | None (best effort) | Duplicates and reordering expected |
| SQS FIFO | Per `MessageGroupId` | Different groups processed in parallel |
| RabbitMQ | Per queue, if single consumer, no requeue | Redelivery puts messages back, competing consumers interleave |
| Kinesis | Per shard | Partition key hashed to shard |
| Google Pub/Sub | Per ordering key (when enabled) | Same region for the key |
| Redis Streams | Per stream | Single log |

See [Consumer Groups & Partitions](/chapters/consumer-groups-partitions) for how Kafka maps keys to partitions and partitions to consumers.

```mermaid
flowchart LR
    P["Producer"] -- "key = order-7: e1, e2, e3" --> H{"hash(key) mod N"}
    P -- "key = order-9: f1, f2" --> H
    H -- "partition 0" --> L0[("P0: e1 e2 e3")]
    H -- "partition 1" --> L1[("P1: f1 f2")]
    L0 --> C0["Consumer A: sequential"]
    L1 --> C1["Consumer B: sequential"]
```
*Figure 1: Same key, same partition, one sequential reader. Order across order-7 and order-9 is undefined, and that is fine.*

## How ordering gets broken

```mermaid
flowchart TD
    A["Events for one entity in order e1, e2, e3"] --> B{"Same partition / group?"}
    B -- "no: null key or round-robin" --> X1["Reordered across partitions"]
    B -- "yes" --> C{"Producer sends e1 and e2 concurrently with retries?"}
    C -- "yes, no idempotence or max.in.flight too high" --> X2["e2 lands before e1 after e1 retried"]
    C -- "no" --> D{"Consumer handles messages concurrently?"}
    D -- "yes: Promise.all or worker pool" --> X3["e2 finishes before e1"]
    D -- "no" --> E{"Failed message retried later or sent to retry topic?"}
    E -- "yes" --> X4["e2 processed before e1 retry"]
    E -- "no" --> OK["Order preserved"]
```
*Figure 2: Every "yes" is a place where a correct-looking pipeline silently loses order.*

1. **No key.** Records spread over partitions; consumers read partitions at different speeds.
2. **Producer retries.** With retries and several in-flight batches, batch 1 can fail and be retried after batch 2 succeeds. Fix: `enable.idempotence=true` (preserves order with up to 5 in-flight requests), or `max.in.flight.requests.per.connection=1` on older setups.
3. **Concurrent consumer processing.** `await Promise.all(batch.map(handle))` finishes in arbitrary order. Process sequentially per partition, or concurrently per *key* with a per-key serial queue.
4. **Retry with delay.** If message 5 fails and is parked on a retry topic for 30 s while 6 and 7 proceed, order is gone. Choices: block the partition (retry in place, preserving order but risking head-of-line blocking), or park *and* park all later messages of the same key, or accept disorder and make handlers tolerant.
5. **Poison message to DLQ.** Later events for the same key proceed without it; the entity's state may be inconsistent. See [Dead Letter Queue](/chapters/dead-letter-queue).
6. **Partition count change.** `hash(key) mod N` changes, so a key moves to another partition while older events are still queued on the old one.
7. **Multiple producers.** Two services emitting events for the same entity have no shared sequence; clocks differ. Order must come from a single writer, or a version.
8. **Competing consumers in a plain queue** (RabbitMQ with several consumers, SQS Standard).

## Techniques

**Partition by entity key.** The baseline. Choose the key at the *aggregate* level (`orderId`, `accountId`), not too coarse (hot partitions, see [Hot Keys](/chapters/hot-keys)) and not too fine (no ordering you need).

**Single-writer principle.** Let one service own the lifecycle of an entity and stamp events with a **monotonically increasing sequence number per entity**. Often this is the DB row version emitted via the [transactional outbox](/chapters/transactional-outbox) or [CDC](/chapters/change-data-capture), which preserves commit order.

**Make consumers order-tolerant.** Carry `entityId` and `version` (or a timestamp from the single writer, never from many machines' clocks):

```js
// Apply only newer events; ignore stale ones (also makes redelivery idempotent)
async function apply(db, ev) {
  const res = await db.query(
    `INSERT INTO order_view (order_id, status, version)
     VALUES ($1, $2, $3)
     ON CONFLICT (order_id) DO UPDATE
       SET status = EXCLUDED.status, version = EXCLUDED.version
       WHERE order_view.version < EXCLUDED.version`,
    [ev.orderId, ev.status, ev.version],
  );
  return res.rowCount; // 0 means stale or duplicate: nothing changed
}
```

For gaps (received version 5 while at 3), either **park** the event until 4 arrives, or have the handler **re-fetch** the current state from the source. Last-write-wins on a version works for "latest state" events but not for commutative deltas needing all events.

**Per-key sequential processing in a concurrent consumer.** Maintain a map from key to a promise chain so different keys run in parallel and the same key runs serially:

```js
const chains = new Map();
function runForKey(key, task) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); });
  return next;
}
// usage: await runForKey(msg.key, () => handle(msg));
```
Commit offsets only up to the lowest contiguous completed offset, otherwise a crash can skip an unfinished earlier message.

**SQS FIFO.** Set `MessageGroupId = entityId`. A group blocks while one of its messages is in flight (invisible), which gives order; many groups give parallelism. A single group ID for everything serializes the whole queue.

**Sagas and workflows.** If a step must follow another, model it explicitly (state machine, [Saga Pattern](/chapters/saga-pattern)) rather than hoping the broker's order carries the logic: the next command is only emitted after the previous reply.

## Real-world examples

- **Banking ledger:** key by `accountId`; each account's transactions are serialized, different accounts run in parallel.
- **Order lifecycle:** key by `orderId`, version stamped by the order service via an outbox; the read model uses version-guarded upserts.
- **Chat:** per-conversation ordering via `conversationId` as key; clients also sort by a server sequence number (see [Design a Chat System](/chapters/design-chat-system)).
- **CDC to search index:** Debezium emits changes keyed by primary key so each row's updates stay ordered into Kafka; the indexer upserts by version.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| Strict per-key order with blocking retries | Correct sequence | One bad message stalls its key or partition |
| Retry topics / DLQ | Throughput stays up | Order lost for failed key; needs tolerant consumers |
| Fewer partitions | Easier reasoning | Lower parallelism |
| Global order | Simplest semantics | Single-partition throughput, single point of contention |
| Version checks | Robust to any disorder | Needs a single writer and version in every event |

## Common pitfalls

- Assuming "Kafka is ordered" means topic-wide.
- Null keys on topics that need order.
- `Promise.all` inside the message handler.
- Timestamps from different servers as an order source (clock skew; see [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency)).
- Resizing partitions on a keyed topic.
- Retrying through a different path without parking the key's later events.
- Using SQS Standard for order-sensitive flows.
- Letting two services write events for the same entity.

## Interview questions

### Q: Does Kafka guarantee message order?

Only within a partition. Records with the same key go to the same partition (while the partition count is unchanged) and are read in order by the single consumer that owns it. There is no ordering across partitions.

### Q: How would you guarantee processing order for a given user's events but still scale?

Use `userId` as the key, enough partitions for the target parallelism, one in-flight message per partition (or a per-key serial queue), idempotent producers so retries do not reorder, and version-guarded handlers so a stray out-of-order event cannot corrupt state.

### Q: Why can retries break ordering?

A failed message retried later (or on another topic) lets subsequent messages proceed first. Similarly, on the producer side, concurrent in-flight batches may be reordered when one is retried. Solve with in-place blocking retries, parking later messages of the same key, idempotent producers, or tolerant handlers.

### Q: When do you need total order and what does it cost?

Rarely: some auditing or replicated state machines. You pay by funnelling everything through one partition/leader, which caps throughput and availability. Consensus systems like Raft do it, at a cost. Most designs need only per-entity order.

### Q: How do you handle an event that arrives before its predecessor?

Detect via a per-entity version. Park it (buffer for a short time or re-queue with delay) until the gap fills, or fetch the authoritative state, or drop it if its version is stale. Always make the handler idempotent.

### Q: SQS Standard or FIFO for an order workflow?

FIFO if order per order ID matters, with `MessageGroupId = orderId`, accepting lower per-queue throughput. With Standard, make the consumer tolerate reordering and duplicates, usually via state-machine/version checks.

## Further reading

- Apache Kafka docs: "Producer configs" (`enable.idempotence`, `max.in.flight.requests.per.connection`) and "Message Delivery Semantics".
- AWS docs: "Using the message group ID with SQS FIFO queues".
- Google Cloud Pub/Sub: "Message ordering".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 9 (ordering and causality) and chapter 11.
- Leslie Lamport, "Time, Clocks, and the Ordering of Events in a Distributed System".

## Hands-on practice

Prove to yourself how ordering breaks and how keys fix it: process per-user events with a worker pool, see them go out of order, then restore per-key order without losing parallelism. It exercises ordering scoped to a key, not global order.

### Setup

Node.js 24 only. No packages; use `node:worker_threads` or plain async tasks with random delays.

### Steps

1. Generate 1000 events across 10 users, each with `userId`, a per-user `seq` (1, 2, 3, ...), and a type such as `created`, `updated`, `deleted`.
2. Write a pool of 4 async workers that pull events from one shared queue and handle each with a random 0 to 20 ms delay. Record the order in which each user's events complete.
3. Write a checker that reports every user whose completion order is not strictly increasing by `seq`, and print the violation count.
4. Fix it by routing: `workerIndex = hash(userId) % 4`, so each user always goes to the same single-threaded worker queue. Re-run the checker.
5. Simulate a retry: make 5% of events fail and be re-enqueued at the back. Show how this breaks per-key order even with routing.
6. Fix the retry problem in one of two ways: block the key until the failed event succeeds, or add a version check on the consumer that rejects or buffers events with `seq` not equal to `lastSeq + 1`.

### Done when

- [ ] The random pool produces a nonzero ordering violation count.
- [ ] Key-based routing drives violations to zero while all 4 workers stay busy.
- [ ] Retries reintroduce violations, and your fix brings them back to zero.
- [ ] You can say why global ordering was never needed here.

### Stretch

- Measure throughput of the routed pool vs a single worker.
- Handle a hot key (one user with 50% of events) and observe the imbalance.
