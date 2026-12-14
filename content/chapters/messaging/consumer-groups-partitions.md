---
title: Consumer Groups & Partitions
slug: consumer-groups-partitions
category: messaging
order: 4
must: true
xp: 20
summary: How Kafka splits a topic across partitions, shares them among the consumers of a group, and what rebalancing, offsets and lag mean in practice.
readingMinutes: 17
exercises: []
---

## TL;DR

- A **partition** is the unit of **ordering** and the unit of **parallelism** in Kafka. A topic with N partitions can be read in parallel by at most N consumers *of the same group*.
- A **consumer group** (`group.id`) is a set of consumers that cooperate to read a topic. Kafka assigns each partition to **exactly one consumer in the group** at a time. Different groups are independent and each sees every record.
- So: **within a group = competing consumers (work sharing); across groups = pub/sub (broadcast)**. See [Pub/Sub Pattern](/chapters/pub-sub-pattern).
- Each group stores its progress as a **committed offset per partition** in `__consumer_offsets`. **Lag** = log end offset - committed offset.
- When consumers join, leave or crash, the group **rebalances** (partitions are reassigned). Rebalances pause consumption, so much of operating Kafka is about making them rare and cheap: **static membership**, **cooperative rebalancing**, sane timeouts, fast message handlers.
- More consumers than partitions means idle consumers. The partition count is the ceiling; choose it with growth in mind.

## Partitions: the unit of everything

```mermaid
flowchart LR
    subgraph Topic["Topic orders: 6 partitions"]
        P0["P0"]
        P1["P1"]
        P2["P2"]
        P3["P3"]
        P4["P4"]
        P5["P5"]
    end
    subgraph GA["Group: fulfilment (3 consumers)"]
        A1["Consumer 1"]
        A2["Consumer 2"]
        A3["Consumer 3"]
    end
    subgraph GB["Group: analytics (2 consumers)"]
        B1["Consumer 1"]
        B2["Consumer 2"]
    end
    P0 --> A1
    P1 --> A1
    P2 --> A2
    P3 --> A2
    P4 --> A3
    P5 --> A3
    P0 --> B1
    P1 --> B1
    P2 --> B1
    P3 --> B2
    P4 --> B2
    P5 --> B2
```
*Figure 1: Each group gets every record. Inside a group, each partition has exactly one owner, so a record is processed by one consumer of that group.*

Why partitions are the unit of ordering: a partition is a single log; one consumer reads it sequentially, so order is preserved. Two consumers on one partition would interleave and lose that guarantee. Hence the hard rule: **one partition, at most one consumer per group.**

Consequences:

| Consumers in group vs partitions (6) | Result |
|---|---|
| 1 consumer | Gets all 6 partitions; fine but slow |
| 3 consumers | 2 partitions each |
| 6 consumers | 1 partition each: maximum parallelism |
| 8 consumers | 6 active, **2 idle** (standby; useful as hot spares) |

## How records land in partitions

- **With a key:** `partition = hash(key) mod numPartitions` (murmur2 in the Java client). Same key, same partition. This is how you get per-entity ordering.
- **Without a key:** the producer spreads batches across partitions (modern clients use a *sticky* partitioner: fill a batch for one partition, then move on, giving better batching than per-record round-robin).
- **Custom partitioner:** to isolate a heavy tenant or co-locate related entities.

Choose a key with **high cardinality and even distribution** (`orderId`, `userId`). A skewed key (country code, a celebrity user, `tenantId` of your biggest customer) creates a **hot partition**: one consumer is saturated while others idle. See [Hot Keys](/chapters/hot-keys). Mitigate by salting the key (`userId#0..k`), at the cost of per-key ordering.

## Offsets and commits

Each `(group, topic, partition)` has one **committed offset**: the next offset the group wants. Where it is stored: the internal compacted topic `__consumer_offsets`.

```mermaid
sequenceDiagram
    autonumber
    participant C as Consumer
    participant B as Broker (partition leader)
    participant O as __consumer_offsets
    C->>B: poll (fetch from offset 100)
    B-->>C: records 100..149
    C->>C: process records
    C->>O: commit offset 150 (next to read)
    Note over C: crash here before commit means reprocess 100..149
    C->>B: poll (fetch from offset 150)
```
*Figure 2: Commit after processing means a crash causes reprocessing (at-least-once). Committing before processing means a crash causes loss (at-most-once).*

- **Auto-commit** (`enable.auto.commit=true`, every 5 s by default) commits the offsets returned by the last `poll()` on a timer. It can commit records you have not finished processing (loss on crash) or lag behind (duplicates on crash). For real work, commit manually after the side effect.
- **Sync vs async commit:** sync blocks and retries; async is faster but a failed commit may be silently superseded by a later one. A common pattern: async commits in the loop, a final sync commit on shutdown/rebalance.
- **Where a new group starts:** `auto.offset.reset=earliest` (from the start of retained data) or `latest` (only new records). This applies only when the group has no committed offset (or it expired and points to deleted data).
- **Resetting offsets:** with the `kafka-consumer-groups` tool you can move a group to a timestamp or offset to replay after a bug fix. The group must be inactive.

### Lag

`lag = log-end-offset - committed offset`, per partition. Watch both the **size** and the **trend**. Steady small lag is fine; growing lag means consumers cannot keep up. Autoscale consumers on lag (never beyond the partition count). See [Autoscaling](/chapters/autoscaling) and [Backpressure](/chapters/backpressure).

## Rebalancing

The **group coordinator** (one broker per group) tracks membership via heartbeats. A rebalance is triggered when:

- a consumer **joins** (new pod),
- a consumer **leaves** (graceful shutdown) or is **declared dead** (no heartbeat within `session.timeout.ms`),
- a consumer does not call `poll()` within `max.poll.interval.ms` (processing took too long),
- the subscribed topics' **partition count changes** or a regex subscription matches a new topic.

```mermaid
sequenceDiagram
    autonumber
    participant C1 as Consumer 1
    participant C2 as Consumer 2 (new)
    participant GC as Group coordinator
    C1->>GC: heartbeat (owns P0, P1, P2, P3)
    C2->>GC: JoinGroup
    GC-->>C1: rebalance in progress, rejoin
    C1->>GC: JoinGroup
    GC->>GC: leader consumer computes assignment
    GC-->>C1: SyncGroup: P0, P1
    GC-->>C2: SyncGroup: P2, P3
    Note over C1,C2: Eager protocol: everyone stopped during steps 3-7
```
*Figure 3: With the classic **eager** protocol, every consumer revokes all partitions and pauses during a rebalance, a "stop-the-world" event for the group.*

### Reducing rebalance pain

- **Cooperative (incremental) rebalancing** (`partition.assignment.strategy=CooperativeStickyAssignor`): only the partitions that must move are revoked; the others keep processing. Sticky assignment also tries to preserve existing ownership.
- **Static membership** (`group.instance.id`): a restarting consumer (same instance ID) that returns within `session.timeout.ms` gets its partitions back without triggering a rebalance. Very helpful for rolling deploys on Kubernetes (see [Kubernetes Basics](/chapters/kubernetes-basics)).
- **Keep `poll()` fast.** Process in small batches (`max.poll.records`) or hand work to a pool but keep polling (and pause partitions if the pool is full). A handler slower than `max.poll.interval.ms` gets the consumer evicted, and the group then thrashes: the partition moves, another consumer starts the same slow batch, and it too gets evicted.
- **Commit in a rebalance listener** (`onPartitionsRevoked`) so work done is not repeated.
- **Graceful shutdown:** on SIGTERM stop polling, finish in-flight work, commit, close the consumer so it sends LeaveGroup instead of waiting for the session timeout: see [Graceful Shutdown](/chapters/graceful-shutdown).
- Newer Kafka versions (KIP-848) move assignment logic to the broker side with a new group protocol to make rebalances more incremental and less disruptive; know the idea, details vary by version.

Kafka can also **assign partitions manually** (`assign()` instead of `subscribe()`): no group management, no rebalances, but you handle failover yourself. Used by some stream processors and for custom placement.

## Node.js example with kafkajs

```js
const { Kafka } = require('kafkajs');
const kafka = new Kafka({ clientId: 'fulfilment', brokers: ['localhost:9092'] });
const consumer = kafka.consumer({
  groupId: 'fulfilment',          // same id on every instance => they share partitions
  sessionTimeout: 30000,
  heartbeatInterval: 3000,
});

async function start() {
  await consumer.connect();
  await consumer.subscribe({ topic: 'orders' });

  await consumer.run({
    autoCommit: false,
    partitionsConsumedConcurrently: 3, // process up to 3 partitions at once in this process
    eachMessage: async ({ topic, partition, message, heartbeat }) => {
      await handleOrder(JSON.parse(message.value.toString()));
      await consumer.commitOffsets([
        { topic, partition, offset: (BigInt(message.offset) + 1n).toString() },
      ]);
      await heartbeat(); // keep the session alive during long batches
    },
  });
}

// graceful stop: leaves the group cleanly so partitions move immediately
process.on('SIGTERM', async () => { await consumer.disconnect(); process.exit(0); });
start();
```

Run this file in 3 containers with the same `groupId` and the 6 partitions are split 2/2/2; run it with a different `groupId` and that new group independently reads everything.

## Choosing the partition count

1. **Throughput:** `partitions >= target throughput / per-consumer throughput`. Measure one consumer's real rate including your downstream calls.
2. **Parallelism ceiling:** the maximum number of useful consumers. Provision with 2-3x headroom for growth.
3. **Ordering scope:** more partitions means smaller ordered units; you still get per-key order.
4. **Cost of too many:** more file handles and memory, slower leader election after a broker failure, longer rebalances, more end-to-end replication latency.
5. **Changing later:** you can *increase* partitions, never decrease. Increasing remaps keys (`hash(key) mod N` changes with N), breaking per-key ordering across the boundary and any consumer-held per-key state. Teams that must grow often create a new topic with more partitions and migrate.

## Beyond Kafka: the same idea elsewhere

- **SQS FIFO:** the *message group ID* plays the role of the key; each group is processed in order by one consumer at a time, different groups in parallel.
- **Kinesis:** *shards* are partitions, with the partition key hashed to a shard.
- **Google Pub/Sub:** *ordering keys*.
- **Sharded databases:** shard key and shard = partition key and partition. See [Sharding & Partitioning](/chapters/sharding-partitioning) and [Consistent Hashing](/chapters/consistent-hashing).

## Real-world examples

- **Payments processing:** topic `payments` keyed by `accountId`, 48 partitions. A group of up to 48 workers applies transactions; all events for one account are serialized on one partition so balances never interleave.
- **Click-stream:** the `analytics` group and the `recommendations` group each read the full stream with different lag profiles; analytics can lag minutes, recommendations must stay near zero.
- **Kubernetes deployment:** pods use `group.instance.id = $POD_NAME` (a StatefulSet) with static membership so rolling restarts do not trigger a rebalance per pod.
- **Hot tenant:** a SaaS vendor's biggest tenant overloads one partition. They route that tenant to a dedicated topic with its own consumer group.
- **Bug-fix replay:** after fixing a pricing bug, the team resets the `billing` group's offsets to a timestamp and reprocesses (with idempotent handlers).

## Trade-offs

| Decision | Pro | Con |
|---|---|---|
| More partitions | Higher parallelism and throughput | Overhead, slower failover, key remapping on change |
| Fewer, larger consumer batches | Throughput, fewer commits | Longer reprocessing after a crash, risk of poll timeout |
| Eager rebalancing | Simple, deterministic | Stop-the-world pauses |
| Cooperative + static membership | Minimal disruption | Slower failure detection if session timeout is long |
| Auto-commit | Trivial | Loss or duplicates on failure |
| Manual commit per message | Tight at-least-once | Commit overhead; batch commits instead |
| Intra-process worker pool per partition | Faster handlers | Out-of-order completion and offset-commit complexity |

## Common pitfalls

- **More consumers than partitions.** The extras idle; scaling out does nothing.
- **Poll loop blocked by slow work**, causing evictions and rebalance storms.
- **Commit ahead of processing**, e.g. committing the whole polled batch before side effects finish.
- **Forgetting `offset + 1`** when committing manually.
- **Assuming rebalances are rare.** Every deploy, scale event or GC pause can trigger one; handlers must tolerate duplicates after a rebalance (the previous owner may have finished work but not committed).
- **Using the same `group.id` for different services** so they steal records from each other.
- **Concurrent processing inside a partition** (`Promise.all` over a batch) and committing the highest offset: a failure of an earlier message is skipped over and lost.
- **Hot keys** and **null keys** where order matters.
- **Increasing partitions on a keyed topic** without handling remapping.
- **Auto offset reset surprises**: `latest` silently skips everything produced before a new group first starts.

## Interview questions

### Q: What is a consumer group?

A set of consumers sharing a `group.id` that jointly consume a topic. Kafka assigns each partition to exactly one member, so each record is processed once per group. Different groups are independent, each with its own offsets, which is how Kafka does both work-queue and pub/sub semantics.

### Q: Why can't two consumers in the same group read the same partition?

It would break per-partition ordering and make offset tracking ambiguous: with two readers, which one's progress would the single committed offset represent? Exclusive assignment gives sequential processing, a single offset, and simple failover.

### Q: You have 10 partitions and 15 consumers in a group. What happens?

10 consumers get one partition each; 5 are idle (they take over if an active one dies). To use all 15 you need at least 15 partitions.

### Q: What is a rebalance and why is it a problem?

A reassignment of partitions among the group's members after membership changes. With the eager protocol all consumption stops while it happens, and uncommitted work may be reprocessed by the new owner. Frequent rebalances cause lag spikes and duplicates. Mitigate with cooperative assignment, static membership, fast poll loops, tuned timeouts and graceful shutdown.

### Q: How do you guarantee order for one user's events?

Use `userId` as the message key so all of the user's events hash to the same partition, and process each partition sequentially (one in-flight message per partition, or a per-key serial queue inside the consumer). Note that ordering is lost if the partition count changes or if retries are redirected to another topic. See [Message Ordering](/chapters/message-ordering).

### Q: What causes consumer lag and how would you fix it?

Producers faster than consumers: slow handlers, slow downstream dependencies, too few consumers or partitions, a hot partition, frequent rebalances, or a poison message blocking a partition. Fix by profiling the handler, batching downstream writes, scaling consumers up to the partition count, adding partitions (with the remapping caveat), fixing skew, and routing poison messages to a [DLQ](/chapters/dead-letter-queue).

### Q: What does `auto.offset.reset` do?

It decides where a group starts when it has no valid committed offset: `earliest` reads from the oldest retained record, `latest` only new ones, `none` throws. It has no effect once offsets exist.

### Q: How would you replay the last 24 hours of events for one service without affecting others?

Create a new consumer group (or stop the existing one and reset its offsets to a timestamp 24 hours ago). Other groups are unaffected because offsets are per group. The handler must be idempotent since it will see events again.

## Further reading

- Apache Kafka docs: "Consumer Configs", "Consumer Groups" and "Incremental Cooperative Rebalancing" (KIP-429).
- KIP-345 (static membership) and KIP-848 (next-generation consumer rebalance protocol).
- Confluent blog, "Apache Kafka Rebalance Protocol, or the magic behind your streams applications".
- Gwen Shapira et al., *Kafka: The Definitive Guide*, chapters on consumers and partitioning.
- kafkajs documentation: Consuming messages.

## Hands-on practice

Run a local Kafka, create a topic with 3 partitions, and watch a consumer group split partitions, rebalance when members join or leave, and track lag. It exercises partitions as the unit of parallelism, keys deciding the partition, and offsets as per-group progress.

### Setup

Node.js 24 and Docker. Then `npm i kafkajs` in a fresh folder.

```bash
docker run -d --name kafka -p 9092:9092 apache/kafka:latest
docker exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --topic orders --partitions 3
```

### Steps

1. Write `producer.js` using kafkajs that sends 60 messages with keys `user-1` to `user-6` (10 each), logging the partition returned in each record metadata.
2. Write `consumer.js` with `groupId: 'workers'` that logs `partition`, `offset`, `key` for each message and sleeps 100 ms per message. Start it alone and confirm it owns all 3 partitions.
3. Start a second and then a third copy of `consumer.js` in other terminals. Watch the rebalance logs and the partition assignment per process.
4. Start a fourth copy and confirm it sits idle, because there are more consumers than partitions.
5. Kill one consumer with Ctrl+C and observe its partitions move to the others.
6. Check group state with `docker exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group workers` while the producer runs, and read the `LAG` column.
7. Verify that every message for a given key always lands in the same partition.

### Done when

- [ ] Each key maps to exactly one partition across all 60 messages.
- [ ] With 3 consumers each owns exactly one partition; the 4th gets none.
- [ ] Killing a consumer triggers reassignment and no message is skipped.
- [ ] You can explain the `LAG` value you saw in terms of log-end offset and committed offset.

### Stretch

- Start a second group `audit` and confirm it receives every message independently.
- Reset offsets with `kafka-consumer-groups.sh --reset-offsets --to-earliest --execute` and replay.
