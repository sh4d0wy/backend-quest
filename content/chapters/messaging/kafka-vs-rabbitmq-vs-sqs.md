---
title: Kafka vs RabbitMQ vs SQS
slug: kafka-vs-rabbitmq-vs-sqs
category: messaging
order: 2
must: true
xp: 20
summary: Choose between a distributed log (Kafka), a smart routing broker (RabbitMQ) and a managed queue (SQS) by the shape of the problem.
readingMinutes: 16
exercises: []
---

## TL;DR

- **Kafka** is a distributed, partitioned, replicated **log**. Messages are retained and replayable; consumers pull and track offsets. Best for **high-throughput event streams, multiple independent consumers, replay, and stream processing**.
- **RabbitMQ** is a **smart broker** (AMQP). Producers publish to **exchanges**, which route to **queues** by rules; the broker pushes messages to consumers and deletes them on ack. Best for **task queues and complex routing**, priorities, per-message TTL, request/reply, at moderate throughput.
- **SQS** is a **fully managed queue** on AWS. No servers, near-infinite scale, pay per request. **Standard** queues: at-least-once, best-effort ordering. **FIFO** queues: ordering per message group and deduplication, lower throughput. Best for **simple decoupling and background jobs on AWS** with minimal ops.
- The decision is rarely about raw speed. Ask: do I need **replay**? **Multiple independent readers**? **Ordering**? **Routing flexibility**? **Who operates it**?
- Fan-out on AWS usually means **SNS + SQS** (topic to queues), or Kinesis/MSK when you need a log.

## The three mental models

```mermaid
flowchart LR
    subgraph K["Kafka: log, consumers pull"]
        KP["Producer"] --> KT[("Topic partitions: retained log")]
        KT --> KG1["Group A at offset 90"]
        KT --> KG2["Group B at offset 40"]
    end
    subgraph R["RabbitMQ: exchange routes to queues, broker pushes"]
        RP["Producer"] --> RX{"Exchange"}
        RX -- "key = invoice.*" --> RQ1[("Queue: billing")]
        RX -- "key = invoice.eu.*" --> RQ2[("Queue: eu-tax")]
        RQ1 --> RC1["Consumer"]
        RQ2 --> RC2["Consumer"]
    end
    subgraph S["SQS: managed queue, consumers poll"]
        SP["Producer"] --> SQ[("Queue")]
        SQ --> SC["Worker (receive, process, delete)"]
    end
```
*Figure 1: Kafka keeps the data and lets readers move a pointer; RabbitMQ routes then delivers and forgets; SQS is a durable buffer you poll.*

### Kafka in one paragraph

Topic, partitions, offsets, consumer groups (see [Message Queues & Kafka Basics](/chapters/message-queues-kafka-basics) and [Consumer Groups & Partitions](/chapters/consumer-groups-partitions)). The broker does very little per message: it appends and serves byte ranges. Consumer state is one number per partition per group. That minimalism is where the throughput (hundreds of thousands to millions of records/s on a cluster) and replay come from, and also why there is no built-in per-message retry, delay, or priority.

### RabbitMQ in one paragraph

RabbitMQ implements AMQP 0-9-1. A producer publishes to an **exchange** with a **routing key**. The exchange type decides routing:

- **direct:** exact routing-key match.
- **topic:** wildcard patterns (`orders.*.created`, `#`).
- **fanout:** copy to every bound queue.
- **headers:** match on message headers.

Each **queue** holds messages until a consumer **acks**; unacked messages are redelivered if the consumer's channel closes. The broker **pushes** messages to consumers, limited by **prefetch** (how many unacked messages a consumer may hold), which is the broker-side backpressure knob. Features include per-queue and per-message TTL, dead-letter exchanges (see [Dead Letter Queue](/chapters/dead-letter-queue)), priority queues, publisher confirms, and quorum queues (Raft-replicated) for durability. RabbitMQ 3.9+ also offers **Streams**, an append-only log type with replay, which blurs the line with Kafka, though the ecosystem is much smaller.

### SQS in one paragraph

You create a queue; producers `SendMessage`; consumers `ReceiveMessage`, process, then `DeleteMessage`. When a message is received it becomes invisible for the **visibility timeout** (default 30 s). If the worker does not delete it in time, it reappears: that is the redelivery mechanism, and why SQS is **at-least-once**. Settings include long polling (`WaitTimeSeconds` up to 20 s), per-queue delay, retention up to 14 days, a redrive policy sending a message to a **dead-letter queue** after `maxReceiveCount` receives, and a 256 KB message size limit (larger payloads go to S3 with a pointer).

- **Standard queue:** nearly unlimited throughput, at-least-once, ordering is best-effort only.
- **FIFO queue:** strict order **within a message group ID**, exactly-once *processing* inside a 5-minute deduplication window (by dedup ID or content hash), with throughput limits (default 300 msg/s per API action, 3,000 with batching; high-throughput mode raises this substantially). Different group IDs can be processed in parallel, which is the same trick as Kafka keys: see [Message Ordering](/chapters/message-ordering).

## Side-by-side comparison

| Dimension | Kafka | RabbitMQ | SQS |
|---|---|---|---|
| Model | Partitioned replicated log | Exchanges, queues, bindings | Managed queue |
| Delivery to consumer | Consumer **pulls** | Broker **pushes** (prefetch-limited) | Consumer **polls** |
| After consumption | Retained until retention expires | Deleted on ack | Deleted on explicit delete |
| Replay | Yes (reset offset) | Not for classic/quorum queues (Streams yes) | No |
| Ordering | Per partition | Per queue (with one consumer; competing consumers and requeues break it) | FIFO queues per group; Standard none |
| Multiple independent consumers | Native (consumer groups) | One queue per subscriber (fan-out via exchange) | One queue per subscriber (SNS to SQS fan-out) |
| Routing | By key to partition; topics are coarse | Rich (direct, topic, headers, fanout) | None (SNS filter policies help) |
| Per-message priority, TTL, delay | Not built in | Yes | Delay and retention yes; no priority |
| Retries / DLQ | Build it yourself (retry topics, DLQ topic) | Dead-letter exchanges, TTL tricks | Redrive policy + DLQ built in |
| Throughput | Highest | Good (tens of thousands/s per node) | Very high (Standard), limited (FIFO) |
| Latency | Low ms, batch-oriented | Lowest per message at moderate load | Tens of ms (polling) |
| Delivery semantics | At-least-once; exactly-once within Kafka via transactions | At-least-once (at-most-once with auto-ack) | At-least-once (Standard); dedup window (FIFO) |
| Ops burden | High (self-managed) or pay for managed (MSK, Confluent) | Medium | Near zero |
| Scaling unit | Partitions | Queues, mirrored/quorum nodes | Automatic |
| Typical cost shape | Infrastructure | Infrastructure | Per request + data |

## Choosing: a decision flow

```mermaid
flowchart TD
    A["New async workload"] --> B{"Need replay, many independent consumers,<br/>or stream processing over history?"}
    B -- "yes" --> K["Kafka (or MSK / Kinesis / Redpanda)"]
    B -- "no" --> C{"On AWS and want zero ops,<br/>simple job queue?"}
    C -- "yes" --> S["SQS (+ SNS for fan-out)"]
    C -- "no" --> D{"Need complex routing, priorities,<br/>per-message TTL, RPC-style replies?"}
    D -- "yes" --> R["RabbitMQ"]
    D -- "no" --> E{"Throughput above ~50k msg/s sustained?"}
    E -- "yes" --> K
    E -- "no" --> S2["Whichever your team already runs well"]
```
*Figure 2: A pragmatic decision flow. The last box is honest: operational familiarity beats marginal technical fit.*

## Scenarios and the likely pick

1. **Click-stream and event ingestion, 200k events/s, several teams consume the same events, analytics replays last week after a bug fix.** Kafka. Replay and multiple groups are exactly its design.
2. **Send welcome emails and resize uploaded images (background jobs).** SQS (on AWS) or RabbitMQ. Each message is a unit of work for one worker; no replay needed. SQS wins on ops. See [Async Processing & Background Jobs](/chapters/async-processing-background-jobs).
3. **Route support tickets by region, product and priority, with some urgent ones jumping the queue, and TTL on stale ones.** RabbitMQ: topic exchange, priority queues, per-message TTL.
4. **Order events must be processed in order per customer, moderate volume, minimal ops, AWS.** SQS FIFO with `MessageGroupId = customerId`.
5. **Event sourcing / CDC pipeline where the log *is* the source of truth.** Kafka with compaction or long retention. See [Event Sourcing](/chapters/event-sourcing) and [Change Data Capture](/chapters/change-data-capture).
6. **Request/reply between services with correlation IDs.** RabbitMQ supports reply-to queues natively; for most cases prefer plain [gRPC or REST](/chapters/grpc) instead.
7. **Fan-out one event to 5 different services on AWS.** SNS topic subscribed by 5 SQS queues (each service gets its own durable queue with its own DLQ). See [Pub/Sub](/chapters/pub-sub-pattern).

## Operational considerations that decide real projects

- **Who gets paged?** Self-managed Kafka means managing brokers, disk, rebalances, upgrades, partition reassignments. Managed offerings (Amazon MSK, Confluent Cloud) reduce but do not remove it; you still own topic design, consumer lag, and capacity.
- **Failure behaviour.** RabbitMQ under memory/disk alarms blocks publishers (flow control); a queue that grows into millions of messages degrades the broker. Kafka just keeps appending (until disk is full). SQS keeps accepting.
- **Poison messages.** SQS and RabbitMQ have DLQ mechanisms; Kafka needs you to design retry and DLQ topics.
- **Backpressure.** RabbitMQ: prefetch. SQS: consumers just poll slower; queue depth grows. Kafka: consumers pull at their own speed; lag grows. See [Backpressure](/chapters/backpressure).
- **Observability.** Kafka: consumer lag. RabbitMQ: queue depth, unacked count, publish vs ack rates. SQS: `ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage`. Autoscale workers on those ([Autoscaling](/chapters/autoscaling)).
- **Cost.** SQS charges per request, so very high-volume tiny messages can cost more than a Kafka cluster; batching (10 messages per request) helps.

## Code: the same task, three clients

```js
// Kafka (kafkajs): partition by key, consumer commits offset after work
await producer.send({ topic: 'orders', messages: [{ key: orderId, value: payload }] });

// RabbitMQ (amqplib): publish to a topic exchange; consumer acks after work
ch.publish('orders', 'order.created.eu', Buffer.from(payload), { persistent: true });
ch.prefetch(10);
ch.consume('billing', async (msg) => {
  await handle(msg.content);
  ch.ack(msg); // unacked messages are redelivered if we crash
});

// SQS (AWS SDK v3): receive, process, delete before the visibility timeout expires
const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({
  QueueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20,
}));
for (const m of Messages) {
  await handle(m.Body);
  await sqs.send(new DeleteMessageCommand({ QueueUrl, ReceiptHandle: m.ReceiptHandle }));
}
```

All three give **at-least-once** if you ack/commit/delete *after* the work, so all three need [idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers).

## Real-world examples

- **LinkedIn, Uber, Netflix, Shopify** run Kafka at the core of event pipelines.
- **Many Rails/Django/Node shops** use RabbitMQ (directly or via Celery/Bull-style job systems) for background jobs; Instagram famously used RabbitMQ with Celery early on.
- **AWS-native startups** use SQS + Lambda as the default job queue; SNS + SQS for fan-out; Kinesis or MSK when they need a stream.
- **Hybrid**: Kafka for the event backbone, with RabbitMQ or SQS at the edges for task-style work that needs per-message retry and delay.

## Trade-offs

| Pick | You gain | You give up |
|---|---|---|
| Kafka | Throughput, replay, multi-consumer, stream ecosystem | Ops complexity, per-message features, partition-bound parallelism |
| RabbitMQ | Flexible routing, priorities, TTL, low latency | Lower ceiling throughput, no replay (classic), scaling is trickier (queues are the unit) |
| SQS | Zero ops, elastic, built-in DLQ | AWS lock-in, no replay, 256 KB limit, FIFO throughput caps, polling latency |

## Common pitfalls

- **Choosing Kafka for a simple job queue** and then rebuilding retries, delays and DLQs by hand.
- **Choosing a queue for event sourcing** and discovering you cannot replay.
- **Assuming RabbitMQ ordering holds** with multiple competing consumers or after requeue/redelivery.
- **SQS visibility timeout shorter than processing time**: the message reappears while still being processed, causing duplicate concurrent work. Set it above worst-case processing time (or extend it with `ChangeMessageVisibility`).
- **Assuming SQS FIFO is exactly-once end to end.** The dedup window is 5 minutes; your handler still needs idempotence.
- **Unbounded RabbitMQ queues** and no prefetch: one consumer grabs thousands of messages, and a slow consumer starves others.
- **Over-partitioning Kafka** or choosing a poor key (hot partitions).
- **Treating pub/sub as a request/response** channel and waiting for an answer that has no SLA.

## Interview questions

### Q: When would you choose Kafka over RabbitMQ?

When I need high throughput, replay, several independent consumer groups reading the same stream, long retention, or stream processing. Kafka's log model makes those natural. I would choose RabbitMQ for task queues with rich routing, priorities, per-message TTL and when throughput is moderate.

### Q: Push vs pull: what is the practical difference?

RabbitMQ pushes, so latency is low but the broker must protect slow consumers with prefetch limits. Kafka and SQS consumers pull, so they control their own pace and batch size; slow consumers simply lag, and the broker needs no per-consumer flow-control state. Pull makes batching and replay simple at the cost of polling overhead.

### Q: How does SQS handle a consumer crashing mid-processing?

The message was never deleted, so after the visibility timeout expires it becomes visible again and another worker receives it. After `maxReceiveCount` failed receives, the redrive policy moves it to the DLQ. This is why SQS is at-least-once and handlers must be idempotent.

### Q: How do you get fan-out with SQS?

Publish to an SNS topic and subscribe one SQS queue per consuming service (optionally with filter policies). Each service gets its own durable queue, retry behaviour and DLQ, so one slow consumer does not affect the others.

### Q: Does Kafka guarantee exactly-once?

Kafka offers idempotent producers and transactions, which provide exactly-once within a Kafka read-process-write pipeline (consume from topic A, write to topic B, commit offsets atomically). Once a side effect leaves Kafka (a DB write, an email), you are back to at-least-once plus idempotence. See [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

### Q: Why can't you just use a database table as a queue?

You can, for small scale (`SELECT ... FOR UPDATE SKIP LOCKED`), and it is attractive because it shares a transaction with your data (see [Transactional Outbox](/chapters/transactional-outbox)). But polling and locking scale poorly, you reimplement visibility timeouts, retries and DLQs, and heavy queue churn bloats tables and competes with OLTP traffic.

### Q: SQS Standard vs FIFO?

Standard: practically unlimited throughput, at-least-once, ordering not guaranteed. FIFO: ordering per message group, deduplication within 5 minutes, but capped throughput. Use FIFO only where order or dedup truly matter, and spread group IDs to keep parallelism.

## Further reading

- Apache Kafka, RabbitMQ and Amazon SQS official documentation (concepts sections).
- RabbitMQ tutorials, "AMQP 0-9-1 Model Explained".
- AWS docs: "Amazon SQS visibility timeout" and "FIFO queue delivery logic".
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11, "Message brokers compared with databases/logs".
- Gwen Shapira et al., *Kafka: The Definitive Guide*.

## Hands-on practice

Run the same small task against Kafka and RabbitMQ locally, observe how each behaves after consumption, and write a one-page decision memo for three scenarios. It exercises the chapter's central contrast: a replayable log vs a queue that removes acknowledged messages.

### Setup

Node.js 24, Docker, and `npm i kafkajs amqplib`.

```bash
docker run -d --name kafka -p 9092:9092 apache/kafka:latest
docker run -d --name rabbit -p 5672:5672 -p 15672:15672 rabbitmq:4-management
```

### Steps

1. Publish 10 numbered messages to a Kafka topic `demo` and to a RabbitMQ queue `demo`.
2. Consume and ack all 10 from both with a simple consumer.
3. Start a brand-new consumer on each. On Kafka (new group id, `fromBeginning: true`) it sees all 10 again. On RabbitMQ the queue is empty. Write down what that means.
4. Start two consumers sharing one RabbitMQ queue and two Kafka consumers in one group on a 1-partition topic. Compare how work is spread and explain why Kafka needs more partitions.
5. Publish a message in RabbitMQ with a topic exchange routing key `order.eu.paid` and bind two queues with patterns `order.*.paid` and `order.us.*`. Observe routing, then note that Kafka has no equivalent.
6. Write `DECISION.md` choosing a broker (including SQS as an option) for: (a) 50k events/s clickstream needing replay, (b) background email jobs with retries and delays, (c) a small AWS-only team that wants zero ops. Give two sentences of reasoning each.

### Done when

- [ ] You observed replay working on Kafka and not on RabbitMQ with your own output.
- [ ] You can explain why one Kafka partition limits consumers in a group to one.
- [ ] Your memo names the specific trade-off driving each choice.
- [ ] The memo mentions at least one operational cost (ops burden, ordering, or cost) per choice.

### Stretch

- Run SQS locally with `docker run -d -p 4566:4566 localstack/localstack` and repeat step 2 using visibility timeout.
