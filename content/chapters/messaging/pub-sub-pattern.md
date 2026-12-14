---
title: Pub/Sub Pattern
slug: pub-sub-pattern
category: messaging
order: 3
must: true
xp: 20
summary: Publishers emit events to a topic without knowing who listens; every subscriber gets its own copy, which decouples producers from consumers.
readingMinutes: 15
exercises: []
---

## TL;DR

- **Publish/Subscribe** decouples senders from receivers: a **publisher** sends a message to a **topic** (or channel); the broker delivers a **copy to every subscriber**. The publisher does not know who, or how many, are listening.
- Contrast with a **point-to-point queue**, where each message is handled by exactly **one** of several competing consumers. Real systems combine them: pub/sub fan-out to several **queues**, each drained by a pool of workers.
- Three decoupling axes: **space** (no addresses), **time** (durable subscriptions let a subscriber be offline), **synchronization** (publisher never blocks on subscribers).
- Messages are usually **events** ("OrderPlaced"), facts about the past, which is the basis of [event-driven architecture](/chapters/event-driven-architecture).
- Implementations differ on **durability**: Redis Pub/Sub is fire-and-forget (a disconnected subscriber misses messages), while Kafka, SNS+SQS, Google Pub/Sub and RabbitMQ with queues retain messages per subscriber.
- Hard parts: **schema evolution**, **duplicates and ordering per subscriber**, **slow subscribers**, and **hidden coupling** (the "who consumes this event?" problem).

## Queue vs pub/sub

```mermaid
flowchart LR
    subgraph PTP["Point-to-point (work queue)"]
        P1["Producer"] --> Q1[("Queue")]
        Q1 -- "msg 1" --> W1["Worker A"]
        Q1 -- "msg 2" --> W2["Worker B"]
        Q1 -- "msg 3" --> W1
    end
    subgraph PS["Publish/subscribe (fan-out)"]
        P2["Publisher"] --> T{{"Topic: order.placed"}}
        T -- "copy" --> S1["Email service"]
        T -- "copy" --> S2["Inventory service"]
        T -- "copy" --> S3["Analytics"]
    end
```
*Figure 1: In a work queue, workers share the messages (each message once). In pub/sub, every subscriber gets every message.*

The important refinement is that a *subscriber* is often itself a **group of instances** sharing the work. Kafka calls this a **consumer group** (see [Consumer Groups & Partitions](/chapters/consumer-groups-partitions)); on AWS it is an SQS queue behind an SNS topic; in Google Pub/Sub it is a **subscription**. So the full picture: **fan-out across subscriptions, competing consumers within each subscription.**

```mermaid
flowchart TB
    PUB["Order service publishes OrderPlaced"] --> TOP{{"Topic: orders"}}
    TOP --> SUB1[("Subscription: email")]
    TOP --> SUB2[("Subscription: inventory")]
    TOP --> SUB3[("Subscription: fraud")]
    SUB1 --> E1["email worker 1"]
    SUB1 --> E2["email worker 2"]
    SUB2 --> I1["inventory worker 1"]
    SUB3 --> F1["fraud worker 1"]
    SUB3 --> F2["fraud worker 2"]
    SUB3 --> F3["fraud worker 3"]
```
*Figure 2: Each subscription has its own backlog, retry policy and scaling; one slow subscriber never slows the others.*

## The three kinds of decoupling

1. **Space:** the publisher addresses a topic, not a service. Adding a "loyalty points" service requires no change to the order service.
2. **Time:** with durable subscriptions the subscriber can be down; messages wait. (With ephemeral subscriptions, like plain Redis channels, they are lost.)
3. **Synchronization:** publishing is asynchronous; the publisher continues once the broker has accepted the message.

## Topic-based vs content-based

- **Topic-based:** subscribe to named channels (`orders`, `payments.eu`). Simple and the most common (Kafka topics, SNS topics, Redis channels).
- **Hierarchical / pattern:** wildcard subscriptions (`orders.*.created`) as in MQTT and RabbitMQ topic exchanges.
- **Content-based / filtered:** subscribe with a predicate over attributes or payload (`region = "EU" AND amount > 1000`). SNS filter policies and Google Pub/Sub filters do this. Filtering at the broker saves bandwidth and consumer compute, but spreading business logic into broker config is hard to test and discover.

## Delivery semantics in pub/sub systems

| System | Durable per subscriber? | Replay? | Notes |
|---|---|---|---|
| Redis Pub/Sub | No | No | At-most-once. If a subscriber is disconnected, the message is gone. Fine for ephemeral signals (cache invalidation hints, presence), not for business events. |
| Redis Streams | Yes | Yes | A log with consumer groups; closer to Kafka. |
| Kafka | Yes (consumer groups track offsets) | Yes | Retention-based. |
| SNS + SQS | Yes, via a queue per subscriber | No (SQS) | Push from SNS to SQS, DLQ per queue. |
| Google Cloud Pub/Sub | Yes (subscriptions retain until ack, 7 days by default) | Optional (seek, retained acked messages) | At-least-once, optional ordering keys. |
| RabbitMQ fanout/topic exchange | Yes, if subscribers use durable queues | No | Exclusive/auto-delete queues are ephemeral. |
| MQTT | QoS 0/1/2, persistent sessions | No | Used for IoT. |

Almost every durable system is **at-least-once**, so subscribers must be idempotent: [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

## Event design: what goes in the message?

Two styles:

- **Event notification:** a thin message: `{ "type": "OrderPlaced", "orderId": 991 }`. Subscribers call back for details. Small and decoupled in data, but creates call-backs (coupling and load on the publisher).
- **Event-carried state transfer:** the message includes the data subscribers need (`items`, `total`, `customerId`). Subscribers need no call-back, so they stay available when the publisher is down, but the event is a public contract and larger.

A well-formed event has: a unique **event ID** (for dedup), a **type** and **version**, a **timestamp**, a **correlation ID** (for tracing), and the payload. Version your schema; add fields, avoid removing or renaming them. (This mirrors [API versioning](/chapters/api-versioning); use a schema registry with Avro/Protobuf where possible.)

```js
const event = {
  id: crypto.randomUUID(),          // dedup key for subscribers
  type: 'order.placed',
  version: 2,
  occurredAt: new Date().toISOString(),
  correlationId: req.headers['x-request-id'],
  data: { orderId: 991, customerId: 17, total: 4999, currency: 'USD' },
};
```

## Publishing reliably: the dual-write problem

A service must update its database **and** publish an event. Doing both separately is a **dual write**: crash between them and either the event is lost (DB committed, publish failed) or a phantom event is sent (publish succeeded, DB rolled back). The standard fix is the [transactional outbox](/chapters/transactional-outbox): write the event to an `outbox` table in the same DB transaction, then a relay (poller or [CDC](/chapters/change-data-capture)) publishes it. This yields at-least-once publishing.

## A tiny in-process pub/sub in Node.js

Node's `EventEmitter` is pub/sub within one process, handy to understand the semantics:

```js
const { EventEmitter } = require('node:events');
const bus = new EventEmitter();

bus.on('order.placed', (e) => sendEmail(e));       // subscriber 1
bus.on('order.placed', (e) => reserveStock(e));    // subscriber 2
bus.emit('order.placed', { orderId: 991 });        // publisher: does not know who listens
```

Limits that a broker fixes: it is in-process only, **synchronous** (handlers run inline unless you make them async), there is **no durability**, no retry, and an exception in one handler can affect the publisher. A broker gives network reach, persistence, per-subscriber backlogs and isolation.

## Operating a pub/sub system

- **Per-subscriber backlog and lag:** alert on age of the oldest message per subscription.
- **DLQ per subscription:** a poison message for one subscriber must not block others ([Dead Letter Queue](/chapters/dead-letter-queue)).
- **Governance:** publish an event catalog (AsyncAPI is the analogue of OpenAPI; see [API Documentation](/chapters/api-documentation-openapi)). Otherwise nobody knows who depends on what and removing a field breaks a team you have never met.
- **Replay and backfill:** a new subscriber often needs historical events. With a log you replay; with SNS you must seed from the database.
- **Security:** topic-level ACLs; do not put secrets or unnecessary PII in events that many teams can read.

## Real-world examples

- **E-commerce:** `OrderPlaced` fans out to email, inventory, fraud, loyalty and analytics. Each can fail and retry independently.
- **Notifications:** an event becomes push, SMS and email through separate subscribers: see [Design a Notification System](/chapters/design-notification-system).
- **Cache invalidation:** a service publishes `ProductUpdated`; other nodes drop local cache entries (often over Redis Pub/Sub, accepting that a missed message is healed by TTLs; see [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl)).
- **Chat and live updates:** Redis Pub/Sub or NATS fans messages between server instances that hold the WebSocket connections: see [WebSockets](/chapters/websockets-real-time).
- **IoT telemetry:** devices publish to MQTT topics; backends subscribe by pattern.
- **Google Pub/Sub, AWS SNS/EventBridge** as the glue between cloud services.

## Trade-offs

| Benefit | Cost |
|---|---|
| Producers and consumers evolve independently | Implicit dependencies; hard to find all consumers of an event |
| Easy to add subscribers | Event schema becomes a public API needing versioning |
| Failure isolation per subscriber | Eventual consistency; debugging spans services |
| Absorbs bursts | Need monitoring of lag and DLQs |
| Natural fit for audit and analytics | Duplicates and reordering must be handled by each subscriber |
| Scales fan-out | Broker is a critical shared dependency |

## Common pitfalls

- **Using ephemeral pub/sub (Redis channels) for business-critical events.** A restart loses messages.
- **Using pub/sub where you need a response.** Use request/response or a saga ([Saga Pattern](/chapters/saga-pattern)).
- **Chatty "god events"** carrying the entire entity, so every field is a contract no one can change. Or the opposite: thin events that force every subscriber to call the publisher back, creating a thundering herd.
- **Hidden ordering assumptions.** Different subscribers see events at different times; `OrderCancelled` may arrive before `OrderPlaced` at a subscriber if they use different partitions ([Message Ordering](/chapters/message-ordering)).
- **Dual writes** instead of an outbox.
- **No dedup key** in the event.
- **Event storms and cycles:** service A reacts to B's event by emitting an event B reacts to.
- **Sharing one subscription between different services**, so they steal each other's messages (that is a work queue, not pub/sub).

## Interview questions

### Q: What is the difference between a message queue and pub/sub?

In a point-to-point queue, each message is delivered to **one** consumer among competing consumers, so it models work distribution. In pub/sub, each message is delivered to **every subscriber**, so it models event broadcast. In practice they combine: a topic fans out to one queue/subscription per service, and instances of that service compete within the queue.

### Q: How do you scale a subscriber and still give every service a copy?

Give each service its own subscription (SQS queue, Kafka consumer group, Google Pub/Sub subscription). Within the subscription, add worker instances; they split messages. Never share a subscription across different services.

### Q: What happens if a subscriber is down?

With durable subscriptions the broker retains messages for that subscriber (up to its retention limit) and delivers them on return. With ephemeral subscriptions (Redis Pub/Sub, non-durable queues) the messages are lost. Choose based on whether the event is a notification hint or a business fact.

### Q: How do you publish an event atomically with a database write?

Not with two separate writes. Use the transactional outbox (write the event row in the same transaction, relay it asynchronously) or CDC on the database log. Consumers dedupe because the relay is at-least-once.

### Q: How do you evolve an event schema without breaking subscribers?

Make only backward-compatible changes: add optional fields, never repurpose or remove fields, version event types, and validate with a schema registry. For breaking changes, publish both versions for a migration window, then retire the old one once consumers are confirmed off it.

### Q: What are the downsides of pub/sub?

Implicit coupling through schemas, difficulty tracing who reacts to what, eventual consistency, duplicates and reordering per subscriber, and the broker as a shared dependency. Mitigate with event catalogs, correlation IDs, idempotent consumers and per-subscriber DLQs.

### Q: Event notification vs event-carried state transfer?

Notification events are small and say "something happened"; subscribers fetch details. That keeps the contract tiny but couples runtime availability and adds load. State-transfer events carry the data, so subscribers can work without calling back, at the price of bigger, more rigid contracts and potentially stale data.

## Further reading

- Gregor Hohpe and Bobby Woolf, *Enterprise Integration Patterns* ("Publish-Subscribe Channel", "Competing Consumers").
- Martin Fowler, "What do you mean by Event-Driven?" (event notification vs event-carried state transfer vs event sourcing).
- Google Cloud Pub/Sub and AWS SNS documentation (fanout, filtering, delivery).
- Redis documentation: Pub/Sub vs Streams.
- AsyncAPI specification.

## Hands-on practice

Build a pub/sub topic with Redis, with two independent subscribers, and compare it to a work queue to see that every subscriber gets its own copy. It exercises topic-based decoupling and the lack of durability in plain pub/sub.

### Setup

Node.js 24, Docker, and `npm i ioredis`.

```bash
docker run -d --name redis -p 6379:6379 redis:8
```

### Steps

1. Write `subscriber.js <name>` that connects with ioredis, runs `SUBSCRIBE order.created`, and logs each message with its name.
2. Write `publisher.js` that publishes 10 JSON events `{ id, customerId, total }` to `order.created` with a short delay between them.
3. Run two subscribers (`email`, `analytics`) and the publisher. Confirm both log all 10 events.
4. Stop `analytics`, publish 10 more, restart it, and confirm it missed them. Write down why Redis Pub/Sub is fire-and-forget.
5. Switch to Redis Streams to get durable pub/sub: publish with `XADD orders * data <json>`, and give each service its own consumer group with `XGROUP CREATE orders email $ MKSTREAM` and `XREADGROUP`.
6. Repeat the stop, publish, restart test. Confirm the stopped service now catches up on missed events with `XREADGROUP ... >` and `XACK`.
7. Add content-based filtering inside `analytics`: ignore events with `total < 100`.

### Done when

- [ ] Both subscribers receive every published event in the live Pub/Sub version.
- [ ] The restarted subscriber missed events with Pub/Sub but caught up with Streams.
- [ ] The publisher code contains no reference to either subscriber.
- [ ] You can explain the queue vs pub/sub difference using what you observed.

### Stretch

- Add a third service in the same consumer group as `email` and confirm they split the events (competing consumers).
