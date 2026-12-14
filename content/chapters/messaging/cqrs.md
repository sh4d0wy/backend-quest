---
title: CQRS
slug: cqrs
category: messaging
order: 11
must: true
xp: 20
summary: Split the model that changes data (commands) from the model that reads it (queries), so each side can be shaped, stored and scaled for its own job.
readingMinutes: 17
exercises: []
---

## TL;DR

- **CQRS** (Command Query Responsibility Segregation) separates the **write model** (handles commands that change state and enforce rules) from the **read model** (answers queries, shaped for the screen). Origin: Bertrand Meyer's *command-query separation* (a method either changes state or returns data, not both), applied at the architecture level by Greg Young.
- It comes in levels: (1) separate command and query *code paths* on one database; (2) separate *read models/tables* kept in sync; (3) separate *databases* with asynchronous propagation, often with [event sourcing](/chapters/event-sourcing).
- Why bother: read and write workloads differ in shape, scale and consistency needs. Normalized, rule-heavy write models make awkward and slow read models, and one schema serving both gets compromised.
- The price is **eventual consistency** between sides (the user writes, then reads stale data), extra moving parts, and projection plumbing. It is a tool for specific pain, not a default architecture.
- Reliable propagation uses the [transactional outbox](/chapters/transactional-outbox) or [change data capture](/chapters/change-data-capture); projectors must be [idempotent](/chapters/delivery-guarantees-idempotent-consumers).
- You can adopt CQRS without event sourcing and event sourcing without CQRS, but ES nearly always needs CQRS because an event log is poor for queries.

## The problem with one model

A typical CRUD service uses one normalized schema and one set of classes for everything. Trouble appears as the system grows:

- **Reads need joins and aggregations** (an order page showing customer, items, shipping, status, recommendations) while writes want small, consistent, normalized updates. Optimizing one hurts the other: indexes speed reads and slow writes ([indexing](/chapters/indexing)); denormalizing speeds reads and complicates writes ([normalization vs denormalization](/chapters/normalization-vs-denormalization)).
- **Scale differs.** A product catalog may see 1000 reads per write. Scaling the whole service and database for read volume wastes money; ideally you scale reads independently with replicas, caches or a search index.
- **Behavior differs.** Writes enforce invariants (stock cannot go negative, a refund cannot exceed payment) and need transactions. Reads need no invariants and can tolerate staleness.
- **Models bloat.** A single `Order` class carrying write validation, DTO mapping for ten screens and reporting fields becomes a dumping ground.

CQRS resolves this by acknowledging they are two problems.

## Commands and queries

- A **command** expresses *intent to change state*: `PlaceOrder`, `CancelOrder`, `ChangeShippingAddress`. Named as imperative verbs (task-based, not `UpdateOrder`). It can be rejected, returns little or nothing (an ID or acknowledgement), and goes through validation and business rules.
- A **query** asks a question and **never changes state**: `GetOrderSummary`, `ListOrdersForCustomer`. It returns a DTO built for the consumer, with no domain logic.

```mermaid
flowchart LR
    UI[Client / UI]
    UI -- commands --> CH[Command handlers]
    CH --> DM[Domain model<br/>aggregates + invariants]
    DM --> WS[(Write store<br/>normalized / event store)]
    WS -- events / CDC / outbox --> PR[Projector]
    PR --> RS[(Read store<br/>denormalized, search, cache)]
    UI -- queries --> QH[Query handlers]
    QH --> RS
```
*Figure: full CQRS. Commands go through the domain model to the write store; changes are projected asynchronously into read stores that queries hit directly.*

## Levels of CQRS

| Level | What is separated | Consistency | Typical use |
|---|---|---|---|
| 1. Code only | Command handlers and query handlers/DTOs; same DB, same tables | Strong | Cleaner code, thin queries (raw SQL/Views) |
| 2. Read models in same DB | Write tables plus denormalized read tables or materialized views | Strong if updated in same transaction; eventual if async | Dashboards, list screens |
| 3. Separate stores | Write DB (SQL/event store) plus read DB (Elasticsearch, Redis, DynamoDB, read replica) | Eventual | High-scale reads, search, varied query shapes |
| 4. With event sourcing | Event store as write side; projections as read side | Eventual | Audit-heavy, complex domains |

Start at level 1 or 2. Most "we need CQRS" problems are solved there. Level 1 is nearly free: a query handler can bypass the domain model and run a tailored SQL query straight into a DTO, avoiding the ORM and its [N+1 problems](/chapters/n-plus-one-query-problem).

## Keeping the read side in sync

The write store changes; the read store must follow. Options:

1. **Same transaction** (levels 1-2): update the read table in the same transaction as the write. Strongly consistent, but couples them and limits scale.
2. **Event publishing with outbox:** the command handler writes state and an outbox row in one transaction; a relay publishes to a broker; a projector consumes and updates the read store.
3. **CDC:** Debezium tails the write DB's log and feeds projectors, without touching the application code ([change data capture](/chapters/change-data-capture)).
4. **Event sourcing:** the events *are* the write store; projectors subscribe to the stream.

```mermaid
sequenceDiagram
    participant U as User
    participant C as Command API
    participant W as Write DB
    participant B as Broker
    participant P as Projector
    participant R as Read store
    U->>C: POST /orders (PlaceOrder)
    C->>W: TX: insert order + outbox row
    W-->>C: committed
    C-->>U: 202/201 {orderId, version: 1}
    W-->>B: relay publishes OrderPlaced
    B-->>P: OrderPlaced
    P->>R: upsert order_summary (if version newer)
    U->>R: GET /orders/{id}
    Note over U,R: Read may arrive before the projector ran
```
*Figure: write, propagate, project. There is a window where the read model has not yet caught up.*

### A projector in Node.js

The projector must tolerate duplicates and out-of-order delivery. A **version guard** achieves both:

```js
async function onOrderEvent(db, evt) {
  // evt: { orderId, version, type, data }
  await db.query(
    `INSERT INTO order_summary (order_id, version, status, total, customer_name)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (order_id) DO UPDATE
       SET version = EXCLUDED.version, status = EXCLUDED.status, total = EXCLUDED.total
     WHERE order_summary.version < EXCLUDED.version`,   // ignore stale/duplicate
    [evt.orderId, evt.version, evt.data.status, evt.data.total, evt.data.customerName]);
}
```

A command handler and a query handler stay tiny and separate:

```js
// command side: enforces rules, returns just an ack
async function placeOrder(cmd, repo) {
  const order = Order.create(cmd);            // domain rules throw on violation
  await repo.saveWithOutbox(order);           // state + event in one TX
  return { orderId: order.id, version: order.version };
}

// query side: no domain model, shaped for the screen
async function getOrderSummary(readDb, orderId) {
  const { rows } = await readDb.query(
    "SELECT * FROM order_summary WHERE order_id = $1", [orderId]);
  return rows[0] ?? null;
}
```

## Living with eventual consistency

The classic complaint: "I clicked Save and my list doesn't show it." Tactics:

- **Return the result of the command** (or the new version) and let the UI update optimistically, without re-querying.
- **Read-your-writes:** the query carries `minVersion` or a token; the read side waits briefly or falls back to the write store until the projection reaches it. Same idea as [strong vs eventual consistency](/chapters/strong-vs-eventual-consistency) session guarantees.
- **Route the author's reads to the primary** for a short window after a write.
- **Design UX for it:** "Your order is being processed", with a status that flips when ready.
- **Measure projection lag** (event timestamp minus projection time) and alert on it.

Not everything is eventually consistent: validation that needs current data (is the username taken? is there stock?) must check the **write side** (with a uniqueness constraint or aggregate invariant), never a lagging read model.

## Choosing read stores

The point is to pick the best store per query shape:

- **Denormalized SQL table or materialized view** for list screens.
- **Elasticsearch/OpenSearch** for full-text search and faceting.
- **Redis** for leaderboards, counters, session-like data ([Redis basics](/chapters/redis-basics)).
- **Document store/DynamoDB** for key-based lookup at scale.
- **Column store** for analytics.
- **Read replicas** of the write DB: the simplest read scaling ([replication](/chapters/replication)); it gives replication lag, not different shapes.

Multiple read models can coexist, each rebuilt from the same source.

## CQRS and its neighbors

- **[Event sourcing](/chapters/event-sourcing):** orthogonal but synergistic. ES gives you an append-only write side and the ability to rebuild any projection; CQRS gives ES the query side it lacks.
- **[Domain-driven design](/chapters/domain-driven-design):** the write model is the rich aggregate model; the read model is just data.
- **[Saga pattern](/chapters/saga-pattern):** cross-service workflows commonly use commands and events; sagas often keep a read model of progress.
- **Microservices:** a "reporting service" that holds a copy of data from many services (API composition vs CQRS view) is CQRS across service boundaries. See [monolith vs microservices](/chapters/monolith-vs-microservices) for why joins across services are otherwise painful.
- **[Event-driven architecture](/chapters/event-driven-architecture):** the transport for propagation.

## Real-world examples

- **E-commerce catalogs and orders:** writes go to a transactional DB; product search and "my orders" pages are served from Elasticsearch or denormalized tables updated by events. Amazon-style product pages are composites of several read models.
- **Banking apps:** the ledger (write) enforces invariants; the balance and statement views are projections.
- **Microsoft's Azure Architecture Center** documents CQRS with materialized views, and Axon Framework and MediatR (.NET) popularized command/query handler structure.
- **Social feeds:** posts are written once; timelines are read models built by fan-out (see [fan-out](/chapters/fan-out-push-vs-pull)). A precomputed timeline is a textbook read model.
- **Analytics and dashboards:** operational DB writes, a column store updated by CDC for reports.

## Trade-offs

- **Pros:** independent scaling and tuning of reads and writes; simpler, focused models; read models tailored to each UI; enables polyglot persistence; security can differ per side; pairs well with event sourcing and audit.
- **Cons:** more code and components; eventual consistency and its UX consequences; duplicate data; operational overhead (projection lag, rebuilds, backfills, monitoring); harder to reason about for newcomers; failures of the propagation path mean stale reads.
- **When to use:** high read/write skew, complex domain with rich rules, many different query shapes, need for independent scaling, or a team already doing event sourcing.
- **When not:** straightforward CRUD, small teams, data that must be read strongly consistent immediately after writes everywhere. Martin Fowler warns CQRS "adds risky complexity" for most systems; apply it to specific bounded contexts, not the whole application.

## Common pitfalls

- **Applying CQRS system-wide** to a CRUD app. Use it only where the pain is.
- **Validating against the read model**, then allowing duplicates or overspending because it lagged. Enforce invariants on the write side.
- **Non-idempotent or order-sensitive projectors** that double count or regress state on redelivery; use version guards or event IDs, and key by aggregate for per-key order ([message ordering](/chapters/message-ordering)).
- **Dual writes** to the write store and the broker instead of an outbox or CDC.
- **No way to rebuild a read model.** Keep the ability to replay from the source (event log, or a table scan) so schema changes and bugs are recoverable.
- **Commands that return full read data**, collapsing the separation. Return identifiers or acknowledgements.
- **Ignoring lag.** Not measuring or showing it, then debugging "missing" data.
- **CRUD-named commands** (`UpdateOrder`) that hide intent and make rules unclear.
- **Treating read replicas as free CQRS.** They scale reads but the schema is still the write schema.

## Interview questions

### Q: What is CQRS and why use it?

It separates the model that handles commands (state changes with rules) from the model that handles queries (reads). The two have different shapes, scale and consistency requirements, so separating lets each be optimized: a normalized, rule-enforcing write store and denormalized, scalable read stores. Use it when one model is compromised by both jobs, not by default.

### Q: Do you need event sourcing for CQRS, or the reverse?

No to both. CQRS works with a normal SQL write store and projections via outbox or CDC. Event sourcing without CQRS is possible but awkward because the event store cannot answer general queries; in practice ES almost always adds CQRS projections.

### Q: How do you keep read and write models in sync?

In the same transaction for simple cases; otherwise asynchronously: publish events via the transactional outbox or CDC, consume with idempotent projectors using version checks. Add monitoring for lag and a replay or rebuild path.

### Q: A user places an order and the order list does not show it. How do you fix it?

It is eventual-consistency lag. Options: return the created resource and update the UI optimistically; make the read side honor a `minVersion` token (wait or fall back to the write store); route that user's reads to the primary briefly; or design the UX with a "processing" state. Also check projection lag metrics.

### Q: Where do you enforce uniqueness or stock invariants?

On the write side, inside the aggregate and the database (unique constraint, conditional update, optimistic version). Read models are stale by design and must never be the authority for a decision.

### Q: How is CQRS different from read replicas and caching?

A replica has the same schema and only offloads reads, with replication lag. A cache stores query results for speed. CQRS creates *different models* purpose-built for queries, fed by events, and also reshapes the write side around commands. You may use replicas or caches as part of a read store.

### Q: How would you rebuild a read model after a bug in the projector?

Fix the projector, create a new read store (or table), replay all events (or backfill from the write DB or CDC snapshot) into it, run in parallel with live traffic until caught up, then switch reads over and drop the old one (blue/green). This is why you keep the source history.

### Q: What goes wrong if projection events arrive out of order or twice?

Counts double, state regresses. Defend with idempotent handlers (event ID dedupe or versioned upserts, as in the `WHERE version < EXCLUDED.version` example), partition by aggregate so per-entity order holds, and handle gaps by reloading.

## Further reading

- Martin Fowler, "CQRS" (martinfowler.com/bliki/CQRS.html) and "CommandQuerySeparation".
- Greg Young, "CQRS Documents" and conference talks.
- Microsoft Azure Architecture Center, "CQRS pattern".
- Chris Richardson, *Microservices Patterns*, chapter 7 (CQRS views).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (deriving state from event logs).

## Hands-on practice

Split a small Node.js and Postgres order service into a command side that writes normalized tables and a query side that serves a denormalized read table kept in sync by events. It exercises separate write and read models, projections, and living with eventual consistency.

### Setup

Node.js 24, Docker, and `npm i pg`.

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
```

### Steps

1. Create write tables `orders(id, customer_id, status)` and `order_items(order_id, sku, qty, price)`, and a read table `order_summary(order_id, customer_id, item_count, total, status)`.
2. Write a command function `placeOrder(cmd)` that validates the input and inserts into the write tables in one transaction, plus `shipOrder(id)`. It must never read from `order_summary`.
3. In the same transaction, insert a row into an `events` table (`id bigserial`, `type`, `payload jsonb`) describing what happened.
4. Write a projector loop that polls `events` after its last processed id, applies each event to `order_summary` with an upsert, and stores its checkpoint in a `projector_state` table.
5. Write a query function `getSummary(orderId)` that reads only `order_summary`. Add an artificial 2-second delay in the projector and observe a read right after a write returning stale or missing data.
6. Make the projector rebuildable: truncate `order_summary`, reset the checkpoint to 0, and replay all events to the same result.

### Done when

- [ ] Commands touch only write tables and queries touch only the read table.
- [ ] A read immediately after a command can be stale, and becomes correct after the projector catches up.
- [ ] Dropping and rebuilding `order_summary` from events yields identical rows.
- [ ] Running the projector twice over the same events does not double count totals.

### Stretch

- Return the new version from the command and have the query wait until the read model reaches it (read-your-writes).
- Add a second read model, for example revenue per customer, from the same events.
