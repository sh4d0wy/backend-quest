---
title: Stream Processing
slug: stream-processing
category: messaging
order: 12
must: false
xp: 10
summary: Compute continuously over unbounded event streams, using windows, event time, watermarks and state, instead of running periodic batch jobs.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Batch** processing runs a job over a bounded dataset (yesterday's logs). **Stream** processing runs continuously over an **unbounded** sequence of events and produces results with low latency (seconds, not hours).
- Core ideas: **event time vs processing time**, **windows** (tumbling, hopping, sliding, session), **watermarks** to decide when a window is complete and how to treat **late data**, and **state** (counts, joins) that must survive crashes via checkpoints and changelogs.
- Common operations: filter and map (stateless); aggregate, join and deduplicate (stateful).
- Engines: **Kafka Streams** (a library inside your app), **Apache Flink** (cluster, strong event-time support), **Spark Structured Streaming**, **ksqlDB**; Node.js apps typically consume with KafkaJS and implement small stages by hand.
- Delivery semantics: at-least-once is the baseline; **exactly-once processing** inside Kafka is achieved with idempotent producers, transactions and atomic offset commit; end-to-end needs [idempotent sinks](/chapters/delivery-guarantees-idempotent-consumers).
- Scaling uses the same machinery as consumers: partitions by key, one task per partition ([consumer groups and partitions](/chapters/consumer-groups-partitions)).

## Batch vs stream

| | Batch | Stream |
|---|---|---|
| Input | Bounded (a file, a day of data) | Unbounded, arrives forever |
| Latency | Minutes to hours | Milliseconds to seconds |
| Trigger | Schedule | Each event / window close |
| Completeness | Sees all data before computing | Must decide when "enough" has arrived |
| Failure recovery | Rerun the job | Resume from checkpoint |

The mindset shift: there is no "end of input". A question like "orders per minute" must be answered while events still arrive, possibly late or out of order. Streaming is also a unified view: a batch is just a bounded stream, and a table is a stream of changes folded together (the stream-table duality behind [CDC](/chapters/change-data-capture) and [event sourcing](/chapters/event-sourcing)).

```mermaid
flowchart LR
    SRC[(Sources: apps, CDC, IoT)] --> T[[Kafka topics]]
    T --> P1[Stream job: parse + filter]
    P1 --> P2[Stateful: windowed aggregate / join]
    P2 --> ST[(State store + changelog)]
    P2 --> OUT[[Output topic]]
    OUT --> SINK1[(Dashboard / OLAP)]
    OUT --> SINK2[Alerting service]
    OUT --> SINK3[(Search / cache read model)]
```
*Figure: a streaming pipeline. Stateful stages keep local state backed by a changelog so they can recover.*

## Event time, processing time and watermarks

- **Event time:** when the event actually happened (a timestamp in the payload).
- **Processing time:** when the processor sees it.

They differ, sometimes by a lot: a phone offline in a tunnel sends clicks 20 minutes late; a retry reorders events. Computing "clicks per minute" by processing time puts them in the wrong minute. Correct results use **event time**.

But if events can arrive late, when is the 12:00-12:01 window finished? A **watermark** is the system's estimate: "no more events with event time earlier than W are expected." When the watermark passes the window end, the window fires. Events arriving after that are **late**; policies:

- drop them (and count the drops),
- accept within an **allowed lateness** and emit an updated (corrected) result,
- route to a side output / dead-letter topic for reconciliation ([DLQ](/chapters/dead-letter-queue)).

Watermarks trade latency for completeness: a generous delay waits for stragglers; a tight one reports early and risks late data.

## Windows

```mermaid
flowchart TB
    subgraph TUM[Tumbling 5 min: fixed, no overlap]
        A1[00:00-00:05] --- A2[00:05-00:10] --- A3[00:10-00:15]
    end
    subgraph HOP[Hopping 10 min size, 5 min hop: overlap]
        B1[00:00-00:10] --- B2[00:05-00:15] --- B3[00:10-00:20]
    end
    subgraph SES[Session, gap 30 s: per key, activity-based]
        C1[click click click] --- C2[idle gap] --- C3[click click]
    end
```
*Figure: window types. Tumbling windows partition time; hopping (sliding) windows overlap; session windows close after a gap of inactivity.*

- **Tumbling:** fixed size, each event in exactly one window ("orders per minute").
- **Hopping/sliding:** fixed size, advancing by a smaller step; an event lands in several windows ("5-minute average every minute").
- **Session:** dynamic, per key; closes after an inactivity gap ("user session length").
- **Global/count windows:** by number of events.

### Tumbling window with late-data handling in Node.js

```js
// Counts events per 1-minute event-time window, emits when the watermark passes.
const WINDOW = 60_000, ALLOWED_LATENESS = 10_000;
const windows = new Map();     // windowStart -> count
let maxSeen = 0;               // watermark = maxSeen - ALLOWED_LATENESS

function onEvent({ ts }, emit) {
  const start = Math.floor(ts / WINDOW) * WINDOW;
  const watermark = maxSeen - ALLOWED_LATENESS;
  if (start + WINDOW <= watermark) { return emit.late({ ts }); }   // too late
  windows.set(start, (windows.get(start) ?? 0) + 1);
  maxSeen = Math.max(maxSeen, ts);
  const wm = maxSeen - ALLOWED_LATENESS;
  for (const [s, count] of windows) {
    if (s + WINDOW <= wm) { emit.result({ windowStart: s, count }); windows.delete(s); }
  }
}
```

This is single-process and in-memory: a real engine checkpoints this state and splits it across partitions by key.

## State, checkpoints and exactly-once

Aggregations and joins need **state**. Where it lives and how it survives failure is the heart of an engine:

- **Kafka Streams:** state is held in local RocksDB, each update also written to a compacted **changelog topic**; after a failure or rebalance, state is restored by replaying the changelog (standby replicas shorten this).
- **Flink:** periodic **distributed snapshots** (Chandy-Lamport style checkpoints with barriers) written to durable storage; on failure, all operators roll back to the last checkpoint and sources rewind to the matching offsets.
- **Exactly-once:** the result is as if each event was processed once, even though it may be processed twice internally. Kafka does it with idempotent producers, transactions that atomically write outputs *and* commit consumer offsets (`processing.guarantee=exactly_once_v2`), and consumers reading `read_committed`. It holds within the Kafka-to-Kafka boundary. Writes to an external DB need an idempotent upsert or two-phase sink. Compare [delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers).

## Joins and enrichment

- **Stream-table join:** enrich each click with the user profile (table kept from a compacted topic or CDC feed). Requires co-partitioning by the join key.
- **Stream-stream join:** match events within a time window (ad impression joined with a click within 30 minutes). State is bounded by the window.
- **Deduplication:** a state store of recent event IDs with TTL.
- **Repartitioning:** to group by a different key, re-key and write through an intermediate topic (a shuffle). It adds cost, so plan keys early.

## Patterns and relatives

- **Lambda architecture:** batch layer for accuracy plus speed layer for freshness, merged at serving; two codebases to maintain. **Kappa architecture:** a single streaming path, replaying the log for reprocessing.
- **Materialized views** over streams: a continuously updated table that serves as a [CQRS](/chapters/cqrs) read model.
- **[Backpressure](/chapters/backpressure)** governs how a pipeline copes when a stage is slower than its input.
- **Lag** (log end offset minus committed offset) is the key health metric.

## Real-world examples

- **Fraud and risk scoring** (payments, UPI): a rolling count of transactions per card in a 1-minute sliding window flags anomalies within a second.
- **Real-time analytics:** live dashboards for ride demand (Uber, Ola) and surge pricing from event streams.
- **Netflix** and **LinkedIn** (the creators of Kafka and Samza) use streams for recommendations, monitoring and data pipelines.
- **Alerting and monitoring:** log and metric streams aggregated per window against thresholds.
- **ETL / CDC pipelines:** database changes streamed into search indexes, caches and warehouses instead of nightly dumps.
- **Live sports** (Hotstar-scale): concurrent viewer counts via windowed aggregation.

## Trade-offs

- **Latency vs correctness:** early results can be revised by late data; choose the watermark policy for the business need.
- **State cost:** large windows and joins hold lots of state; need TTLs and compaction.
- **Operational complexity** vs batch: checkpointing, rebalances, reprocessing, schema evolution, monitoring lag.
- **Library vs cluster:** Kafka Streams is easy to deploy (just an app) but tied to Kafka; Flink is more powerful and more to operate.
- **Exactly-once** adds latency and throughput cost; at-least-once with idempotent sinks is often enough.
- **Do you need streaming at all?** If hourly freshness suffices, batch is simpler and cheaper.

## Common pitfalls

- Using processing time and getting wrong buckets for late or replayed data.
- Unbounded state (no window or TTL), ending in out-of-memory.
- **Hot keys / skew:** one key in a partition gets all the work and bottlenecks the stage ([hot keys](/chapters/hot-keys)).
- Assuming ordering across partitions ([message ordering](/chapters/message-ordering)).
- Side effects (HTTP calls, emails) in processing stages that replay after failure, causing duplicates.
- No plan for **reprocessing** after a bug; keep retention long enough to replay.
- Changing keys or partition counts without migrating state.
- Slow external calls in a stage (a blocking DB lookup per event) that throttle throughput; batch or cache them.
- Ignoring the watermark stalling because one partition is idle, which blocks all window output.

## Interview questions

### Q: Event time vs processing time; why does it matter?

Event time is when something happened; processing time is when you see it. Out-of-order and delayed delivery make them differ, so aggregations by processing time misattribute events. Using event time with watermarks gives correct, reproducible results (the same replay gives the same answer).

### Q: What is a watermark?

A moving estimate of event-time progress: "no events older than W will arrive." It tells the engine when a window can be finalized. Events behind the watermark are late and are dropped, merged within allowed lateness, or sent to a side output.

### Q: Tumbling vs sliding vs session windows?

Tumbling: fixed non-overlapping intervals. Sliding (hopping): fixed length, overlapping, advancing by a step. Session: gaps of inactivity define boundaries per key, so lengths vary.

### Q: How does a stream processor survive failure without losing state?

By checkpointing state and input positions together. Kafka Streams backs RocksDB stores with changelog topics and commits offsets in transactions; Flink takes periodic distributed snapshots. On restart, state and offsets are restored consistently and processing resumes.

### Q: Is exactly-once real?

Exactly-once *effects*, yes, within a transactional boundary (Kafka read-process-write) or with idempotent sinks. Exactly-once *delivery* over a network is not possible; it is at-least-once delivery combined with dedup or atomic commit.

### Q: Stream processing vs batch; when to choose which?

Choose streaming when the value decays fast (fraud, alerts, live dashboards) or you need continuous derived data. Choose batch when latency of hours is fine, data is bounded, or logic is complex and needs full-dataset passes. Many systems do both, or use streaming engines in batch mode.

### Q: How do you scale a stateful stream job?

Partition by key; each partition's state lives in one task; add instances up to the partition count; watch for skew. Repartitioning is required to change the key. State restoration time on rebalance is the hidden cost, so use standby replicas.

## Further reading

- Tyler Akidau et al., *Streaming Systems* (O'Reilly) and "The Dataflow Model" paper.
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 "Stream Processing".
- Apache Kafka docs, "Kafka Streams" and "Exactly-once semantics" (Confluent blog by Neha Narkhede and others).
- Apache Flink docs, "Timely Stream Processing" and "Checkpointing".
- Jay Kreps, "Questioning the Lambda Architecture" (O'Reilly Radar).

## Hands-on practice

Write a small stream processor in plain Node.js that computes per-minute counts over events with event time, handling out-of-order and late events with a watermark. It exercises tumbling windows, event time vs processing time, and state.

### Setup

Node.js 24 only. No packages.

### Steps

1. Generate a synthetic stream of 10,000 events `{ userId, eventTime }` spread over 10 minutes of event time. Shuffle slightly so events arrive up to 20 seconds out of order, and make about 1% arrive up to 2 minutes late.
2. Write `windowStart = Math.floor(eventTime / 60000) * 60000` and keep `Map<windowStart, Map<userId, count>>` as state.
3. First compute counts by processing time (arrival time) and note that they disagree with the true event-time answer you compute offline from the sorted data.
4. Implement a watermark: `watermark = maxEventTimeSeen - 30000`. A window closes and emits only when the watermark passes its end, then its state is deleted.
5. Events arriving for an already closed window are late. Send them to a `late` array and count them. Compare your emitted counts to the offline truth.
6. Add `allowedLateness` of 60 seconds that re-emits an updated result for a window when a late event arrives within that time.
7. Persist state and the last processed position to a JSON file every 1000 events, kill the process mid-stream, and resume without double counting.

### Done when

- [ ] Event-time results match the offline truth for all on-time events.
- [ ] Processing-time results visibly differ from event-time results.
- [ ] Closed windows are evicted, and late events are counted rather than silently lost.
- [ ] A kill and resume run produces the same final counts as an uninterrupted run.

### Stretch

- Add a 5-minute sliding window that advances every minute.
- Try a larger watermark delay and measure the latency vs completeness trade-off.
