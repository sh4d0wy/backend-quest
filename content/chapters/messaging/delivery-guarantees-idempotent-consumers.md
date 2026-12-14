---
title: Delivery Guarantees & Idempotent Consumers
slug: delivery-guarantees-idempotent-consumers
category: messaging
order: 5
must: true
xp: 20
summary: At-most-once, at-least-once and exactly-once delivery, why real systems settle for at-least-once plus idempotent consumers, and how to build them.
readingMinutes: 17
exercises: []
---

## TL;DR

- Three delivery semantics: **at-most-once** (may lose, never duplicates), **at-least-once** (never loses, may duplicate), **exactly-once** (each message's effect happens once).
- Which one you get is decided by **the order of "do the work" and "acknowledge"** in the consumer: ack first then work gives at-most-once; work first then ack gives at-least-once.
- True exactly-once *delivery* over an unreliable network is impossible (the Two Generals problem): a sender that gets no ack cannot know whether the receiver processed the message. What systems offer is **exactly-once processing** = at-least-once delivery + **idempotent** or **transactional** effects.
- Default recommendation: **at-least-once + idempotent consumers**. Dedupe by a stable **message ID** with a unique constraint, in the *same transaction* as the side effect.
- Kafka offers idempotent producers and transactions (exactly-once within Kafka's read-process-write loop). SQS FIFO deduplicates for 5 minutes. Neither extends to external side effects such as emails or third-party APIs.
- The same idea powers [idempotency keys](/chapters/idempotency) for HTTP APIs.

## Where messages can go wrong

```mermaid
sequenceDiagram
    autonumber
    participant P as Producer
    participant B as Broker
    participant C as Consumer
    participant D as Database
    P->>B: publish m-17
    B--xP: ack lost (timeout)
    P->>B: retry publish m-17 (duplicate in the log!)
    B->>C: deliver m-17
    C->>D: apply effect
    C--xB: crash before ack/commit
    B->>C: redeliver m-17 (second effect!)
```
*Figure 1: Duplicates are born at two places: producer retries after a lost ack, and consumer redelivery after a crash before ack.*

Failure points:

1. **Producer to broker:** if the ack is lost, the producer cannot tell whether the broker stored the message. Retrying risks a duplicate; not retrying risks loss.
2. **Broker storage:** acknowledged but only in one replica's memory, then the broker dies. Loss.
3. **Broker to consumer:** delivered but the consumer crashed before processing.
4. **Consumer to side effect to ack:** the effect happened, the ack did not. Redelivery.

## The three semantics

```mermaid
flowchart TD
    subgraph AMO["At-most-once: ack first"]
        A1["Receive"] --> A2["Ack or commit offset"] --> A3["Process"]
        A3 -. "crash here: message lost" .-> A4["Lost"]
    end
    subgraph ALO["At-least-once: work first"]
        B1["Receive"] --> B2["Process"] --> B3["Ack or commit offset"]
        B2 -. "crash before ack: redelivered" .-> B4["Duplicate processing"]
    end
    subgraph EO["Effectively exactly-once"]
        C1["Receive"] --> C2["Process + record message ID atomically"] --> C3["Ack"]
        C2 -. "redelivery" .-> C4["ID seen: skip, just ack"]
    end
```
*Figure 2: The only difference between the first two is the order of two lines of code. The third adds dedup.*

| Semantics | Loss? | Duplicates? | Cost | Use when |
|---|---|---|---|---|
| At-most-once | Possible | No | Cheapest | Metrics, logs, telemetry, where an occasional drop is fine |
| At-least-once | No | Possible | Moderate | Default for business events; pair with idempotence |
| Exactly-once (effect) | No | No (effect deduped) | Highest, needs transactions or dedup storage | Payments, inventory, anything where a double effect is harm |

## Why "exactly-once delivery" is a myth

The **Two Generals problem**: two parties over a lossy channel cannot reach certainty that both have agreed, because the last message (or ack) can always be lost. In messaging terms, any protocol where the sender decides to resend when it hears nothing must accept duplicates, and any protocol that never resends must accept loss. Marketing claims of "exactly-once" always mean one of:

- **Deduplication** on the receiving side (a window or a key), or
- **Atomic commit** of the effect and the consumption position (transactions), or
- Idempotent effects (applying the same message twice changes nothing).

So say "exactly-once *processing*" or "effectively-once", and be ready to explain how.

## Making consumers idempotent

Pick the cheapest technique that fits the effect.

**1. Naturally idempotent operations.** `SET status = 'shipped'`, upsert by key, `PUT`-style replace, delete by ID. Prefer absolute values over deltas: `balance = 100` rather than `balance += 100`. Add a **version or timestamp guard**: apply only if `event.version > row.version`, which also tolerates reordering ([Message Ordering](/chapters/message-ordering)).

**2. A processed-messages table (inbox pattern).** Store each handled message ID with a unique constraint, in the same transaction as the business write.

```js
// Postgres via node-postgres. One transaction: dedupe record + business effect commit or roll back together.
async function handle(client, msg) {
  await client.query('BEGIN');
  try {
    const ins = await client.query(
      'INSERT INTO processed_messages (message_id) VALUES ($1) ON CONFLICT DO NOTHING',
      [msg.id],
    );
    if (ins.rowCount === 0) { await client.query('ROLLBACK'); return; } // duplicate: skip, but still ack
    await client.query(
      'UPDATE accounts SET balance = balance + $1 WHERE id = $2',
      [msg.amount, msg.accountId],
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e; // not acked: broker redelivers
  }
}
```

If the effect and the dedup record are in *different* stores (say the effect is a call to Stripe), you cannot make them atomic: a crash between them yields either a duplicate or a lost effect. Then pass the message ID downstream as the **idempotency key** of that call so the downstream does the dedupe.

**3. Natural business keys with unique constraints.** `UNIQUE(order_id, type)` on `invoices`: inserting the second invoice for the same order fails, and the consumer treats the unique violation as "already done". See [ACID & Transactions](/chapters/acid-transactions).

**4. Deterministic outputs.** If the effect is writing a file or row whose ID is derived from the message (for example S3 key `exports/${msg.id}.csv`), a second run overwrites the same object.

**5. Conditional updates / optimistic concurrency.** `UPDATE ... WHERE version = $expected`: the second attempt matches zero rows. See [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking).

### What makes a good message ID

- Generated by the **producer once per logical event** and reused on every re-send, not generated per attempt.
- Or derived deterministically from the business fact: `hash(orderId + 'paid')`, or Kafka's `(topic, partition, offset)` for consumers that only need to dedupe their own redeliveries (but note a producer-side duplicate gets a *different* offset, so offsets don't dedupe producer retries).
- The dedup store needs a **retention window** longer than the longest redelivery or replay window (SQS: visibility and retention up to 14 days; Kafka replays: whatever you reset to). Expire with a TTL or periodic purge, and size it (see [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation)). Redis `SET key NX EX` works as a cheap, non-transactional dedup cache, but if Redis loses the key, duplicates return.

## What Kafka and others actually give you

**Kafka producer, idempotence.** With `enable.idempotence=true` the broker assigns a producer ID and the producer attaches a sequence number per partition. A retried batch with an already-seen sequence is dropped. This removes duplicates caused by producer retries *within a producer session and partition*. A restart gets a new producer ID, so it does not cover an application-level resend.

**Kafka transactions (exactly-once semantics, EOS).** A producer with a `transactional.id` can write to several partitions/topics and **commit the consumer offsets in the same transaction** (`sendOffsetsToTransaction`). Downstream consumers with `isolation.level=read_committed` see only committed records. Result: consume from topic A, transform, produce to topic B, with the output and the input position committed atomically. Kafka Streams enables this with `processing.guarantee=exactly_once_v2`. The limit: it covers only effects *inside Kafka*. A database write or HTTP call in the middle is outside the transaction.

```mermaid
sequenceDiagram
    autonumber
    participant C as Kafka app (consume-transform-produce)
    participant A as Topic A
    participant B as Topic B
    participant T as Transaction coordinator
    C->>A: poll records
    C->>T: beginTransaction
    C->>B: produce results
    C->>T: sendOffsetsToTransaction (A offsets)
    C->>T: commitTransaction
    T-->>B: mark records committed
    Note over C,T: crash before commit: results aborted, offsets not advanced, safe to redo
```
*Figure 3: Output records and the input offsets commit atomically, so a crash leads to a clean redo, not a duplicate.*

**SQS FIFO.** `MessageDeduplicationId` (or content-based hash) suppresses duplicate *sends* within 5 minutes. Consumers can still see a message twice if the visibility timeout expires before deletion.

**RabbitMQ.** Manual acks and publisher confirms give at-least-once. Auto-ack gives at-most-once. No built-in dedup.

**Database + broker.** The [transactional outbox](/chapters/transactional-outbox) makes *publishing* atomic with the DB write (at-least-once), and the inbox pattern above makes *consuming* idempotent. Together they give end-to-end effectively-once between two services.

## Retries, backoff and poison messages

At-least-once relies on retries. Retry **transient** failures (timeouts, 503s) with exponential backoff and jitter ([Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers)). Do not retry **permanent** failures (malformed payload, validation error) forever: send them to a [dead letter queue](/chapters/dead-letter-queue) after N attempts, otherwise one poison message blocks a partition.

```js
async function processWithRetry(msg, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try { return await handle(msg); }
    catch (err) {
      if (err.permanent || attempt === maxAttempts) throw err; // caller routes to DLQ
      const backoff = Math.min(30000, 2 ** attempt * 100) * (0.5 + Math.random() / 2);
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
}
```

## Real-world examples

- **Payments:** a "ChargeCustomer" command carries `paymentId`. The worker calls the PSP with `Idempotency-Key: paymentId`; the processed table stops duplicate ledger entries. See [Design a Payment System](/chapters/design-payment-system).
- **Inventory:** `OrderPlaced` is applied as `reserve(orderId, sku, qty)` keyed by `(orderId, sku)`, so a replay does not double-reserve.
- **Email sending:** inherently non-idempotent; teams record `(userId, templateId, eventId)` before sending and accept the rare duplicate when the crash lands between send and record. That is a knowing choice of at-least-once for low-harm effects.
- **Stream aggregation:** Kafka Streams with exactly-once v2 for counts and joins over topic data.
- **Metrics/log pipelines:** at-most-once or at-least-once without dedup; duplicates wash out in aggregates.

## Trade-offs

| Approach | Pro | Con |
|---|---|---|
| At-most-once | Simple, fast, no dupes | Silent loss |
| At-least-once + idempotent handler | Robust, scales, broker-agnostic | Dedup storage and discipline in every consumer |
| Kafka EOS transactions | Atomic inside Kafka, no app dedup for Kafka-to-Kafka | Latency and complexity; useless for external side effects |
| Dedup table | Strong, transactional with the DB | Extra write per message, growth, TTL management |
| Redis dedup key | Fast, simple | Not atomic with effect; loses state on eviction/failure |
| Business unique constraints | No extra tables | Only fits some effects |

## Common pitfalls

- **Ack before work** "to avoid retries" and then losing messages on every crash.
- **Dedupe check then act as two separate steps** (`if (!seen) { do(); markSeen(); }`): concurrent redeliveries both pass the check. Use an atomic insert-or-conflict.
- **Dedup record and effect in different transactions**, producing a window where a crash causes loss (mark first) or duplication (mark last).
- **Generating a new message ID on each producer retry.** Dedup becomes useless.
- **Dedup window shorter than replay window** (resetting offsets a week back with 24-hour dedup TTL).
- **Relying on SQS FIFO or Kafka EOS** to protect third-party side effects.
- **Non-idempotent delta events** (`+5`) with no versioning, plus out-of-order delivery.
- **Retrying permanent errors forever**, or acking failed messages silently (swallowing exceptions and then acking).
- **Slow handlers vs visibility timeout / session timeout**, causing concurrent duplicate processing even without crashes.

## Interview questions

### Q: What is the difference between at-most-once, at-least-once and exactly-once?

At-most-once never redelivers, so crashes can lose messages (ack before processing). At-least-once redelivers until acknowledged, so nothing is lost but duplicates occur (process before ack). Exactly-once means the effect occurs once; it is achieved by combining at-least-once with idempotent processing or atomic transactions, not by the network itself.

### Q: Can exactly-once delivery be guaranteed?

Not over an unreliable network: after a lost ack the sender cannot know whether the receiver got and processed the message, so it either resends (duplicate) or does not (possible loss). Systems claiming exactly-once provide exactly-once *processing* by deduplication or transactional commits of effect plus offset.

### Q: How do you make a consumer idempotent?

Prefer naturally idempotent operations (upserts, absolute values, version guards). Otherwise record the message ID in a unique-constrained table in the same transaction as the effect, and skip duplicates (still acking them). For external calls, forward the message ID as an idempotency key.

### Q: How does Kafka's exactly-once work and what are its limits?

Idempotent producers dedupe retries by (producer ID, partition, sequence number). Transactions atomically write output records and commit consumed offsets, and `read_committed` consumers hide aborted data. It covers consume-process-produce within Kafka only; external side effects must still be idempotent.

### Q: A consumer processes a message, writes to the DB, and crashes before committing the offset. What happens?

On restart (or after the rebalance) the partition's new owner resumes from the last committed offset and reprocesses the message. If the DB write was not idempotent, you get a duplicate effect. Fix: dedupe by message ID in the same DB transaction, or make the write an upsert.

### Q: Where would you store dedup IDs and for how long?

In the same database as the business effect (unique key, same transaction) for strongest guarantees; Redis if loss of the dedup state is tolerable. Keep IDs at least as long as the longest possible redelivery or replay window, then purge by TTL.

### Q: Why is dedup in the producer not enough?

The producer can only prevent duplicates it creates. The consumer may still see a message twice from redelivery after a crash, rebalance, or visibility timeout, and messages can be replayed from an old offset. End-to-end safety needs idempotent consumers.

## Further reading

- Confluent, "Exactly-once Semantics is Possible: Here's How Apache Kafka Does it" and KIP-98.
- Apache Kafka documentation: "Message Delivery Semantics".
- Pat Helland, "Life beyond Distributed Transactions" and "Idempotence Is Not a Medical Condition".
- Chris Richardson, microservices.io: "Transactional outbox" and "Idempotent consumer".
- AWS docs: "Amazon SQS FIFO queues exactly-once processing".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11.

## Hands-on practice

Build a consumer that survives crashes and redeliveries and still applies every message's effect exactly once, using at-least-once delivery plus an idempotency table in Postgres. It exercises the chapter's idea that exactly-once effect comes from deduplication, not from the broker.

### Setup

Node.js 24, Docker, and `npm i pg`. The "broker" can be an in-memory array that you deliberately redeliver.

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
```

### Steps

1. Create `accounts(id, balance)` and `processed_messages(message_id text primary key)`.
2. Write a fake broker with `deliver(msg)` that calls your handler and, with 30% probability, "loses the ack" so the same message is delivered again later. Messages look like `{ id, accountId, amount }`.
3. First write a naive handler that does `UPDATE accounts SET balance = balance + $1`. Send 100 messages through the lossy broker and show the final balance is wrong.
4. Rewrite the handler: in one transaction, `INSERT INTO processed_messages ... ON CONFLICT DO NOTHING`, and only if a row was inserted, apply the balance update.
5. Re-run the same 100 messages with heavy redelivery and verify the balance equals the sum of the amounts exactly once.
6. Make the handler `process.exit(1)` at a random point between the insert and the commit, restart, and confirm no money is double counted or lost.

### Done when

- [ ] The naive version produces a balance that differs from the expected sum.
- [ ] The idempotent version always matches the expected sum, regardless of redelivery count.
- [ ] Crashing mid-transaction leaves neither a half-applied update nor a lost message.
- [ ] You can state which step makes the dedup record and the side effect atomic.

### Stretch

- Make the effect a call to an external API and use its idempotency key header instead of the table.
- Add a TTL cleanup job for `processed_messages` and reason about the safe retention window.
