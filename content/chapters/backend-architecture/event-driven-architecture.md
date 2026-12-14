---
title: Event-Driven Architecture
slug: event-driven-architecture
category: backend-architecture
order: 7
must: true
xp: 20
summary: Designing systems around events (facts that happened) published to a broker, so producers and consumers are decoupled in time and knowledge, at the price of eventual consistency and harder debugging.
readingMinutes: 18
exercises: []
---

## TL;DR

- In an **event-driven architecture (EDA)** components communicate by publishing **events** (immutable facts about something that happened, like `OrderPlaced`) to a broker, and other components **react** to them. The producer does not know who consumes the event, or whether anyone does.
- This gives **loose coupling** (add a consumer without touching the producer), **temporal decoupling** (the consumer can be down; the broker buffers), **independent scaling** and natural **fan-out**. It costs **eventual consistency**, harder end-to-end reasoning and debugging, duplicates and reordering to handle, and schema-evolution discipline.
- Distinguish four things people lump together: **event notification** (thin event, consumers call back for data), **event-carried state transfer** (fat event, consumers keep a local copy), **event sourcing** (events are the source of truth) and **CQRS** (separate write and read models). Fowler's "What do you mean by Event-Driven?" is the classic reference.
- Two coordination styles: **choreography** (services react to each other's events, no central brain) and **orchestration** (a coordinator tells services what to do). Both appear in [sagas](/chapters/saga-pattern).
- The hard parts are reliability and correctness: publish atomically with your DB write ([transactional outbox](/chapters/transactional-outbox)), assume at-least-once delivery and make consumers idempotent ([delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers)), handle ordering ([message ordering](/chapters/message-ordering)) and poison messages ([dead-letter queue](/chapters/dead-letter-queue)).

## Commands, events and queries

Three kinds of message, often confused:

| | Command | Event | Query |
|---|---|---|---|
| Meaning | "Do this" (intent) | "This happened" (fact) | "Tell me this" |
| Naming | Imperative: `ChargeCard` | Past tense: `PaymentCaptured` | `GetOrder` |
| Recipients | One specific handler | Zero to many subscribers | One |
| Can be rejected? | Yes | No, it already happened | n/a |
| Coupling | Sender knows the receiver | Publisher knows nobody | Caller knows the responder |

The defining property of an event is that the publisher does not care what happens next. If the publisher needs a particular outcome (the card must be charged), it is really sending a command, and hiding a command behind an event creates implicit, hard-to-find coupling.

## The shape of an event-driven system

```mermaid
flowchart LR
    subgraph Producers
        O["Orders service"]
        P["Payments service"]
    end
    O -- "OrderPlaced" --> B[["Event broker (Kafka, RabbitMQ, SNS+SQS, EventBridge)"]]
    P -- "PaymentCaptured" --> B
    B --> I["Inventory: reserve stock"]
    B --> N["Notifications: send email"]
    B --> A["Analytics: update dashboards"]
    B --> S["Search: update index"]
```
*One event, many independent reactions. Adding the Search consumer required no change to Orders.*

Compare with request/response: Orders would call Inventory, Notifications, Analytics and Search directly, knowing each address and API, and its latency and availability would be the sum and product of theirs.

### Topologies

- **Broker topology** (the common one): no central mediator; events flow through channels and consumers chain further events. Highly decoupled and scalable, but the overall workflow is implicit.
- **Mediator topology**: a central orchestrator receives the initial event and drives the steps, giving visibility and error handling at the cost of a coordination component. Workflow engines (Temporal, AWS Step Functions, Camunda) are this.

## Four patterns hiding under "event-driven"

```mermaid
flowchart TD
    E["Event-driven"] --> N["1. Event notification: small event, consumer calls back for details"]
    E --> S["2. Event-carried state transfer: event holds the data, consumer keeps a local replica"]
    E --> ES["3. Event sourcing: the log of events is the system of record"]
    E --> CQ["4. CQRS: separate command model and read model, often fed by events"]
```

1. **Event notification.** `{ "type": "CustomerAddressChanged", "customerId": 42 }`. Low coupling on data, but consumers must call the source service to learn the new address, recreating runtime dependency and load on the source.
2. **Event-carried state transfer.** The event carries the changed data (`newAddress: {...}`). Consumers store what they need locally and never call back, so they keep working if the source is down. Cost: data duplication, eventual consistency, bigger events, and consumers coupled to the event schema.
3. **[Event sourcing](/chapters/event-sourcing).** State is derived by replaying an append-only log of events; the log is the truth. Gives full audit and time travel, but is a heavy modelling commitment. You can do EDA without event sourcing.
4. **[CQRS](/chapters/cqrs).** Writes go to one model, reads come from denormalised views built by consuming events. Often paired with the above.

Most systems should start with notification or state transfer on a durable log, and adopt sourcing and CQRS only where their specific benefits are needed.

## Choreography vs orchestration

```mermaid
sequenceDiagram
    autonumber
    participant O as Orders
    participant I as Inventory
    participant P as Payments
    participant S as Shipping
    Note over O,S: Choreography: each service reacts to events
    O->>I: OrderPlaced (event)
    I->>P: StockReserved (event)
    P->>S: PaymentCaptured (event)
    S->>O: OrderShipped (event)
```

```mermaid
sequenceDiagram
    autonumber
    participant Orc as Order orchestrator
    participant I as Inventory
    participant P as Payments
    participant S as Shipping
    Note over Orc,S: Orchestration: coordinator sends commands
    Orc->>I: ReserveStock
    I-->>Orc: StockReserved
    Orc->>P: CapturePayment
    P-->>Orc: PaymentCaptured
    Orc->>S: ShipOrder
    S-->>Orc: Shipped
```

| | Choreography | Orchestration |
|---|---|---|
| Coupling | Lowest, services know only events | Orchestrator knows every participant |
| Visibility | Workflow is implicit, spread across services | Explicit in one place, easy to monitor |
| Failure handling | Each service must emit compensating events | Orchestrator manages retries and compensation |
| Change cost | Adding a step touches several services | Edit the orchestrator |
| Risk | Cyclic dependencies, "where is this order stuck?" | Orchestrator becomes a smart god-service |

Rule of thumb: choreography for simple, short flows and cross-domain notifications; orchestration for long, business-critical workflows with compensation, as in the [saga pattern](/chapters/saga-pattern).

## Reliability: the part interviewers probe

### 1. Publish atomically with your state change (the dual-write problem)

```js
// BROKEN: two systems, no shared transaction
await db.query('INSERT INTO orders ...');
await broker.publish('OrderPlaced', order);   // crash here -> order saved, event lost
```

If the process dies between the two, the DB and the world disagree. Reversing the order loses the DB write instead. The fix is the [transactional outbox](/chapters/transactional-outbox): write the event to an `outbox` table in the **same DB transaction** as the state change, and a relay (a poller or [change data capture](/chapters/change-data-capture), e.g. Debezium) publishes it afterwards.

```js
await db.transaction(async (tx) => {
  const order = await tx.orders.insert(data);
  await tx.outbox.insert({
    id: crypto.randomUUID(),           // doubles as the event id for consumer dedup
    aggregateId: order.id,             // also the partition key, to preserve per-order ordering
    type: 'OrderPlaced',
    payload: JSON.stringify({ orderId: order.id, total: order.total }),
  });
});
// separate relay: SELECT unsent rows ORDER BY id, publish, mark sent (at-least-once)
```

### 2. At-least-once delivery means duplicates

Brokers retry when a consumer does not acknowledge in time, crashes after processing but before ack, or rebalances. "Exactly once" is only achievable end to end as **at-least-once delivery plus idempotent processing**. Kafka's idempotent producer and transactions give exactly-once within Kafka read-process-write pipelines, but side effects (emails, payments, calls to other systems) still need idempotency.

```js
// idempotent consumer: dedupe on event id in the same transaction as the side effect
async function handle(event) {
  await db.transaction(async (tx) => {
    const inserted = await tx.query(
      'INSERT INTO processed_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING', [event.id]);
    if (inserted.rowCount === 0) return;            // already processed
    await applyBusinessEffect(tx, event);
  });
  // ack only after the transaction commits
}
```

See [idempotency](/chapters/idempotency) and [delivery guarantees and idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers).

### 3. Ordering

Global ordering does not scale. Brokers guarantee order only **within a partition/queue**. Choose a partition key (usually the aggregate id, such as `orderId`) so all events for one entity are ordered, and design consumers to tolerate out-of-order events across entities (version numbers, "ignore if older than what I have"). Parallel consumers and retries can still reorder within one key unless you serialise. See [message ordering](/chapters/message-ordering) and [consumer groups and partitions](/chapters/consumer-groups-partitions).

### 4. Poison messages and failures

A message that always fails blocks a partition if retried forever. Use bounded retries with backoff, then route to a [dead-letter queue](/chapters/dead-letter-queue) with metadata, alert, and provide a replay tool. Distinguish transient errors (retry) from permanent ones (DLQ at once).

### 5. Backpressure and consumer lag

Producers can outrun consumers. Monitor **consumer lag** (messages behind the head) and age of oldest message; autoscale consumers on lag up to the partition count; apply [backpressure](/chapters/backpressure) or shed load when a downstream is the bottleneck.

## Schema evolution and contracts

Events are a public API with unknown consumers, and old events may be replayed years later. Practices:

- Version events (`type` plus `schemaVersion`) and keep changes **backward compatible**: add optional fields; never repurpose or remove fields. Consumers ignore unknown fields (tolerant reader).
- Use a schema registry (Avro, Protobuf or JSON Schema with compatibility checks) so incompatible changes fail in CI.
- Use a stable envelope: `id`, `type`, `source`, `time`, `subject`, `dataschema`, matching the CNCF **CloudEvents** spec.
- Avoid leaking internal table structure in events; publish a deliberate domain contract.

## Consistency and the user experience

An event-driven flow is **eventually consistent**: after `POST /orders` returns, the search index, inventory and emails lag by milliseconds to minutes. See [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency). Design for it:

- Return `202 Accepted` with a status resource for long flows, or read-your-writes from the source for the user's own data.
- Show "processing" states in the UI; push final status by [WebSockets](/chapters/websockets-real-time) or polling.
- Make each consumer tolerate being behind; avoid synchronous reads of other services' data in the middle of the flow.

## Observability

Tracing a flow that hops through a broker needs deliberate work: propagate a **correlation id** and trace context (`traceparent`) in event headers, log event ids, and track per-consumer lag, error and DLQ rates. Without this, "why did the customer not get an email?" becomes archaeology. See [logging, metrics and tracing](/chapters/logging-metrics-tracing).

## When to use EDA, and when not

Use it for: fan-out to many independent reactions; integrating bounded contexts without runtime coupling; absorbing traffic spikes with a buffer ([async processing](/chapters/async-processing-background-jobs)); audit trails and streaming analytics; workflows that tolerate eventual consistency.

Avoid or limit it for: operations that need an immediate, definitive answer (checking a password, reading a balance before a withdrawal); small systems where a function call is fine; teams without the operational maturity to run brokers and debug asynchronous flows. A mix is normal: synchronous APIs for queries and user-facing commands, events for propagation.

## Real-world examples

- **LinkedIn** invented Kafka to move activity data and metrics between systems as an ordered log; it now carries trillions of messages per day.
- **Uber** uses Kafka as a backbone for trip events, driving pricing, ETAs, fraud and analytics, and has written about multi-region Kafka replication and reliable reprocessing with retry and DLQ topics.
- **Netflix** publishes events from services into Kafka and Flink pipelines for personalisation, monitoring and the Keystone data pipeline.
- **Amazon** advises EventBridge and SNS/SQS for decoupled, serverless EDA; an order placed fans out to fulfilment, billing and notification workflows.
- **Shopify** uses Kafka and CDC (Debezium) to stream database changes for downstream systems.
- **Banks** use event logs for ledger-like audit trails and event sourcing in core systems.

## Trade-offs

| Benefit | Cost |
|---|---|
| Loose coupling: add consumers without changing producers | Implicit flow: hard to see who reacts to what; hidden dependencies |
| Temporal decoupling and resilience: broker buffers during outages | Eventual consistency; users may see stale data |
| Independent scaling of consumers; absorbs spikes | Duplicates, reordering, poison messages to handle |
| Natural audit/replay (with a durable log) | Schema evolution must be managed for years |
| Fan-out and real-time integrations | Debugging and testing across async hops is hard; needs tracing |
| Decoupled failure domains | Broker becomes critical infrastructure (HA, retention, capacity) |

## Common pitfalls

- **Dual writes** without an outbox, silently losing or inventing events.
- **Assuming exactly-once** or in-order delivery; consumers that are not idempotent.
- **Commands disguised as events**: `SendWelcomeEmail` published and expected to be handled. Name events as facts and keep intent in commands.
- **Event-carried state that is too fat** (whole aggregates, PII) leaks internals and spreads sensitive data across the platform; or too thin, forcing synchronous call-backs that reintroduce coupling.
- **Event spaghetti**: chains of services reacting to each other with cycles and no owner of the end-to-end process. Use orchestration for critical flows and document event flows.
- **Ignoring schema evolution** until a breaking change takes down consumers.
- **Unbounded retries** blocking partitions; no DLQ or no replay tooling.
- **Hot partition keys** (everything keyed by tenant of the biggest customer).
- **Consumer lag unmonitored** until the data is hours stale.
- **Using the broker as a database** for ad hoc queries rather than building read models.
- **Treating the event log as private to the producer**: consumers depend on the contract, so changes need governance.

## Interview questions

### Q: What is event-driven architecture and why use it?

Components communicate by publishing immutable events about things that happened to a broker; other components subscribe and react. Benefits: loose coupling (producers do not know consumers), temporal decoupling (consumers can be down), independent scaling, easy fan-out and extensibility. Costs: eventual consistency, implicit flows, duplicate and out-of-order handling, and more complex debugging.

### Q: What is the difference between an event and a command?

A command is an intent addressed to a specific handler that can be rejected ("ChargeCard"). An event is a past-tense fact with any number of subscribers, which cannot be rejected ("PaymentCaptured"). If the publisher expects a specific reaction, it is a command in disguise and should be modelled and routed as one.

### Q: Explain event notification vs event-carried state transfer.

Notification publishes a minimal event and consumers fetch details from the source: little data duplication but a runtime dependency on the source. State transfer includes the data in the event so consumers keep local replicas and never call back: more resilient and faster, but duplicated data, bigger contracts and eventual consistency.

### Q: Choreography vs orchestration: when each?

Choreography has services react to one another's events with no central controller: low coupling, good for simple flows and notifications, but the process is hard to see and to change. Orchestration uses a coordinator that issues commands and tracks state: explicit and easier to monitor and compensate, at the cost of a central component. Prefer orchestration for long, critical, multi-step business processes.

### Q: What is the dual-write problem and how do you solve it?

Updating the database and publishing to a broker are two operations without a shared transaction, so a crash between them leaves them inconsistent. Solve with the transactional outbox: write the event to an outbox table in the same transaction as the state change and have a relay or CDC publish it with at-least-once semantics; consumers dedupe by event id. Alternatives: event sourcing (the event is the state), or CDC directly off the state table.

### Q: Can you get exactly-once processing?

Not as a delivery guarantee across independent systems. You get at-least-once delivery and make processing idempotent so the effect happens once: dedupe table keyed by event id in the same transaction, natural idempotency (upsert, set to value), or version checks. Kafka's transactions give exactly-once for consume-transform-produce within Kafka, but external side effects still need idempotency.

### Q: How do you preserve ordering?

Order is guaranteed only within a partition or single queue. Partition by the entity key so its events share a partition, process each partition sequentially, and in consumers use sequence numbers or versions to discard stale updates. Avoid designs requiring global order; retries and parallelism can reorder events unless you block the partition.

### Q: What do you do with messages that keep failing?

Retry transient failures with exponential backoff and jitter up to a limit, optionally through delay topics so the main partition is not blocked, then move the message to a dead-letter queue with the error and original metadata. Alert on DLQ depth, fix the bug or data, and replay. Permanent errors (validation, unknown type) go to the DLQ immediately.

### Q: How do you evolve event schemas safely?

Keep changes backward compatible: add optional fields, never remove or change meaning, version the event types, and use tolerant readers. Enforce compatibility checks in CI through a schema registry. For breaking changes, publish a new event type or version in parallel (dual-publish) and migrate consumers, then retire the old one. Remember old events remain in the log and may be replayed.

### Q: How do you debug a flow across several services and a broker?

Propagate correlation id and trace context in event headers; log event id, type and consumer on each handling; use distributed tracing (spans linked across publish/consume); monitor consumer lag, retry and DLQ rates; keep retention long enough to replay. A workflow engine or a status table aids visibility for business-critical flows.

### Q: Does event-driven mean eventually consistent? How do you handle UX?

Generally yes, for state derived by consumers. Handle with `202 Accepted` and status endpoints, optimistic UI, read-your-writes from the primary data for the user's own changes, and clearly displayed "pending" states. If a business rule truly needs strong consistency, keep it inside a single service and transaction.

### Q: Kafka vs RabbitMQ vs SQS for EDA?

Kafka is a replicated, partitioned, retained log: high throughput, replay, multiple consumer groups, ordering per partition; best for event streams and sourcing. RabbitMQ is a smart broker with flexible routing (exchanges), per-message acks and priorities; best for task distribution and complex routing. SQS is fully managed, simple queue with scaling and no operations burden (FIFO queues for ordering and dedupe). See [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs) and [pub/sub](/chapters/pub-sub-pattern).

## Further reading

- Martin Fowler, "What do you mean by 'Event-Driven'?" (martinfowler.com, 2017) and "Event Sourcing" / "CQRS".
- Gregor Hohpe and Bobby Woolf, *Enterprise Integration Patterns* (2003).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters on stream processing and derived data.
- Chris Richardson, microservices.io: "Transactional outbox", "Saga", "Event-driven architecture".
- Mark Richards, *Software Architecture Patterns*, "Event-Driven Architecture".
- CloudEvents specification (cloudevents.io), Confluent documentation on schema registry and compatibility.
- Jay Kreps, "The Log: What every software engineer should know about real-time data's unifying abstraction" (2013).

## Hands-on practice

Build a small choreographed flow (`OrderPlaced` to `PaymentCaptured` to `ShipmentCreated`) with an in-process event bus, then add the reliability pieces the chapter calls out: at-least-once delivery, idempotent consumers and a dead-letter list.

### Setup

```bash
mkdir eda-lab && cd eda-lab && node --version   # Node.js 24
touch bus.js services.js run.test.js
```

An in-memory bus is enough; no broker is required.

### Steps

1. In `bus.js`, write `publish(type, event)` and `subscribe(type, handler)`. Deliver asynchronously (`queueMicrotask` or `setImmediate`) and retry a handler up to 3 times if it throws.
2. Give every event an `id` (`crypto.randomUUID()`), `type`, `occurredAt` and `version`.
3. In `services.js`, write three small services that only react to events: payment listens to `OrderPlaced`, shipping listens to `PaymentCaptured`, notification listens to both. No service calls another directly.
4. Make the bus deliberately duplicate 20% of deliveries (simulate at-least-once). Observe double shipments.
5. Fix it with an idempotent consumer: keep a `Set` of processed event IDs per handler and skip repeats.
6. Make the payment handler fail permanently for one order. After 3 attempts, move the event to a `deadLetters` array with the error.
7. In `run.test.js`, assert exactly one shipment per paid order despite duplicates, and that the poison event lands in the dead-letter list.

### Done when

- [ ] Without the idempotency check you can show duplicate shipments; with it, exactly one.
- [ ] The failing event is retried 3 times, then dead-lettered, and other orders keep flowing.
- [ ] No service imports another service.
- [ ] Adding a new subscriber needs no change to the publisher.

### Stretch

- Add an outbox: write the order and the event in one array "transaction", and have a relay publish from the outbox.
