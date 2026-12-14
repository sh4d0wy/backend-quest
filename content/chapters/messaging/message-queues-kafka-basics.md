---
title: Message Queues & Kafka Basics
slug: message-queues-kafka-basics
category: messaging
order: 1
must: true
xp: 20
summary: How message brokers decouple producers from consumers, and how Kafka's partitioned, replicated, append-only log works.
readingMinutes: 18
exercises: []
---

## TL;DR

- A **message queue / broker** sits between a **producer** (who has something to say) and a **consumer** (who will act on it). The producer hands off the message and moves on; the consumer processes it later, at its own pace. That gives you **decoupling in time** (consumer can be down), **load leveling** (spikes are absorbed by the queue), and **independent scaling**.
- Two families: **queues** that delete a message once it is acknowledged (RabbitMQ, SQS), and **logs** that keep messages for a retention period and let consumers re-read them (Kafka).
- **Kafka** stores messages in **topics**. Each topic is split into **partitions**; each partition is an append-only, ordered, immutable sequence of records, each identified by an **offset**. Partitions are **replicated** across brokers, with one **leader** per partition.
- Consumers **pull** and track their own position (the **committed offset**). Reading does not delete anything, so many independent consumers (and replays) are cheap.
- Ordering is guaranteed **only within a partition**. The **message key** decides the partition (`hash(key) % partitions`), so all events of one entity go to one partition and stay in order.
- Kafka is fast because it is mostly **sequential disk I/O + OS page cache + zero-copy sends + batching**, not because it is "in memory".

## Why a broker at all?

Without a broker, service A calls service B synchronously. A is now coupled to B's availability, latency and capacity.

```mermaid
flowchart LR
    subgraph Sync["Synchronous call"]
        A1["Order service"] -- "HTTP, waits" --> B1["Email service"]
    end
    subgraph Async["Through a broker"]
        A2["Order service"] -- "publish OrderPlaced" --> Q[("Broker")]
        Q -- "consume when ready" --> B2["Email service"]
        Q -- "consume independently" --> C2["Analytics service"]
    end
```
*Figure 1: Direct calls couple availability and speed. A broker lets the producer finish as soon as the message is durably stored.*

What you gain:

- **Temporal decoupling.** If the email service is down for an hour, orders still succeed; the backlog is processed when it returns.
- **Load leveling (buffering).** A flash sale produces 20k orders/s; the downstream fulfilment service handles 2k/s. The queue absorbs the burst and the consumer drains it at its own rate. This is the same idea as [backpressure](/chapters/backpressure), except the broker is the buffer.
- **Fan-out.** One event, many interested services, with the producer knowing none of them (see [Pub/Sub](/chapters/pub-sub-pattern)).
- **Retries and isolation.** A poison message or slow consumer does not block the request path (see [Dead Letter Queues](/chapters/dead-letter-queue)).
- **Independent scaling.** Add consumers without touching producers.

What you pay: another system to run, **eventual consistency** (the effect is not visible when the producer returns), harder debugging (no single stack trace), and the delivery-semantics problems covered in [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers). If the caller needs the answer *now* (login, price quote), use a synchronous call; brokers are for work that can happen "soon", and for [asynchronous processing](/chapters/async-processing-background-jobs) generally.

## Two models: queue vs log

| | Traditional queue (RabbitMQ, SQS) | Log (Kafka) |
|---|---|---|
| After consume + ack | Message **deleted** | Message **stays** until retention expires |
| Who tracks progress | Broker (per-message state) | Consumer (an offset per partition) |
| Replay old messages | No (unless you republish) | Yes: reset the offset |
| Multiple independent readers | Needs one queue per reader (fan-out via exchanges/topics) | Native: each consumer group has its own offsets |
| Per-message features | Priorities, per-message TTL, delayed delivery, routing | Few; the log is dumb and fast |
| Throughput | Tens of thousands msg/s per node typical | Hundreds of thousands to millions msg/s per cluster |

The comparison across products is in [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs). The rest of this chapter is Kafka, because its model (a distributed commit log) is the one interviewers probe hardest.

## Kafka core concepts

**Record (message).** A key (optional bytes), a value (bytes), a timestamp, and optional headers. Kafka does not interpret the bytes; you pick JSON, Avro, Protobuf, etc.

**Topic.** A named category of records, like `orders`. A topic is a *logical* stream.

**Partition.** A topic is split into N partitions. Each partition is one **append-only log** on disk. Records in a partition get consecutive **offsets** (0, 1, 2, ...). An offset is only meaningful *within* its partition; the pair `(topic, partition, offset)` identifies a record.

**Broker.** A Kafka server. A cluster has several. Each broker hosts some partitions.

**Replication.** Each partition has a **replication factor** (commonly 3). One replica is the **leader** (serves all reads and writes for that partition); the others are **followers** that copy from the leader. The set of replicas that are caught up is the **ISR** (in-sync replicas). If the leader dies, a new leader is elected from the ISR.

**Producer.** Appends records. Chooses the partition: by key hash if a key is given, otherwise spreading across partitions (sticky/round-robin batches).

**Consumer.** Reads records from partitions in offset order, **pulling** from the leader. It periodically **commits** its offset (stored in the internal topic `__consumer_offsets`) so that after a restart it resumes where it left off. Consumers cooperate in **consumer groups** (next chapter: [Consumer Groups & Partitions](/chapters/consumer-groups-partitions)).

**Retention.** Kafka deletes old data by time (`retention.ms`, default 7 days) or size (`retention.bytes`), not by consumption. With **log compaction** a topic can instead keep only the *latest record per key*, which turns a topic into a changelog/table (useful for [CDC](/chapters/change-data-capture) and state restoration).

**Cluster metadata.** Historically stored in ZooKeeper; modern Kafka uses **KRaft** (a built-in Raft quorum of controllers) and ZooKeeper has been removed from recent releases. See [Leader Election & Consensus](/chapters/leader-election-consensus) for the underlying idea.

```mermaid
flowchart TB
    P1["Producer A"] --> T
    P2["Producer B"] --> T
    subgraph T["Topic: orders (3 partitions, replication factor 3)"]
        direction LR
        subgraph B1["Broker 1"]
            L0["P0 leader: offsets 0..41"]
            F1a["P1 follower"]
            F2a["P2 follower"]
        end
        subgraph B2["Broker 2"]
            F0b["P0 follower"]
            L1["P1 leader: offsets 0..57"]
            F2b["P2 follower"]
        end
        subgraph B3["Broker 3"]
            F0c["P0 follower"]
            F1c["P1 follower"]
            L2["P2 leader: offsets 0..39"]
        end
    end
    T --> C1["Consumer group payments"]
    T --> C2["Consumer group analytics"]
```
*Figure 2: One topic, three partitions spread across three brokers. Leaders are spread so no broker handles all the traffic. Each consumer group reads the whole topic independently.*

### Anatomy of a partition

```mermaid
flowchart LR
    subgraph P0["Partition 0 (append-only log)"]
        direction LR
        R0["off 0"] --> R1["off 1"] --> R2["off 2"] --> R3["off 3"] --> R4["off 4"] --> R5["next write: off 5"]
    end
    G1["group payments: committed offset 4"] -.-> R4
    G2["group analytics: committed offset 1"] -.-> R1
```
*Figure 3: Two groups, two positions in the same log. The log is not modified by reading; lag is `log-end offset - committed offset`.*

On disk a partition is a directory of **segment files** (e.g. 1 GB each) plus sparse **index** files mapping offset to file position. Only the active segment is written; old segments are deleted or compacted whole. That is why retention is cheap (delete a file) and why lookups by offset are fast (binary search in the sparse index, then a short scan).

## Why Kafka is fast

1. **Sequential I/O.** Appending to the end of a file and reading forward is orders of magnitude faster than random I/O, even on spinning disks.
2. **OS page cache.** Kafka leans on the operating system cache instead of its own heap cache. Recently written data that consumers read immediately is served from memory, and a broker restart does not lose a warm cache.
3. **Zero-copy.** For plaintext consumers, the broker uses `sendfile` to move bytes from page cache straight to the network socket, avoiding copies into user space. (With TLS this optimization is lost, a real cost.)
4. **Batching and compression.** Producers batch records (`linger.ms`, `batch.size`) and compress whole batches (lz4, zstd, snappy, gzip). Brokers store and ship the batch as-is.
5. **Partitioning.** Work is spread over many partitions and brokers in parallel.

## Producing: what the knobs mean

Key producer settings and their trade-offs:

- `acks=0`: fire and forget. Fastest, can lose data silently.
- `acks=1`: leader wrote it. If the leader dies before followers copy it, the record is lost.
- `acks=all` (`-1`): the leader waits for **all in-sync replicas**. Combine with the topic setting `min.insync.replicas=2` (with replication factor 3): a write is only acknowledged if at least 2 replicas have it, so you survive one broker failure without data loss. If fewer than 2 are in sync, the producer gets an error rather than a silent weakening of durability. That is a deliberate **CP-leaning choice** (see [CAP theorem](/chapters/cap-theorem)): you trade availability for not losing data.
- `enable.idempotence=true` (the default in modern clients): the broker de-duplicates producer retries using a producer ID and per-partition sequence numbers, so a retry after a timeout does not create a duplicate *in that partition*. Details in [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).
- `linger.ms` / `batch.size`: wait a few ms to build bigger batches. Throughput up, latency slightly up.

### Choosing the partition

```js
// What the default partitioner does conceptually (murmur2 hash in the real client)
function partitionFor(key, numPartitions) {
  if (key == null) return stickyOrRoundRobin(); // no ordering promise
  return Math.abs(murmur2(key)) % numPartitions;
}
```

Same key, same partition, so events for `orderId=991` are totally ordered. **Changing the partition count changes the mapping** for new records: keys that used to land in partition 3 may now land in 7. Ordering for a key is then only guaranteed within each era, and consumers holding per-key state have a problem. Plan partition counts up front (see [Message Ordering](/chapters/message-ordering)). The same concern appears in [consistent hashing](/chapters/consistent-hashing) and [sharding](/chapters/sharding-partitioning).

## A minimal Node.js example (kafkajs)

```js
const { Kafka } = require('kafkajs');
const kafka = new Kafka({ clientId: 'orders-api', brokers: ['localhost:9092'] });

// --- producer ---
const producer = kafka.producer({ idempotent: true });
async function publishOrder(order) {
  await producer.send({
    topic: 'orders',
    acks: -1, // all in-sync replicas
    messages: [{ key: String(order.id), value: JSON.stringify(order) }],
  });
}

// --- consumer ---
const consumer = kafka.consumer({ groupId: 'fulfilment' });
async function run() {
  await consumer.connect();
  await consumer.subscribe({ topic: 'orders', fromBeginning: false });
  await consumer.run({
    autoCommit: false,
    eachMessage: async ({ topic, partition, message }) => {
      const order = JSON.parse(message.value.toString());
      await fulfil(order);              // do the work first...
      await consumer.commitOffsets([    // ...then commit offset+1 (the NEXT offset to read)
        { topic, partition, offset: String(Number(message.offset) + 1) },
      ]);
    },
  });
}
```

Note the commit is `offset + 1`: the committed offset means "the next record I want", a classic off-by-one. Committing *after* processing gives at-least-once; committing *before* gives at-most-once. That choice is the heart of [delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers).

## Capacity thinking

A rule of thumb for sizing partitions: take your target throughput `T` and measured per-partition throughput for the producer (`p`) and the consumer (`c`); you need at least `max(T/p, T/c)` partitions. Then add headroom, because partition count is hard to reduce and awkward to increase for keyed topics. Too many partitions has costs too: more open file handles, longer leader election after a broker failure, more end-to-end latency for replication, and more memory on clients. Tens of partitions per topic is normal; thousands per topic is a smell.

Consumer parallelism within one group is capped by the partition count: 12 partitions means at most 12 active consumers in a group (more sit idle).

## Real-world examples

- **LinkedIn** created Kafka to carry activity streams (page views, searches) and operational metrics between systems; it now moves trillions of messages per day.
- **Uber** uses Kafka as the backbone for trip events, driver locations and pricing signals feeding stream processors (see [Stream Processing](/chapters/stream-processing)).
- **Netflix** uses Kafka in its data pipeline (Keystone) for event ingestion into analytics and monitoring.
- **Banks and payment firms** use Kafka as an event log plus a [transactional outbox](/chapters/transactional-outbox) to publish "PaymentSettled" events reliably.
- **Order processing in e-commerce**: checkout writes the order and publishes `OrderPlaced`; email, inventory, fraud and analytics each consume it in their own group.
- **Log and metric shipping:** services write to Kafka; consumers load into Elasticsearch or a data warehouse, and Kafka absorbs ingestion spikes.

## Trade-offs

| Choice | Upside | Downside |
|---|---|---|
| Use a broker vs direct HTTP | Decoupling, buffering, fan-out | Eventual consistency, operational cost, harder debugging |
| Log (Kafka) vs queue | Replay, multi-consumer, very high throughput | No per-message ack/priority/delay, partition-bound parallelism, more to operate |
| More partitions | More parallelism and throughput | More overhead, slower failover, key remapping if changed |
| `acks=all` + `min.insync.replicas=2` | No acknowledged-data loss on one failure | Higher write latency, unavailable for writes if replicas drop below 2 |
| Longer retention | Replay window, safer for slow consumers | More disk cost |
| Compaction | Latest-state-per-key topics | Not a full history; tombstones and delay in cleanup |

## Common pitfalls

- **Assuming global ordering.** Kafka orders per partition only. A topic with 12 partitions has no total order.
- **Hot partitions.** A skewed key (one giant tenant, `null`-like default key) sends most traffic to one partition, which caps throughput at one consumer. See [hot keys](/chapters/hot-keys).
- **Committing offsets before processing** (message loss on crash) or never committing (reprocessing from the start after every restart).
- **Treating Kafka as a database for ad hoc queries.** It is a log; you cannot efficiently query by arbitrary field.
- **Big messages.** The default max is about 1 MB. Put large payloads in object storage and send a reference (see [CDN & object storage](/chapters/cdn-object-storage)).
- **Slow `eachMessage` handlers** exceeding `max.poll.interval.ms` (Java client) or the session timeout cause the consumer to be kicked from the group, triggering a rebalance loop.
- **Changing partition count** on a keyed topic without a migration plan.
- **No schema discipline.** Producers and consumers deploy separately; use a schema registry or at least versioned, backward-compatible events.
- **Running with replication factor 1** "just for now".

## Interview questions

### Q: Why use a message queue instead of calling the service directly?

To decouple producer and consumer in time, load and failure. The producer only needs the broker to be up; the consumer can be slow or down and catch up later; spikes are buffered; new consumers can be added without changing the producer. The cost is eventual consistency and operational complexity. Use it when the work need not complete before responding.

### Q: How does Kafka differ from a traditional queue like RabbitMQ?

Kafka is a **distributed, replicated, partitioned commit log**. Messages are retained for a time regardless of consumption; consumers pull and own their offsets, so you can replay and have many independent consumer groups. Traditional brokers push messages, track per-message state, and delete on ack, with richer routing, priorities and per-message TTL but lower throughput and no replay. See [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs).

### Q: What guarantees ordering in Kafka?

Only the order of records **within a single partition**. To keep events for one entity ordered, give them the same key so they hash to the same partition, and process each partition sequentially. Across partitions, there is no ordering guarantee.

### Q: What happens when a Kafka broker (partition leader) dies?

The controller elects a new leader from the ISR for each affected partition. Producers and consumers refresh metadata and continue with the new leader. With `acks=all` and `min.insync.replicas>=2`, no acknowledged record is lost. If no ISR member is available, the partition is unavailable unless you enable *unclean leader election*, which trades durability for availability.

### Q: How would you make sure no message is lost?

Producer: `acks=all`, idempotence on, retries enabled. Topic: replication factor 3, `min.insync.replicas=2`, unclean leader election off. Consumer: disable auto-commit and commit offsets only after the work is done. Then handle the resulting duplicates with idempotent processing.

### Q: Why is Kafka so fast if it writes to disk?

Sequential append-only writes, OS page cache for hot reads, zero-copy transfers, batching and compression, and parallelism across partitions. Disk is slow for random access, not for sequential access.

### Q: How do you scale consumers?

Add consumers to the same group; partitions are divided among them. The maximum useful parallelism is the number of partitions. To go further you must add partitions (with the key-remapping caveat) or fan work out inside the consumer to a worker pool, which weakens per-partition ordering.

### Q: What is consumer lag and why watch it?

Lag is the difference between the latest offset in a partition and the group's committed offset. Growing lag means consumers are slower than producers. It is the primary health metric for a Kafka pipeline and the standard autoscaling signal. See [autoscaling](/chapters/autoscaling).

## Further reading

- Apache Kafka documentation: "Design" and "Introduction" sections.
- Jay Kreps, "The Log: What every software engineer should know about real-time data's unifying abstraction" (LinkedIn Engineering).
- Neha Narkhede, Gwen Shapira, Todd Palino, *Kafka: The Definitive Guide* (O'Reilly).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (Stream Processing: message brokers vs logs).
- KIP-500 and KIP-833 (replacing ZooKeeper with KRaft).

## Hands-on practice

Run a single-node Kafka, produce and consume with kafkajs, and inspect the log directly to see that a topic is a partitioned, append-only log with offsets. It exercises the core model: producers append, consumers track their own position, and messages are retained after being read.

### Setup

Node.js 24, Docker, and `npm i kafkajs`.

```bash
docker run -d --name kafka -p 9092:9092 apache/kafka:latest
docker exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --topic events --partitions 2
```

### Steps

1. Write `producer.js` that sends 20 JSON messages to `events`, half with key `a` and half with key `b`, using `acks: -1`, and print partition and offset from each result.
2. Describe the topic with `kafka-topics.sh --describe --topic events` and note the leader and replicas per partition.
3. Write `consumer.js` with group `g1` and `fromBeginning: true` that prints partition, offset, and value. Stop it halfway with Ctrl+C and restart it, confirming it resumes from the committed offset and not from 0.
4. Start a consumer with a new group `g2`. Confirm it independently reads all 20 messages.
5. Look at the raw log with `docker exec kafka /opt/kafka/bin/kafka-run-class.sh kafka.tools.DumpLogSegments --files /tmp/kraft-combined-logs/events-0/00000000000000000000.log --print-data-log`. Adjust the path to the one that exists in your container.
6. Produce 5 more messages while `g1` is running and check that it receives only the new ones.

### Done when

- [ ] Messages with the same key always land in the same partition.
- [ ] Restarting `g1` resumes without reprocessing committed messages.
- [ ] `g2` reads the full history independently of `g1`.
- [ ] You can point to offsets in the dumped log segment that match what the consumer printed.

### Stretch

- Set `retention.ms` low on the topic and watch old messages disappear.
- Produce with `acks: 0` and discuss what you lose.
