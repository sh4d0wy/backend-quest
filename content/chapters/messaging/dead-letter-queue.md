---
title: Dead Letter Queue (DLQ)
slug: dead-letter-queue
category: messaging
order: 7
must: true
xp: 20
summary: A side queue that quarantines messages that repeatedly fail, so poison messages stop blocking healthy traffic and can be inspected and replayed.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **dead letter queue (DLQ)** is a separate queue/topic where a broker or consumer sends messages that **cannot be processed successfully** after a limited number of attempts, or that expired or were rejected.
- It exists to stop a **poison message** (one that always fails) from being retried forever, blocking its partition or queue, or wasting capacity, while **preserving** the message for diagnosis and **replay**.
- Typical flow: consume, fail, **retry with backoff** (transient errors), after N attempts or on a **permanent error** move to the DLQ with metadata (error, attempts, source, timestamps), **alert**, fix the bug or data, then **redrive** the messages.
- Native support: **SQS** (redrive policy with `maxReceiveCount`, plus DLQ redrive to source), **RabbitMQ** (dead-letter exchange on reject/expiry/overflow), **Google Pub/Sub** (dead-letter topic with max delivery attempts). **Kafka has none built in**: you implement DLQ topics (and retry topics) yourself.
- A DLQ is not a trash can. An unmonitored DLQ is silent data loss. Always **alert on depth and age**, assign an owner and a runbook.

## The problem: poison messages

A consumer receives a message it cannot handle: malformed JSON, a reference to a deleted customer, a bug on a particular input, a dependency that rejects the data. If the consumer simply fails and the broker redelivers:

- In a **queue**, the message goes back to the front or reappears after the visibility timeout, and the cycle repeats, burning CPU and potentially starving other messages.
- In a **partitioned log (Kafka)**, a consumer that cannot advance past offset 1234 **blocks the whole partition** (head-of-line blocking); lag grows for every message behind it, including perfectly healthy ones.

Two bad responses: retry forever (blocking) or drop silently (data loss). The DLQ is the third option: **set it aside, keep it, move on.**

```mermaid
flowchart LR
    P["Producer"] --> Q[("Main queue")]
    Q --> C["Consumer"]
    C -- "success: ack" --> OK["Done"]
    C -- "failure" --> R{"Attempts < max<br/>and error transient?"}
    R -- "yes" --> Q
    R -- "no" --> D[("Dead letter queue")]
    D --> A["Alert + inspect"]
    A --> F["Fix bug or data"]
    F -- "redrive" --> Q
```
*Figure 1: Failed messages loop a bounded number of times, then are quarantined and later replayed after the cause is fixed.*

## Classify failures first

| Kind | Examples | Right response |
|---|---|---|
| **Transient** | Timeout, 503, deadlock, rate limit, DB failover | Retry with exponential backoff and jitter, in the main flow |
| **Permanent (poison)** | Invalid schema, unknown enum value, business-rule violation, null where required | **Do not retry**: DLQ immediately |
| **Dependency outage** | Downstream down for 20 minutes | Do not DLQ everything: trip a [circuit breaker](/chapters/timeouts-retries-circuit-breakers), pause consumption, resume later |
| **Our bug** | Code throws on a valid input | Retries will not help; DLQ after N attempts, fix, redrive |

The dangerous mistake is sending *transient* failures to the DLQ during an outage: 100k healthy messages land there at once. Prefer pausing or slowing consumption when the failure rate is high ([Backpressure](/chapters/backpressure), [Graceful Degradation](/chapters/graceful-degradation)).

## DLQ by system

### SQS

Configure a **redrive policy** on the source queue: `deadLetterTargetArn` and `maxReceiveCount`. A message is moved to the DLQ when it has been received `maxReceiveCount` times without being deleted. Notes:

- A DLQ for a FIFO queue must be FIFO; a Standard queue needs a Standard DLQ.
- Message retention in the DLQ counts from the **original enqueue time**, so set the DLQ retention **longer** than the source queue (e.g. 14 days vs 4) or messages vanish before anyone looks.
- **DLQ redrive** (console/API) moves messages back to the source (or another queue) after the fix.
- Alarm on `ApproximateNumberOfMessagesVisible > 0` for the DLQ.

### RabbitMQ

Set `x-dead-letter-exchange` (and optionally routing key) on a queue or via policy. A message is dead-lettered when it is **rejected/nacked with requeue=false**, **expires** (TTL), or the queue **exceeds its length limit**. Dead-lettered messages get `x-death` headers (reason, count, original queue). A common trick: a dead-letter exchange routing to a *wait queue* with a TTL that dead-letters back to the main queue gives **delayed retry**.

### Google Pub/Sub

Subscription option `deadLetterPolicy` with a topic and `maxDeliveryAttempts` (5 to 100).

### Kafka: build it yourself

No broker feature, so the consumer (or a framework like Spring Kafka's `DeadLetterPublishingRecoverer`, Kafka Connect's `errors.deadletterqueue.topic.name`) publishes failures to a topic such as `orders.DLQ`. Include headers: original topic, partition, offset, exception class and message, stack trace summary, attempt count, timestamp.

For retries with delay, common designs:

```mermaid
flowchart LR
    M[("orders")] --> C1["Consumer"]
    C1 -- "fail" --> R1[("orders.retry.1m")]
    R1 --> C2["Retry consumer waits until due"]
    C2 -- "fail" --> R2[("orders.retry.10m")]
    R2 --> C3["Retry consumer"]
    C3 -- "fail" --> D[("orders.DLQ")]
    C1 -- "permanent error" --> D
```
*Figure 2: Tiered retry topics give delayed retries without blocking the main topic; the cost is that ordering for failed keys is lost.*

Alternatives: **blocking in-place retry** (pause the partition, retry with backoff; preserves order, risks head-of-line blocking) versus **non-blocking retry topics** (keeps lag low, loses [ordering](/chapters/message-ordering) for that key). Choose per use case.

## A consumer-side DLQ in Node.js (kafkajs)

```js
async function handleWithDlq({ topic, partition, message }) {
  const maxAttempts = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      await process(JSON.parse(message.value.toString()));
      return; // success
    } catch (err) {
      const permanent = err instanceof SyntaxError || err.code === 'VALIDATION';
      if (!permanent && attempt < maxAttempts) {
        await sleep(2 ** attempt * 200 * (0.5 + Math.random() / 2)); // backoff + jitter
        continue;
      }
      await producer.send({
        topic: `${topic}.DLQ`,
        messages: [{
          key: message.key,
          value: message.value, // keep the ORIGINAL bytes untouched for replay
          headers: {
            'x-original-topic': topic,
            'x-original-partition': String(partition),
            'x-original-offset': message.offset,
            'x-error': String(err.message).slice(0, 500),
            'x-attempts': String(attempt),
            'x-failed-at': new Date().toISOString(),
          },
        }],
      });
      return; // after the DLQ publish succeeds, the caller commits the offset
    }
  }
}
```

Important: publish to the DLQ **before** committing the offset of the failed message. If the DLQ publish itself fails, throw and retry; do not skip the message.

## Operating a DLQ

1. **Alert on depth > 0 and on age of the oldest message.** Page for critical flows, ticket for the rest.
2. **Capture context**: original payload unchanged, error, stack, attempts, source topic/offset, trace/correlation ID, consumer version.
3. **Triage**: cluster by error. One bug may account for 99% of entries.
4. **Fix**: code bug, data fix, or schema mismatch. Some messages are genuinely garbage: discard them deliberately, with an audit note.
5. **Redrive**: replay to the main queue (or a dedicated reprocessing queue) at a controlled rate. This *requires idempotent consumers* ([Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers)) because partially processed messages may have had effects, and ordering relative to newer events may have changed.
6. **Retention**: keep long enough to fix and replay (days to weeks), but note that DLQs may hold personal data, so secure access and apply retention rules.
7. **Metrics**: DLQ inflow rate, redrive success rate, age, and the ratio of DLQ'd to processed messages.
8. **Tooling**: a small admin UI/CLI to peek, search, redrive one or all, and delete.

```mermaid
stateDiagram-v2
    [*] --> Received
    Received --> Processing
    Processing --> Acked: success
    Processing --> Retrying: transient error
    Retrying --> Processing: backoff elapsed
    Retrying --> DeadLettered: attempts exhausted
    Processing --> DeadLettered: permanent error
    DeadLettered --> Triaged: alert fires, human inspects
    Triaged --> Redriven: fixed
    Triaged --> Discarded: unrecoverable, documented
    Redriven --> Received
    Acked --> [*]
    Discarded --> [*]
```
*Figure 3: The full lifecycle. A DLQ without the right-hand half (triage, redrive, discard) is just a graveyard.*

## Real-world examples

- **Order pipeline:** an `OrderPlaced` event references a product that was hard-deleted. Consumer fails validation, goes to `orders.DLQ` after 3 tries, the team restores the product row and redrives; the order completes.
- **Webhook delivery:** a customer's endpoint returns 500 for days. After exhausting a retry schedule, deliveries go to a dead-letter store the customer can inspect and replay from the dashboard (see [Webhooks](/chapters/webhooks)).
- **SQS + Lambda:** the event-source mapping retries a failed batch; after `maxReceiveCount` the message lands in the DLQ with a CloudWatch alarm.
- **Kafka Connect:** sink connectors send records that fail conversion to a DLQ topic (`errors.tolerance=all` plus `errors.deadletterqueue.topic.name`), so a single bad record does not stop an entire pipeline.
- **Payments:** failed settlement messages go to a DLQ monitored by finance ops, never auto-discarded.

## Trade-offs

| Decision | Pro | Con |
|---|---|---|
| Few attempts before DLQ | Fast isolation, low waste | Transient blips fill the DLQ |
| Many attempts | Survives long blips | Slow isolation, delays healthy messages (in blocking designs) |
| Blocking retry | Preserves order | Head-of-line blocking |
| Retry topics | Throughput stays up | Loses order, more topics to operate |
| One DLQ per queue | Clear ownership, easy redrive | More resources |
| Shared DLQ | Simpler | Mixed owners and formats; hard to redrive safely |
| Auto-redrive | Self-healing | Poison loops and thundering herd on resumed dependency |

## Common pitfalls

- **Nobody watches the DLQ**, and messages expire at retention.
- **DLQ retention shorter than the source** (SQS counts from original enqueue time).
- **Retrying permanent errors** and only DLQing after dozens of pointless attempts.
- **DLQing during an outage**, flooding it with healthy messages.
- **Losing the original payload** or context (wrapping/transforming it so it cannot be replayed faithfully).
- **Swallowing exceptions and acking**, which is a silent DLQ to nowhere.
- **Redriving non-idempotent handlers** and duplicating effects, or redriving at full speed into a fragile dependency.
- **Infinite loop:** redrive to the main queue, fails again, DLQ again. Track attempt counts across cycles and cap them.
- **DLQ publish failure** ignored, and the offset committed anyway, losing the message.
- **Sensitive data** (PII, tokens) in a broadly accessible DLQ.

## Interview questions

### Q: What is a dead letter queue and why do you need one?

It is a queue where messages are parked after repeated processing failures. Without it a poison message is either retried forever, blocking or wasting capacity, or dropped, losing data. The DLQ isolates the failure, keeps the message for diagnosis, and enables replay after a fix.

### Q: How do you decide between retrying and dead-lettering?

Classify the error. Transient (timeouts, 503, throttling) gets bounded retries with exponential backoff and jitter. Permanent (validation, malformed data) goes straight to the DLQ. If failures are widespread (a dependency is down), stop consuming or open a circuit breaker instead of dead-lettering everything.

### Q: How would you implement a DLQ in Kafka?

Kafka has no native DLQ. On failure the consumer publishes the original record plus error metadata headers to a `<topic>.DLQ` topic, then commits the offset. For delayed retries, add retry topics with increasing delay. Alert on the DLQ topic's lag or size and provide a redrive tool that republishes to the source topic.

### Q: A poison message blocks a Kafka partition. What do you do?

In the short term, skip it by publishing to the DLQ and committing past its offset (or, in an emergency, advance the group's offset manually). Longer term, add error classification, bounded retries and automated DLQ routing, and validate messages at the boundary (schema registry). Remember the consequence for [ordering](/chapters/message-ordering) of that key.

### Q: What should you do before redriving a DLQ?

Fix the root cause, confirm handlers are idempotent, check whether newer events for the same entities have superseded the old ones (version checks), and redrive in controlled batches while monitoring errors. Keep a record of what was redriven or discarded.

### Q: How does SQS decide to move a message to the DLQ?

Each time a message is received without being deleted its receive count increments. When it exceeds `maxReceiveCount` in the redrive policy, SQS moves it to the configured DLQ. Because the receive count increments on every receive, a visibility timeout that is too short can push healthy but slow messages into the DLQ.

### Q: What metrics and alerts do you put around a DLQ?

Message count greater than zero, age of the oldest message, inflow rate, and the DLQ to success ratio. Page when a critical flow's DLQ grows; review all DLQs on a schedule. Pair with logs/traces by correlation ID ([Logging, Metrics & Tracing](/chapters/logging-metrics-tracing)).

## Further reading

- AWS docs: "Amazon SQS dead-letter queues" and "Configure queue to redrive".
- RabbitMQ docs: "Dead Letter Exchanges".
- Google Cloud Pub/Sub: "Dead-letter topics".
- Confluent blog, "Error Handling Patterns for Kafka Consumers" and Uber Engineering, "Building Reliable Reprocessing and Dead Letter Queues with Apache Kafka".
- Gregor Hohpe and Bobby Woolf, *Enterprise Integration Patterns* ("Dead Letter Channel", "Invalid Message Channel").

## Hands-on practice

Add a dead letter queue to a RabbitMQ consumer, send it a mix of good, transient-failure and poison messages, and build a small tool to inspect and replay dead letters. It exercises failure classification, bounded retries, and quarantining instead of blocking.

### Setup

Node.js 24, Docker, and `npm i amqplib`.

```bash
docker run -d --name rabbit -p 5672:5672 -p 15672:15672 rabbitmq:4-management
```

The management UI is at http://localhost:15672 (guest/guest).

### Steps

1. Declare a dead-letter exchange `dlx` and queue `jobs.dlq` bound to it, then a main queue `jobs` with arguments `{ 'x-dead-letter-exchange': 'dlx' }`.
2. Write `publish.js` that sends 20 messages: most valid JSON, two with invalid JSON, and two with `{"fail":"always"}`.
3. Write `worker.js` that consumes `jobs` with manual acks. On invalid JSON, `nack(msg, false, false)` immediately (permanent failure). On `fail: always`, throw.
4. Add retry for thrown errors: track attempts in a message header, republish with the incremented count up to 3 times, then `nack` without requeue so the broker dead-letters it.
5. Open the management UI and confirm `jobs.dlq` holds exactly the 4 bad messages, with `x-death` headers showing the reason.
6. Write `replay.js` that reads `jobs.dlq` with `channel.get`, republishes each message to `jobs`, and acks it only after the publish succeeds.

### Done when

- [ ] The 16 good messages are processed and the queue is not blocked by the bad ones.
- [ ] Invalid JSON goes to the DLQ without any retries, thrown errors only after 3 attempts.
- [ ] The DLQ messages carry a readable death reason and the original body.
- [ ] After fixing the cause, `replay.js` drains the DLQ and the messages are processed.

### Stretch

- Add a delayed retry queue using `x-message-ttl` plus dead-lettering back to `jobs`.
- Alert (print a warning) when DLQ depth exceeds a threshold.
