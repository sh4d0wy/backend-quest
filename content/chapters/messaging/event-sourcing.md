---
title: Event Sourcing
slug: event-sourcing
category: messaging
order: 10
must: false
xp: 10
summary: Store every state change as an immutable event and derive current state by replaying them, trading simple reads for a full audit history and time travel.
readingMinutes: 13
exercises: []
---

## TL;DR

- Normal (CRUD) storage keeps only the **current state** and overwrites it. **Event sourcing** stores the **sequence of facts** that happened (`AccountOpened`, `MoneyDeposited`, `MoneyWithdrawn`) in an append-only log. Current state is a *fold* over the events.
- Events are **immutable, past-tense, business-meaningful** facts. Corrections are new events, never edits.
- You get a perfect **audit trail**, **time travel** (state as of any moment), the ability to **rebuild** new read models from history, and natural integration via events.
- You pay in complexity: replay cost (solved with **snapshots**), **event schema evolution**, eventual consistency of read models, and a harder query story, which is why it is nearly always paired with [CQRS](/chapters/cqrs).
- Concurrency is handled with **optimistic locking on the stream version**: append only if the stream is still at the version you read.
- It is not "using Kafka." Kafka can carry events, but an event store is per-aggregate streams with ordered appends and version checks.

## State vs events

A bank account in a CRUD table: `balance = 70`. You cannot tell how it got there, whether it was ever 500, or why. Event sourcing keeps the story:

| seq | event | data |
|---|---|---|
| 1 | AccountOpened | owner=Ada |
| 2 | MoneyDeposited | 100 |
| 3 | MoneyWithdrawn | 50 |
| 4 | MoneyDeposited | 20 |

State is `fold(apply, emptyState, events)` = 70. Accounting has worked this way for centuries: a ledger is append-only and mistakes are fixed with a reversing entry. Git is another example: commits are events, the working tree is derived state.

```mermaid
flowchart LR
    CMD[Command: Withdraw 50] --> AGG[Load aggregate<br/>replay its events]
    ES[(Event store<br/>stream per aggregate)] --> AGG
    AGG --> DEC{Business rules OK?}
    DEC -- yes --> NEW[New event: MoneyWithdrawn]
    DEC -- no --> REJ[Reject command]
    NEW --> APP[Append at expected version]
    APP --> ES
    ES --> PRJ[Projections / subscribers]
    PRJ --> RM[(Read models, search, caches)]
```
*Figure: command handling in an event-sourced system. Decisions come from replayed state; the outcome is a new appended event; projections build read models.*

## Core pieces

- **Event:** immutable record: `eventId`, `streamId` (aggregate ID), `version` (position in stream), `type`, `data`, `metadata` (correlation ID, causation ID, user, timestamp). Named in the past tense.
- **Aggregate:** the consistency boundary from [domain-driven design](/chapters/domain-driven-design). One stream per aggregate (one order, one account). Commands are validated against the aggregate's state; invariants are enforced within one aggregate only.
- **Event store:** append-only storage with two key operations: `append(streamId, expectedVersion, events)` and `read(streamId, fromVersion)`. Implementations: EventStoreDB, a plain PostgreSQL table, DynamoDB, Axon Server.
- **Projection:** a function that consumes events and maintains a read model (a table, a search index, a cache).
- **Snapshot:** a periodic saved state at version N so loading replays only events after N.

### A tiny aggregate in Node.js

```js
const apply = (s, e) => {
  switch (e.type) {
    case "AccountOpened":  return { open: true, balance: 0 };
    case "MoneyDeposited": return { ...s, balance: s.balance + e.amount };
    case "MoneyWithdrawn": return { ...s, balance: s.balance - e.amount };
    default: return s;                        // ignore unknown event types
  }
};
const rehydrate = events => events.reduce(apply, { open: false, balance: 0 });

function withdraw(events, amount) {
  const s = rehydrate(events);
  if (!s.open) throw new Error("account not open");
  if (s.balance < amount) throw new Error("insufficient funds");
  return [{ type: "MoneyWithdrawn", amount }];   // decision -> new events
}
```

Commands may be rejected; events may not. An event records something that already happened, so applying it must never fail on business rules.

### Event store in PostgreSQL

```sql
CREATE TABLE events (
  global_seq BIGSERIAL PRIMARY KEY,           -- total order for projections
  stream_id  TEXT   NOT NULL,
  version    INT    NOT NULL,
  type       TEXT   NOT NULL,
  data       JSONB  NOT NULL,
  metadata   JSONB  NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (stream_id, version)                 -- optimistic concurrency
);
```

The `UNIQUE (stream_id, version)` constraint is the concurrency control. Two concurrent commands both read version 5 and try to append version 6; one insert fails with a unique violation, and that command reloads and retries (see [optimistic vs pessimistic locking](/chapters/optimistic-vs-pessimistic-locking)).

```js
async function append(client, streamId, expectedVersion, events) {
  let v = expectedVersion;
  for (const e of events) {
    v += 1;
    await client.query(
      "INSERT INTO events (stream_id, version, type, data) VALUES ($1,$2,$3,$4)",
      [streamId, v, e.type, JSON.stringify(e)]);      // throws on version conflict
  }
}
```

## Snapshots

A long-lived aggregate (an account with 200k events) is expensive to replay for every command. Store a snapshot `(streamId, version, state)` every N events (say 100). Loading = latest snapshot + events after it. Snapshots are a pure **optimization**: they can be deleted and rebuilt, and the events remain the truth. Most aggregates (an order with ten events) never need them; keep streams short by modeling small aggregates.

## Projections and read models

Projections subscribe to the event log (by `global_seq` checkpoint) and update query-friendly tables: `account_balances`, a search index, a daily-revenue report. Rules:

- Handlers must be **idempotent** (at-least-once delivery) or store the last processed position transactionally with the update.
- **Rebuild** by resetting the checkpoint and replaying from the start. This is the superpower: need a new report you never planned? Build a projection and replay history into it.
- They are **eventually consistent** with the write side: a user may not see their own write immediately. Mitigate by returning the new version and reading with "at least version N", or optimistic UI updates.

```mermaid
sequenceDiagram
    participant U as User
    participant W as Command handler
    participant ES as Event store
    participant P as Projector
    participant R as Read model
    U->>W: Withdraw 50
    W->>ES: append(stream, expectedVersion=3, MoneyWithdrawn)
    ES-->>W: ok (version 4)
    W-->>U: accepted
    ES-->>P: new event (global_seq 981)
    P->>R: UPDATE balance, save checkpoint 981
    U->>R: GET balance (may lag by milliseconds)
```
*Figure: write path commits the event; the projection updates the read model asynchronously.*

## Evolving event schemas

Events live forever, so their shape must evolve without rewriting history. Techniques:

- **Upcasting:** a function that transforms old event versions into the current shape while reading (`MoneyDepositedV1 {amount}` becomes `V2 {amount, currency: "INR"}`).
- **Weak schema:** add optional fields, never remove or repurpose them.
- **New event types** for new meanings, rather than overloading old ones.
- **Copy-transform migration** (write a new stream) as a last resort.

Plan for this on day one: include an event type and version in every event.

## Privacy and deletion

An immutable log conflicts with "right to be forgotten" (GDPR). Common answers: store personal data outside the event (events hold a reference) and delete the referenced record; or **crypto-shredding**: encrypt PII with a per-user key and delete the key to render it unreadable.

## Event sourcing vs the outbox

Event sourcing makes events the source of truth, so publishing them is straightforward (the store is the log; a subscriber forwards new events). If you keep CRUD state and only need reliable publishing, use the [transactional outbox](/chapters/transactional-outbox). Using event sourcing just to publish events is overkill. Event sourcing is also not the same as [event-driven architecture](/chapters/event-driven-architecture): you can have an event-driven system with CRUD stores, and an event-sourced aggregate with no messaging.

## Real-world examples

- **Banking and ledgers:** transactions are the primary data; balances are derived. Audit and reconciliation come free.
- **Order lifecycle** (placed, paid, packed, shipped, returned): the history is the product, including analytics on abandoned steps.
- **Version control and databases:** Git commits, and every database's write-ahead log, are event logs from which state is derived.
- **Collaborative editors** (operation logs) and **trading systems** (order books rebuilt from a stream of orders).
- **Tooling:** EventStoreDB (Event Store Ltd.), Axon Framework, Marten for .NET, plain Postgres or Kafka-based stores.

## Trade-offs

- **Gains:** audit, temporal queries, debugging by replay, new projections from old data, decoupled consumers, natural fit with DDD and CQRS.
- **Costs:** steep learning curve, eventual consistency, schema evolution, no simple ad hoc queries on the write store, operational work for projections (lag, rebuild time), and difficulty deleting data.
- **When to avoid:** simple CRUD apps, data where history has no value, teams new to distributed systems. Apply it to the one or two core subdomains where history matters, not everywhere.
- **Replay time** can reach hours for large histories; plan parallel or incremental rebuilds and blue/green projections.

## Common pitfalls

- **Treating Kafka as the event store** without per-stream concurrency checks, then losing invariants.
- **Giant aggregates / long streams** that make every command slow. Keep aggregates small.
- **Events that are CRUD in disguise** (`OrderUpdated {fields...}`). Capture intent: `ShippingAddressChanged`, `OrderCancelled`.
- **Side effects inside the apply function** (sending email on replay). `apply` must be pure; effects belong in handlers that react to *new* events once.
- **Editing past events** to fix bugs. Append a compensating event instead.
- **Non-idempotent projections** that double count on redelivery.
- **Reading your own write immediately** from a lagging projection and thinking it was lost.
- **Ignoring schema versions** until the first breaking change.

## Interview questions

### Q: What is event sourcing and how is it different from just publishing events?

Event sourcing persists the events themselves as the system of record; state is derived by replay. Merely publishing events (event-driven architecture) keeps a CRUD store as truth and sends notifications on the side. In event sourcing you can delete every read model and rebuild it from the log; in the other case you cannot.

### Q: How do you handle concurrent commands on the same aggregate?

Optimistic concurrency: each append states the expected stream version, and a unique `(stream_id, version)` constraint rejects the loser, who reloads state, re-validates the command and retries or reports a conflict. No long-held locks.

### Q: How do you query current state efficiently?

Do not query the event store for that. Maintain projections (read models) tuned to each query, updated from the event stream, usually alongside [CQRS](/chapters/cqrs). Loading a single aggregate by ID uses replay plus snapshots.

### Q: What are snapshots, and are they required?

A cached state at version N so replays start there. They are an optimization only, never the source of truth, and only needed for streams long enough that replay cost matters.

### Q: How do you change an event's structure after millions are stored?

Never rewrite history. Use upcasters to convert old versions on read, keep additions backward compatible, introduce new event types for changed meaning, and as a last resort migrate to a new stream.

### Q: How do you delete a user's data under GDPR?

Keep PII out of events by storing references, or encrypt it with a per-subject key and delete the key (crypto-shredding). Projections can be rebuilt without the data.

### Q: Why is event sourcing usually paired with CQRS?

The event store is optimized for appending and loading one stream, not for queries across aggregates. CQRS gives you separate read models built from events. See [CQRS](/chapters/cqrs).

## Further reading

- Martin Fowler, "Event Sourcing" and "Focusing on Events" (martinfowler.com).
- Greg Young, "CQRS and Event Sourcing" talks and *Versioning in an Event Sourced System*.
- Vaughn Vernon, *Implementing Domain-Driven Design*.
- Microsoft Azure Architecture Center, "Event Sourcing pattern".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11, "Event Sourcing and Change Data Capture".

## Hands-on practice

Implement a bank account as an event-sourced aggregate in plain Node.js: append-only events, state derived by replay, a snapshot, and one projection. It exercises the core idea that events are the source of truth and current state is a fold over them.

### Setup

Node.js 24 only. Store events in a JSON Lines file `events.jsonl` using `node:fs`.

### Steps

1. Define events `AccountOpened`, `MoneyDeposited`, `MoneyWithdrawn`, each with `accountId`, `version`, `at`, and a payload.
2. Write `append(accountId, expectedVersion, events)` that appends to the file and throws a concurrency error if the stream's current version differs from `expectedVersion`.
3. Write `apply(state, event)` as a pure function and `load(accountId)` that folds all events into `{ balance, open }`.
4. Write command handlers `deposit` and `withdraw` that load state, enforce the rule "balance cannot go negative", and append a new event rather than updating anything.
5. Add a snapshot every 5 events (`{ accountId, version, state }`) and make `load` start from the latest snapshot.
6. Write a projection that scans all events and builds "total deposited per account", then show that you can rebuild it from scratch at any time.
7. Add a new event version (for example `MoneyDeposited` gaining a `currency` field) and write an upcaster that fills the default when reading old events.

### Done when

- [ ] Deleting the snapshot and replaying from zero gives the same balance as loading from the snapshot.
- [ ] Two simulated concurrent withdrawals with the same expected version: exactly one succeeds.
- [ ] A withdrawal that would overdraw is rejected and appends nothing.
- [ ] Old events without `currency` still load correctly through the upcaster.

### Stretch

- Add a time-travel function `balanceAt(accountId, timestamp)`.
- Add a compensating event to model a reversal instead of editing history.
