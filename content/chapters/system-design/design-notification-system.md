---
title: Design Notification System
slug: design-notification-system
category: system-design
order: 7
must: false
xp: 10
summary: Deliver OTPs, order updates and marketing messages over push, SMS and email reliably, with per-user preferences, rate limits, retries and no duplicates.
readingMinutes: 14
exercises: []
---

## TL;DR

- A notification system accepts **events** ("order shipped", "OTP requested") from many services and turns them into messages on several **channels** (push, SMS, email, in-app) through third-party providers.
- Split traffic by priority. An **OTP** is latency-critical and must go out in seconds; a **marketing blast** is bulk and can wait. They must never share a queue.
- The core shape is: producers, a notification service (validate, template, check preferences, rate limit), **one queue per channel and priority**, stateless workers that call providers, and a delivery log.
- Providers fail and time out, so delivery is **at-least-once**. De-duplicate with an idempotency key per notification, and retry with backoff and a [dead-letter queue](/chapters/dead-letter-queue).
- The hard parts: not spamming users, surviving provider outages (fallback providers), and tracking delivery status from asynchronous callbacks.

## Step 1: Requirements

Ask before drawing (see [System Design Interview Framework](/chapters/system-design-interview-framework)).

**Functional**
- Channels: mobile push (FCM for Android, APNs for iOS), SMS, email, optionally in-app and WhatsApp.
- Triggers: transactional (OTP, order updates, payment receipts), scheduled (reminders), and bulk campaigns.
- Users can opt out per channel and per category. Some messages (OTP, security alerts) ignore marketing opt-outs.
- Templates with localisation and variables.

**Non-functional**
- OTP end to end under about 5 seconds at p99; order updates within a minute; campaigns within hours.
- **At-least-once** delivery, with duplicates suppressed as far as possible. Missing an OTP is worse than a rare duplicate; a duplicated "your order shipped" is merely annoying.
- Highly available: the producing services (checkout) must never fail because notifications are down. That is why they hand off asynchronously.
- Scalable to bursts: a flash sale or a cricket final triggers millions of messages at once.

## Step 2: Estimates

See [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation). Suppose 50 million daily active users and 5 notifications per user per day, so 250 million per day.

- Average: 250M / 86,400 s, about **2,900 per second**. Peak is typically 5 to 10 times: **15,000 to 30,000 per second**.
- Storage for a delivery log: 250M rows per day at about 200 bytes is 50 GB per day, about 18 TB per year. Keep hot data for 30 days in a database, archive the rest to [object storage](/chapters/cdn-object-storage).
- Cost matters more here than elsewhere: SMS costs real money per message (cents), push and email are almost free. Channel choice is a cost decision.

## Step 3: API

Internal services call the notification service. Do not let each service talk to Twilio or FCM directly: you lose preferences, rate limiting, retries and observability.

```http
POST /v1/notifications
Idempotency-Key: order-8841-shipped

{
  "userId": "u_123",
  "type": "order_shipped",          // maps to a template + category + priority
  "channels": ["push", "email"],    // optional; default from user preferences
  "priority": "high",               // critical | high | normal | bulk
  "data": { "orderId": 8841, "eta": "Fri" }
}
-> 202 Accepted { "notificationId": "n_9f2" }
```

`202 Accepted` is deliberate: the request is validated and durably enqueued, not yet delivered. See [Idempotency](/chapters/idempotency), since callers retry and a duplicate call must not send two messages. Other endpoints: `GET /v1/notifications/{id}` for status, `PUT /v1/users/{id}/preferences`, and `POST /v1/campaigns` for bulk.

## Step 4: Data model

| Table / store | Key fields | Notes |
|---|---|---|
| `user_contact` | user_id, email, phone, device_tokens[] | Device tokens change and expire; clean them when FCM/APNs report them invalid |
| `preferences` | user_id, category, channel, enabled, quiet_hours | Small, read on every send, cache in [Redis](/chapters/redis-basics) |
| `templates` | template_id, channel, locale, version, body | Versioned; rendered at send time |
| `notification` | id, user_id, type, idempotency_key (unique), created_at | Source of truth for dedup |
| `delivery_attempt` | notification_id, channel, provider, status, provider_msg_id, attempted_at | Append-only; huge, partition by time. Cassandra or a time-partitioned SQL table fit |

## Step 5: High-level design

```mermaid
flowchart LR
    S1["Order service"] --> API["Notification API"]
    S2["Auth service (OTP)"] --> API
    S3["Campaign scheduler"] --> API
    API --> V["Validate, dedup, preferences, rate limit, render template"]
    V --> Q1["Queue: OTP / critical"]
    V --> Q2["Queue: push (normal)"]
    V --> Q3["Queue: email (normal)"]
    V --> Q4["Queue: bulk"]
    Q1 --> W1["SMS workers"]
    Q2 --> W2["Push workers"]
    Q3 --> W3["Email workers"]
    Q4 --> W2
    W1 --> P1["SMS provider A, fallback B"]
    W2 --> P2["FCM / APNs"]
    W3 --> P3["Email provider (SES, SendGrid)"]
    P1 -. "delivery receipts (webhook)" .-> CB["Callback handler"]
    P3 -. "bounce / delivered" .-> CB
    CB --> LOG[("Delivery log")]
    W1 --> LOG
    W2 --> LOG
    W3 --> LOG
```

Walk through the flow:

1. A producer calls the API (or publishes an event, see [Event-Driven Architecture](/chapters/event-driven-architecture)). The service checks the idempotency key, looks up preferences, applies rate limits, renders the template and writes a `notification` row.
2. The message goes onto a queue chosen by **channel and priority**. Kafka, SQS or RabbitMQ all work; see [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs). SQS-style per-message acknowledgement and visibility timeouts suit job-like work well; Kafka suits very high throughput and replay.
3. Stateless workers pull messages, call the provider, and record the result. Scale workers horizontally on queue depth ([Autoscaling](/chapters/autoscaling)).
4. Providers confirm asynchronously (delivery receipts, bounces). A callback handler updates the log. See [Webhooks](/chapters/webhooks), including signature verification.

To avoid losing events between "write notification row" and "enqueue", use the [Transactional Outbox](/chapters/transactional-outbox): write the row and an outbox record in one transaction, and a relay publishes it.

## Step 6: Deep dives

### Priority isolation

If OTPs share a queue with a 20-million-message campaign, the OTPs wait behind the campaign. Use separate queues, separate worker pools and, ideally, separate provider accounts or sender IDs for critical traffic. Bulk workers are rate-limited on purpose so they never starve transactional capacity. This is a [Bulkhead](/chapters/bulkhead-pattern).

### Preferences, quiet hours and rate limiting

Before enqueuing, evaluate: category opted out? channel disabled? quiet hours (marketing at 3 a.m. is a bug)? Then apply a per-user cap such as "at most 3 marketing pushes per day" using a counter in Redis. See [Rate Limiting](/chapters/rate-limiting). Security messages bypass the caps; marketing never does. Honour unsubscribe links immediately, because legal compliance (CAN-SPAM, GDPR, India's TRAI DLT rules for SMS) depends on it.

### Reliability: retries, deduplication, DLQ

Provider calls fail. The worker pattern:

```js
async function handle(msg) {
  // dedup: the unique (notification_id, channel) insert is the guard
  const first = await db.tryInsertAttempt(msg.id, msg.channel); // false if row exists and is 'sent'
  if (!first) return ack(msg);

  try {
    const res = await provider.send(msg, { timeoutMs: 3000, idempotencyKey: `${msg.id}:${msg.channel}` });
    await db.markSent(msg.id, msg.channel, res.providerId);
    ack(msg);
  } catch (err) {
    if (isPermanent(err)) { await db.markFailed(msg.id, msg.channel, err.code); ack(msg); } // invalid number
    else nack(msg, { delayMs: backoffWithJitter(msg.attempts) });                           // retry later
  }
}
```

- Retry **transient** errors (timeout, 5xx, 429) with exponential backoff and jitter. Never retry permanent ones (invalid token, unsubscribed number).
- After N attempts, move to a **dead-letter queue** for inspection and replay.
- Exactly-once is impossible: a worker can crash after the provider accepted but before recording. Pass the provider an idempotency key where supported and accept a rare duplicate otherwise. See [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers) and [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).

### Provider failure and fallback

Wrap each provider in a [circuit breaker](/chapters/timeouts-retries-circuit-breakers). When SMS provider A's error rate crosses a threshold, route to provider B. For OTP, the app can also fall back from SMS to voice call or email. Keep per-provider health metrics ([SLOs and Alerting](/chapters/slos-slas-alerting)).

### Bulk campaigns

Sending to 20 million users is a **fan-out** job; see [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull). A scheduler splits the audience into chunks of, say, 1,000 users and enqueues chunk jobs onto the bulk queue; workers expand a chunk into per-user messages. Chunking makes the job resumable and parallel. Throttle to the provider's rate limit (e.g. FCM and APNs have per-connection limits; email providers throttle by sender reputation).

### Scheduled notifications

Store `send_at` in a table indexed by time, and have a poller select due rows each second (with `FOR UPDATE SKIP LOCKED` to let many pollers work without overlap), or use delayed queues. Long delays (days) belong in the table, not in queue visibility timeouts.

### Ordering

Per-user ordering ("order placed" before "order shipped") matters little in practice, but with Kafka you can key by user id for per-user order within a partition; see [Message Ordering](/chapters/message-ordering). Include the event time in the payload so the client can drop stale updates.

## Step 7: Scaling and bottlenecks

- **Queues** scale by partitioning and adding consumers. Autoscale workers on queue lag.
- **Preference lookups** are on the hot path: cache them with a short TTL and invalidate on update.
- **Delivery log writes** are the biggest write volume; batch them, partition by time, use a write-optimised store.
- **Provider rate limits** become the real ceiling. Keep multiple provider accounts, pool connections (HTTP/2 to APNs/FCM), and back off on `429`.
- **Thundering herd**: a flash sale triggers a burst. Queues absorb it ([Backpressure](/chapters/backpressure)); shed or delay bulk first ([Load Shedding](/chapters/load-shedding)).
- **Multi-region**: keep the service active in two regions so notifications still flow when one fails.

## Real-world examples

- **OTP flows (UPI apps, banking, food delivery).** Dedicated high-priority SMS path with a registered sender ID, multiple SMS aggregators and automatic failover; the code expires in minutes so a late OTP is as bad as a lost one.
- **Amazon SNS plus SQS** is a common building block: SNS fans a message out to per-channel SQS queues, and workers consume from each.
- **Uber, Airbnb and LinkedIn** have publicly described internal notification platforms with central preference management, template services and per-user rate limiting so product teams do not each integrate providers.
- **Email at scale** relies on provider feedback loops: bounces and spam complaints must feed a suppression list, otherwise sender reputation drops and everything lands in spam.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Queue tech | SQS: managed, per-message ack, simple | Kafka: replay, higher throughput, more ops |
| Delivery semantic | At-least-once + dedup: no loss | At-most-once: no dupes but can lose OTPs |
| Render time | At enqueue: smaller worker, template version pinned | At send: fresher data, more work per send |
| Provider strategy | Single provider: simple, cheap | Multi-provider with failover: resilient, costlier |
| Preferences | Check at enqueue: cheap | Re-check at send: correct if user opts out while queued |

## Common pitfalls

- Sending directly from the business transaction path, so a slow SMS vendor slows checkout.
- One shared queue for OTP and marketing.
- Retrying permanent failures forever, or retrying without backoff and hammering a degraded provider.
- No idempotency, so a retried producer call sends three copies.
- Ignoring invalid device tokens, which wastes quota and hurts push reputation.
- Treating "provider accepted" as "delivered". Track receipts separately.
- Forgetting compliance: opt-out handling, SMS template registration, quiet hours.

## Interview questions

**1. How do you make sure an OTP arrives within seconds even during a campaign?**
Separate queue, worker pool and sender identity for critical traffic; bulk is throttled and cannot consume transactional capacity. Add multi-provider failover and monitor OTP latency as its own SLO.

**2. How do you avoid sending the same notification twice?**
An idempotency key from the producer, enforced with a unique constraint on `(notification_id, channel)`, plus a provider idempotency key where available. Residual duplicates are possible after a crash between provider call and log write; accept and minimise them.

**3. What happens when the SMS provider is down?**
Circuit breaker opens, traffic routes to the secondary provider, messages that failed retry with backoff, and exhausted ones go to a DLQ. For OTP, fall back to another channel.

**4. How would you send a message to 50 million users?**
Chunk the audience, enqueue chunk jobs on the bulk queue, expand per chunk in workers, throttle to provider limits, and make progress checkpointed so a crash resumes instead of restarting.

**5. Where do user preferences live and how do you keep checks fast?**
A relational table as the source of truth, cached in Redis with short TTL and write-through invalidation. Checked at enqueue and optionally re-checked at send.

**6. How do you know a message was delivered?**
Providers send asynchronous receipts via webhooks or polling; map `provider_msg_id` back to the notification. Push delivery is best-effort and often unobservable; email gives bounces and opens; SMS gives carrier receipts of variable quality.

## Further reading

- [Design Chat System](/chapters/design-chat-system) for real-time in-app delivery, and [Design News Feed](/chapters/design-news-feed) for fan-out.
- [Dead Letter Queue](/chapters/dead-letter-queue), [Async Processing & Background Jobs](/chapters/async-processing-background-jobs), [Rate Limiting](/chapters/rate-limiting).
- FCM and APNs documentation; Amazon SNS and SQS developer guides; Alex Xu, *System Design Interview*, the notification system chapter.

## Hands-on practice

Build a notification pipeline with a queue, workers, retries with exponential backoff, per-user dedup and a dead-letter list. It exercises at-least-once delivery, idempotent senders, and failure isolation between channels.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `notify.mjs` with an in-memory queue (array) of `{id, userId, channel, body, attempts}` and a `send(channel, msg)` function that fails randomly 40 percent of the time.
2. Write a worker loop that takes jobs, calls `send`, and on failure re-queues with delay `min(2**attempts * 100, 5000)` ms plus jitter.
3. After 5 attempts, move the job to `deadLetter` and log it.
4. Add dedup: keep a `Set` of `userId:dedupKey` and skip duplicates so a producer retry does not send twice. Note why a real system needs a TTL store.
5. Add a per-user rate cap (for example 3 per minute) that defers extra notifications instead of dropping them.
6. Enqueue 1000 jobs and print delivered, retried, dead-lettered and deduped counts.
7. Draw the flow in Mermaid in `design.md` and mark where a real broker would replace the array.

### Done when

- [ ] Delivered + dead-lettered equals enqueued unique jobs (nothing lost).
- [ ] Duplicate enqueue of the same dedup key results in one send.
- [ ] Retry delays visibly grow and include jitter (print them).
- [ ] You can explain what happens if the worker crashes after `send` but before acknowledging.

### Stretch

- Add separate queues per channel (push, email, SMS) so one slow channel does not block the rest.
- Add user preferences that suppress a channel.
