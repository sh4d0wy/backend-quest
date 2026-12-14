---
title: Idempotency
slug: idempotency
category: api-design
order: 4
must: true
xp: 20
summary: Make retries safe, so a request that arrives twice has the same effect as one that arrives once.
readingMinutes: 25
exercises: [idempotency-key-store]
---

## TL;DR

- An operation is **idempotent** if doing it once or many times leaves the system in the same state. `set balance = 100` is idempotent; `balance += 100` is not.
- Networks fail *ambiguously*: when a request times out, the client cannot tell whether the server never got it, or did the work and the response got lost. The only safe recovery is to **retry**, and retries are only safe if the operation is idempotent.
- "Exactly-once delivery" is not achievable over an unreliable network. What real systems build is **at-least-once delivery + idempotent processing = effectively-once**.
- The standard tool for non-idempotent writes (payments, orders) is an **idempotency key**: the client generates a unique key per logical operation and sends it with every retry; the server records the key with the result and replays the stored result for duplicates.
- The hard parts are the edge cases: two retries arriving *concurrently*, a crash *between* doing the work and recording the key, the same key reused with a *different* payload, and how long to keep keys.

## What idempotency means

In math, `f` is idempotent when `f(f(x)) = f(x)`. In backend systems the definition is about **side effects on server state**, not about the response:

> Making the same request N times (N ≥ 1) has the same effect on the server as making it once.

The *response* can differ. `DELETE /orders/42` may return `204` the first time and `404` the second, and it is still idempotent, because after either call order 42 is gone.

Do not confuse idempotent with **safe**. A safe method has *no* side effects (reads). Every safe method is idempotent, but not the other way round.

| HTTP method | Safe | Idempotent (per RFC 9110) | Notes |
|-------------|------|---------------------------|-------|
| `GET`, `HEAD`, `OPTIONS` | yes | yes | Must not change state. Logging and metrics don't count. |
| `PUT` | no | yes | Replaces the whole resource with the given representation. Sending it twice gives the same result. |
| `DELETE` | no | yes | The resource is gone after one call or ten. |
| `POST` | no | **no** | "Create a new thing" / "do an action". Two POSTs normally create two things. |
| `PATCH` | no | **not guaranteed** | `{"name": "Ada"}` is idempotent; `{"op": "increment", "path": "/count"}` is not. |

RFC 9110 makes idempotency a *promise the server makes*: clients, proxies and libraries may automatically retry idempotent requests. If your `PUT` handler secretly appends to a list, you break that promise and infrastructure you don't control will eventually duplicate data.

## Why it matters: the ambiguous failure

Every remote call has three outcomes: success, failure, and **unknown**. Timeouts, connection resets and 502/504 from a load balancer all land in "unknown".

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (mobile app)
    participant LB as Load balancer
    participant P as Payments API
    participant DB as Database
    C->>LB: POST /payments amount=500
    LB->>P: forward
    P->>DB: INSERT payment, debit card
    DB-->>P: OK
    P--xLB: response lost (pod restarts / network blip)
    LB-->>C: 504 Gateway Timeout
    Note over C: Did the payment happen? Client cannot know.
    C->>LB: retry POST /payments amount=500
    LB->>P: forward
    P->>DB: INSERT payment, debit card
    DB-->>P: OK
    P-->>C: 201 Created
    Note over DB: Customer charged twice
```
*Figure: a lost response plus a naive retry turns one payment into two.*

The client has two bad options without idempotency: don't retry (lose the payment if it really failed) or retry (risk a double charge). Idempotency removes the dilemma: retry freely, because duplicates are absorbed.

Retries come from far more places than your own code:
- client SDKs and HTTP libraries with automatic retry,
- users double-clicking "Pay" or refreshing the page,
- load balancers and service meshes retrying on connection errors,
- message brokers redelivering a message whose ack was lost,
- job schedulers re-running a job after a worker crash,
- webhook senders retrying until they get a `2xx`.

### Exactly-once is a myth, effectively-once is the goal

A sender can't distinguish "message lost" from "ack lost", so it must choose:

| Delivery guarantee | How | Risk |
|--------------------|-----|------|
| At-most-once | Send, never retry | Messages lost |
| At-least-once | Retry until acked | Duplicates |
| "Exactly-once" | At-least-once **plus** the receiver deduplicates | Correct, if dedup is done right |

Kafka, SQS, RabbitMQ, webhooks and HTTP clients with retries are all at-least-once at the application level. When a vendor says "exactly-once", read the fine print: it covers a specific boundary (for example Kafka's idempotent producer prevents duplicate *writes to the log* caused by producer retries; it doesn't stop *your consumer* from processing a message twice after a crash before committing the offset). The last step, applying the effect, is always your job.

## Techniques for making operations idempotent

Pick the cheapest one that fits. They are listed from simplest to most general.

### 1. Design the operation to be naturally idempotent

- **Absolute values instead of deltas.** `SET status = 'shipped'` instead of "advance status". `PUT /users/7/email {"email": "a@b.c"}` instead of "append email".
- **Client-chosen IDs.** Let the client generate the resource ID (UUID) and use `PUT /orders/{id}`. A retry targets the same ID, so it overwrites instead of creating a second order.
- **Upserts.** `INSERT ... ON CONFLICT (id) DO NOTHING` (or `DO UPDATE`) makes inserts repeatable.

### 2. Unique constraints on a natural key

If the business already has a uniqueness rule, let the database enforce it: "one payment per invoice", "one refund per return", "one row per (user_id, day) in a streak table".

```sql
CREATE UNIQUE INDEX payments_invoice_uq ON payments (invoice_id);

INSERT INTO payments (id, invoice_id, amount_cents)
VALUES ($1, $2, $3)
ON CONFLICT (invoice_id) DO NOTHING
RETURNING id;
-- no row returned => it was a duplicate; SELECT the existing one and return it
```

The constraint is checked atomically by the database, so it also handles two retries arriving at the same time, which an application-level "check then insert" does not.

### 3. Conditional updates (state machines and versions)

Make a transition valid only from the expected previous state:

```sql
UPDATE orders SET status = 'paid', paid_at = now()
WHERE id = $1 AND status = 'pending';
-- 1 row updated: we did the transition. 0 rows: already paid (or cancelled): don't redo side effects.
```

The same idea at the HTTP level is optimistic concurrency with `ETag` / `If-Match`: the server rejects the write with `412 Precondition Failed` if the resource changed since the client read it. See [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking).

### 4. Idempotency keys (the general solution for POST)

When an operation is inherently "do something new" (charge a card, send money, place an order) and there is no natural key, the client supplies one.

**Protocol**
1. The client generates a unique key (a UUIDv4 is typical) **once per logical operation**, before the first attempt, and stores it with the pending operation.
2. It sends the key in a header, conventionally `Idempotency-Key: 8e03978e-40d5-43e8-bc93-6894a57f9324` (being standardized in the IETF draft *The Idempotency-Key HTTP Header Field*).
3. Every retry of *that* operation reuses the *same* key. A new operation gets a new key.
4. The server guarantees: for a given (client, key), the operation executes at most once, and every request with that key gets the result of that one execution.

```mermaid
flowchart TD
    A["Request arrives with Idempotency-Key K"] --> B{"Key K present?"}
    B -- "no" --> R0["Process normally (or 400 if the endpoint requires a key)"]
    B -- "yes" --> C["Atomically INSERT record (scope, K, request hash, status = in_progress)"]
    C -- "insert succeeded: first time" --> D["Execute business logic"]
    D --> E["Save status code + body, status = completed (same transaction as the business write)"]
    E --> F["Return response"]
    C -- "unique violation: seen before" --> G{"Request hash matches stored hash?"}
    G -- "no" --> H["422 Unprocessable: key reused with a different payload"]
    G -- "yes" --> I{"Stored status?"}
    I -- "in_progress" --> J["409 Conflict: original request still running, retry later"]
    I -- "completed" --> K["Replay stored status code + body"]
```
*Figure: server-side handling of an idempotency key. The atomic insert is what makes concurrent duplicates safe.*

The record usually looks like this:

```sql
CREATE TABLE idempotency_keys (
  scope          text        NOT NULL,           -- e.g. account id: keys are per client, never global
  key            text        NOT NULL,
  request_hash   text        NOT NULL,           -- hash of method + path + canonical body
  status         text        NOT NULL,           -- 'in_progress' | 'completed'
  response_code  int,
  response_body  jsonb,
  locked_at      timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);
```

And the core of a handler (Node.js, `pg`-style client; error handling trimmed for focus):

```js
async function createPayment(req, res) {
  const key = req.get('Idempotency-Key');
  if (!key) return res.status(400).json({ error: 'Idempotency-Key header required' });
  const scope = req.user.accountId;
  const hash = sha256(JSON.stringify({ path: req.path, body: req.body }));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO idempotency_keys (scope, key, request_hash, status)
       VALUES ($1, $2, $3, 'in_progress')
       ON CONFLICT (scope, key) DO NOTHING
       RETURNING key`,
      [scope, key, hash],
    );

    if (inserted.rowCount === 0) {
      // Seen before. (A concurrent first attempt still holds its row lock, so a
      // committed duplicate blocks here until that attempt commits or rolls back.)
      await client.query('ROLLBACK');
      const { rows: [prev] } = await pool.query(
        'SELECT * FROM idempotency_keys WHERE scope = $1 AND key = $2', [scope, key]);
      if (prev.request_hash !== hash) return res.status(422).json({ error: 'Key reused with different request' });
      if (prev.status !== 'completed') return res.status(409).json({ error: 'Request in progress' });
      return res.status(prev.response_code).json(prev.response_body);
    }

    const payment = await insertPaymentRow(client, scope, req.body);   // the business write
    const body = { id: payment.id, status: payment.status };
    await client.query(
      `UPDATE idempotency_keys SET status = 'completed', response_code = 201, response_body = $3
       WHERE scope = $1 AND key = $2`,
      [scope, key, body],
    );
    await client.query('COMMIT');   // key and payment become visible together, or not at all
    return res.status(201).json(body);
  } catch (err) {
    await client.query('ROLLBACK');  // key row disappears too, so a retry can run again
    throw err;
  } finally {
    client.release();
  }
}
```

Because the key row and the payment row commit **in one transaction**, there is no window where the payment exists but the key doesn't (which would allow a double charge), or the key exists but the payment doesn't (which would replay a success that never happened).

#### When the work isn't in your database

The single-transaction trick only works if all the side effects live in the same database. Calling a card network, sending an email or publishing to Kafka can't be rolled back. Options, from best to worst:
- **Pass the key downstream.** Most payment providers accept their own idempotency key. Derive it from yours (e.g. `K + ":charge"`) so a retry of your handler is a retry, not a new charge, at the provider.
- **Record progress in phases.** Store "recovery points" on the key record (`started`, `charge_created`, `finished`). A retry resumes from the last completed phase instead of starting over. This is how Stripe-style key implementations on Postgres handle multi-step requests.
- **Transactional outbox.** Write the message to an `outbox` table in the same transaction as the business row; a separate relay publishes it (at-least-once) and consumers deduplicate. See [Transactional Outbox](/chapters/transactional-outbox).

#### Key lifecycle decisions

| Decision | Common choice | Why |
|----------|---------------|-----|
| Who generates the key | The client | Only the client knows that two HTTP attempts are the same logical operation. A server-generated key per request is useless. |
| Scope | Per account / API credential | Global keys let one client collide with, or even read, another client's stored response. |
| Retention | At least the client's maximum retry window; Stripe documents keys being prunable after 24 hours | Too short: a late retry executes twice. Too long: storage grows. Expire with a TTL / nightly delete job. |
| Payload mismatch | Reject (`422`, or `400` with an error type) | The same key with a different amount is almost always a client bug; silently replaying the old result hides it. |
| Concurrent duplicate | `409 Conflict` (client backs off and retries), or block until the first finishes | Never run both. |
| What gets stored | Status code + body of the first execution | Stripe replays the first result even if it was a `500`, as long as the endpoint started executing. Validation failures (before execution) aren't stored, so the client can fix the request and retry with the same key. |
| Stuck `in_progress` (server crashed mid-request) | With the single-transaction design the row rolls back on crash. With phased designs, a lock timeout (`locked_at`) lets a later retry take over and resume. | Otherwise the key is blocked forever. |

### 5. Idempotent consumers (messaging)

Message brokers deliver at least once. A consumer that crashes after applying the effect but before acking/committing the offset will see the message again.

```mermaid
sequenceDiagram
    autonumber
    participant B as Broker (Kafka / SQS)
    participant W as Consumer
    participant DB as Database
    B->>W: deliver message id=m-17 (OrderPaid)
    W->>DB: BEGIN, INSERT processed_messages(m-17), apply effect, COMMIT
    W--xB: ack lost (consumer crashes / rebalance)
    B->>W: redeliver m-17
    W->>DB: INSERT processed_messages(m-17)
    DB-->>W: unique violation: already processed
    W->>B: ack (skip effect)
```
*Figure: at-least-once delivery made effectively-once by a dedup table written in the same transaction as the effect.*

Rules for idempotent consumers:
- Dedup on a **stable message ID** set by the producer (event ID, `orderId + eventType`), not on the broker's delivery/receipt handle, which changes per delivery.
- Write the dedup record **in the same transaction** as the effect. Recording it before the effect loses messages on crash; recording it after duplicates them.
- If the effect is naturally idempotent (upsert, conditional update), you may not need a dedup table at all.
- Keep dedup records at least as long as the broker can redeliver (retention, DLQ redrive).

Broker-level help exists but has limits: **SQS FIFO** drops duplicates with the same `MessageDeduplicationId` within a 5-minute window; SQS standard queues are explicitly at-least-once. **Kafka**'s idempotent producer (`enable.idempotence=true`, default in recent clients) uses a producer ID and per-partition sequence numbers so broker-side retries don't append twice. Neither covers your consumer's side effects. More in [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

## Retries need idempotency, and idempotency needs good retries

Idempotency makes retries *safe*; it doesn't make them *wise*. Combine it with:
- **Timeouts** on every call, so "unknown" is detected.
- **Exponential backoff with jitter** (e.g. `sleep(random(0, base * 2^attempt))`), so thousands of clients don't retry in lockstep and flatten a recovering service.
- **A retry budget**: retry only on retryable errors (timeouts, `429`, `503`, connection resets), never on `400`/`422`, and cap attempts.

See [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).

## Real-world examples

- **Stripe API.** Every `POST` accepts an `Idempotency-Key` header. Stripe stores the status code and body of the first request for that key and replays it for later requests with the same key, including `500` errors; it compares incoming parameters with the original and errors if they differ; keys can be pruned after at least 24 hours. Its official SDKs generate a key automatically when they retry. This is the reference design most interviewers have in mind.
- **Stripe webhooks** (and most webhook senders) may deliver the same event more than once and out of order. Receivers are told to record processed event IDs and skip duplicates. Same pattern as idempotent consumers. See [Webhooks](/chapters/webhooks).
- **AWS APIs.** Many mutating EC2 calls (e.g. `RunInstances`) take a `ClientToken`; retrying with the same token returns the original result instead of launching more instances.
- **Kafka.** The idempotent producer de-duplicates producer retries per partition; transactions plus `read_committed` extend this to consume-transform-produce pipelines inside Kafka. Effects outside Kafka (a database write, an email) still need an idempotent consumer.
- **SQS FIFO.** Content-based or explicit deduplication IDs with a 5-minute dedup window. A retry 6 minutes later is a new message.
- **UPI / card checkout in an app.** The "Pay" button disables itself, but the real protection is the order ID / transaction reference created *before* calling the payment provider and passed to it, so a network retry or a refresh after "payment pending" never creates a second debit.

## Trade-offs

| Approach | Pros | Cons | Use when |
|----------|------|------|----------|
| Naturally idempotent design (PUT, upsert, absolute values) | No extra storage, no coordination | Not every operation can be expressed this way | Always try this first |
| Unique constraint on a natural key | Atomic, simple, handles concurrency | Requires a real business key; returns "conflict", so you must fetch and return the existing row | One-per-X rules (payment per invoice) |
| Conditional update / state machine | Cheap; prevents invalid transitions too | Only for updates of existing records | Status transitions, counters with versions |
| Idempotency-key store | Works for any POST; replays exact response | Extra table and writes on every request; retention policy; tricky with external side effects; clients must manage keys | Payments, orders, any non-repeatable action exposed to clients |
| Consumer dedup table | Makes at-least-once delivery effectively-once | Extra write per message; table growth; needs stable message IDs | Every consumer whose effect isn't naturally idempotent |
| Broker dedup (SQS FIFO, Kafka idempotent producer) | Free, no code | Narrow scope (time window, producer to broker only) | As a first layer, never the only one |

Cost to keep in mind: an idempotency-key store adds at least one write per request and a read per duplicate. Storing it in the same database as the business data gives atomicity; storing it in Redis is faster but loses the single-transaction guarantee, so you need phases or a compensating check.

## Common pitfalls

1. **Generating the key per HTTP attempt** (inside the retry loop) instead of per logical operation. Every retry looks new; nothing is deduplicated.
2. **Check-then-insert races.** `SELECT` the key, see nothing, then `INSERT`: two concurrent retries both see nothing and both execute. Use an atomic insert with a unique constraint (or `SETNX` in Redis).
3. **Recording the key outside the business transaction.** A crash between the two writes produces either a double execution or a replayed success that never happened.
4. **Global key namespace.** Without scoping by account, a guessed or colliding key can replay *another customer's* response: a data leak, not just a bug.
5. **Ignoring the payload.** Same key, different amount: replaying the old response silently drops the new request. Store a request fingerprint and reject mismatches.
6. **Deduplicating by payload hash alone** (no key). Two genuinely separate payments of ₹500 to the same merchant look identical. Content-based dedup needs a short window and a business reason.
7. **TTL shorter than the retry window.** Mobile clients that come back online after hours, or messages sitting in a DLQ for days, will slip past an expired key.
8. **Forgetting downstream side effects.** Your handler is idempotent, but it sends the "payment received" email on every retry. Make each side effect idempotent too, or trigger it from the committed state via an outbox.
9. **Treating `PUT` as idempotent when the handler isn't.** A `PUT` that appends to a history list or increments a counter breaks the contract proxies and clients rely on.
10. **Retrying non-retryable errors.** Idempotency stops duplicates; it doesn't stop a client from hammering you with a request that will never succeed.

## Interview questions

### Q: What is idempotency, and how is it different from a safe method?

An operation is idempotent if performing it multiple times has the same effect on server state as performing it once. A safe method has no effect on state at all (`GET`, `HEAD`). All safe methods are idempotent; `PUT` and `DELETE` are idempotent but not safe; `POST` is neither by default. Idempotency is about the effect, not the response: a second `DELETE` may return `404` and still be idempotent.

### Q: Design an idempotent "create payment" API.

Require an `Idempotency-Key` header generated by the client once per payment attempt. Store `(account_id, key)` with a unique constraint, a hash of the request, a status and the response. On a request: atomically insert the key as `in_progress`; if it's new, execute, and in the *same DB transaction* write the payment and mark the key `completed` with the response; return it. If the insert conflicts: payload hash differs → `422`; still `in_progress` → `409` (client retries with backoff); `completed` → replay the stored status and body. Pass a derived key to the external payment provider so its side effect is idempotent too. Expire keys after a retention period longer than the client's retry window (24h+). Mention scoping per account and what happens on a crash mid-request.

### Q: Two requests with the same idempotency key arrive at the same time on different servers. What happens?

Both try to insert the key; the database's unique constraint guarantees only one insert succeeds. The winner executes. The loser sees a conflict and, because the record is `in_progress` (or it blocks on the uncommitted row and then sees `completed`), returns `409` or the replayed response. The key point is that the uniqueness check must be atomic in shared storage (DB unique index, Redis `SET NX`), never an in-memory map or a separate read-then-write.

### Q: Can you guarantee exactly-once delivery with Kafka?

Not end to end with external side effects. Kafka's idempotent producer prevents duplicates caused by producer retries, and transactions give exactly-once semantics for read-process-write flows that stay inside Kafka. But if a consumer writes to a database or calls an API and crashes before committing its offset, the message is redelivered. You get effectively-once by making the consumer idempotent: dedup table keyed by event ID in the same transaction as the effect, or a naturally idempotent write.

### Q: Where should the idempotency key be generated, and why not on the server?

On the client, once per logical operation, and persisted with the pending operation so it survives an app restart. Only the client knows that attempt 2 is a retry of attempt 1. A server-generated ID is assigned per request, so a retry gets a new ID and the duplicate isn't detected. (A server can hand out an ID in a separate "create intent" step, like a payment intent or order draft; the client then confirms that ID, which achieves the same thing.)

### Q: How long should you keep idempotency keys, and what happens after they expire?

At least as long as any client might retry: the max retry window of SDKs, plus offline mobile clients, plus queue/DLQ retention for async flows. 24 hours to a few days is typical. After expiry, a retry with that key is treated as a new request, so the window is a business decision. Clean up with a TTL index, partition drop or periodic delete job.

### Q: Your service is idempotent, but users still get two confirmation emails. Why, and how do you fix it?

The email is a side effect outside the transaction that the key protects, so it fires on each retry (or the consumer that sends it is not idempotent). Fix: send it from committed state, e.g. write an outbox row in the same transaction as the order and have a relay send it, with the email worker deduplicating on the order/event ID; or pass an idempotency key to the email provider if it supports one.

### Q: Is `PATCH` idempotent? Is `POST` ever idempotent?

`PATCH` depends on the patch document: setting fields to values is idempotent, relative operations (increment, append) are not. `POST` isn't idempotent by HTTP semantics, but you can *make* a specific `POST` endpoint idempotent with idempotency keys or natural-key constraints. That's exactly what payment APIs do.

### Q: What's wrong with deduplicating requests by hashing the body?

Two legitimate operations can have identical bodies (paying the same merchant the same amount twice). Hash-based dedup can't tell a retry from a genuine repeat, so it either drops real requests or needs such a short window that it misses slow retries. Use an explicit key and use the hash only to detect *key reuse with a different payload*.

## Further reading

- RFC 9110, *HTTP Semantics*, section 9.2.2 "Idempotent Methods".
- IETF draft, *The Idempotency-Key HTTP Header Field* (httpapi working group).
- Stripe API docs, "Idempotent requests"; Stripe engineering blog, "Designing robust and predictable APIs with idempotency".
- Brandur Leach, "Implementing Stripe-like Idempotency Keys in Postgres" (atomic phases and recovery points).
- AWS Builders' Library, "Making retries safe with idempotent APIs" and "Timeouts, retries, and backoff with jitter".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (exactly-once and idempotence in stream processing).

## Hands-on practice

You will build `POST /payments` that is safe to retry using an `Idempotency-Key` header stored in Postgres, then attack it with concurrent duplicate requests. This exercises key storage, request fingerprinting and the in-flight race.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
mkdir idem-lab && cd idem-lab && npm init -y && npm i pg
```

### Steps

1. Create tables: `payments(id serial primary key, amount int, created_at timestamptz default now())` and `idempotency_keys(key text primary key, request_hash text, status int, response jsonb, created_at timestamptz default now())`.
2. Write a `node:http` server with `POST /payments` that requires an `Idempotency-Key` header (`400` if missing).
3. On a new key, `INSERT ... ON CONFLICT DO NOTHING` the key row first; if you inserted it, do the work and store the response and status in the same transaction as the payment row.
4. On a repeated key with the same body hash, return the stored status and body without inserting a payment. With a different body hash, return `422`.
5. Handle the in-flight case: a duplicate that arrives while the first is still running must wait or return `409`, never create a second payment (add a `pg_sleep(2)` inside the handler to widen the window).
6. Fire 10 identical requests concurrently with `Promise.all` and `fetch`, then run `SELECT count(*) FROM payments`.

### Done when

- [ ] Sending the same request twice with the same key returns the same body and creates one row.
- [ ] 10 concurrent identical requests create exactly one payment.
- [ ] Same key with a different body is rejected.
- [ ] Killing the server mid-request and retrying does not leave a stuck key forever (describe your recovery rule).

### Stretch

- Add key expiry (24 hours) and a cleanup query.
- Compare with using a unique business constraint instead of a key, and write down when each is better.
