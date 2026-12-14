---
title: Backpressure
slug: backpressure
category: messaging
order: 13
must: false
xp: 10
summary: How a slow consumer signals a fast producer to slow down, so queues and memory stay bounded instead of growing until something crashes.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Backpressure** is any mechanism by which a slow consumer pushes back on a fast producer so the system's buffers stay **bounded**. Without it, the excess piles up in queues and memory until latency explodes or the process crashes (out of memory, full disk, dropped messages).
- A system always has some capacity limit. When input rate exceeds service rate, you have exactly four choices: **buffer** (bounded), **block/slow the producer**, **drop** (shed), or **scale out**. Unbounded buffering is not a choice; it is a delayed failure.
- Mechanisms: bounded queues, **pull-based** consumption, **credit/window-based flow control** (TCP, Reactive Streams `request(n)`, HTTP/2, AMQP prefetch), **rate limiting**, [load shedding](/chapters/load-shedding) with 429/503.
- In Node.js: stream `write()` returning `false` plus the `'drain'` event, `pipeline()`, and `pause()/resume()`. Ignoring this is a classic memory leak.
- In messaging: Kafka consumers *pull* (natural backpressure, lag grows instead of memory), RabbitMQ uses `prefetch` and publisher flow control, SQS visibility timeouts and queue depth drive autoscaling.
- Watch **queue depth and age**, not just throughput.

## Why it matters

Imagine a pipeline: API accepts uploads (1000/s), a worker resizes images (200/s). Each second 800 jobs are added to an in-memory array. After an hour that is 2.9 million queued jobs, memory is gone, the process dies, and every queued job is lost. Even if memory were infinite, the newest job would wait hours; latency becomes unbounded and the results are useless (Little's Law: `items in system = arrival rate x time in system`, so a growing queue is a growing wait).

```mermaid
flowchart LR
    P[Producer<br/>1000/s] --> Q[[Unbounded queue<br/>grows 800/s]] --> C[Consumer<br/>200/s]
    Q -.->|memory / latency grows without limit| X[(OOM / timeouts / lost jobs)]
```
*Figure: when arrival rate exceeds service rate and the queue is unbounded, the backlog grows forever.*

Backpressure is the feedback signal that turns this open loop into a closed one.

## The four options

When the consumer cannot keep up:

1. **Buffer, but bounded.** Absorbs bursts (a burst is temporary); useless against sustained overload.
2. **Slow the producer** (block, pause, or reduce its send window). Propagates the limit upstream. This is true backpressure.
3. **Drop** some input: newest, oldest, random, or lowest priority. Fine for telemetry, video frames, "latest value wins"; not for payments. Make drops explicit and counted. See [load shedding](/chapters/load-shedding).
4. **Scale the consumer** (autoscaling, more partitions). Works if the bottleneck is parallelizable and takes time to react; combine it with the above for the gap.

```mermaid
flowchart TD
    A[Arrival rate > service rate] --> B{Is it a short burst?}
    B -- yes --> C[Bounded buffer absorbs it]
    B -- no --> D{Can work be dropped or degraded?}
    D -- yes --> E[Shed load: 429/503, drop oldest, sample]
    D -- no --> F{Can producer slow down?}
    F -- yes --> G[Propagate backpressure: block / pause / credits]
    F -- no --> H[Scale out consumers + durable queue as buffer]
```
*Figure: choosing a response to overload. Real systems usually combine several.*

## Push vs pull

In a **pull** model the consumer asks for work when it has capacity, so backpressure is inherent: a slow consumer simply asks less often, and the backlog stays in the durable log or queue. Kafka consumers `poll()`; SQS workers long-poll. In a **push** model the producer sends regardless, so you need explicit flow control: acknowledgements, credit windows, or a bounded channel that blocks. This is the same push/pull duality as [fan-out](/chapters/fan-out-push-vs-pull).

## Backpressure in Node.js streams

Node streams implement it with an internal buffer limit (`highWaterMark`, 16 KiB by default for byte streams, 16 objects in object mode). `writable.write(chunk)` returns `false` when the buffer is over the mark; the producer should stop until `'drain'` fires.

Broken (ignores the signal, buffers the whole file in memory if the destination is slow):

```js
const fs = require("fs");
const src = fs.createReadStream("big.log");
const dst = fs.createWriteStream("copy.log");
src.on("data", chunk => dst.write(chunk));   // never checks the return value
```

Correct, manual:

```js
src.on("data", chunk => {
  if (!dst.write(chunk)) {          // buffer full
    src.pause();
    dst.once("drain", () => src.resume());
  }
});
```

Idiomatic, with error handling and cleanup:

```js
const { pipeline } = require("stream/promises");
await pipeline(fs.createReadStream("big.log"), zlib.createGzip(), fs.createWriteStream("big.log.gz"));
```

`pipeline` (and `pipe`) wires up the pause/resume logic across every stage and destroys all streams on error. Async generators and `for await` also respect it, because the producer only advances when the consumer asks for the next item.

A bounded async queue is a simple application-level equivalent:

```js
class BoundedQueue {
  constructor(max) { this.max = max; this.items = []; this.waitingPut = []; this.waitingTake = []; }
  async put(x) {
    while (this.items.length >= this.max)             // producer blocks when full
      await new Promise(r => this.waitingPut.push(r));
    this.items.push(x);
    this.waitingTake.shift()?.();
  }
  async take() {
    while (this.items.length === 0)
      await new Promise(r => this.waitingTake.push(r));
    const x = this.items.shift();
    this.waitingPut.shift()?.();                      // wake a blocked producer
    return x;
  }
}
```

## Backpressure across the stack

- **TCP:** the receiver advertises a window; when its buffer fills the window shrinks to zero and the sender stops. HTTP/2 adds per-stream flow control windows. This is why a slow client throttles a response stream.
- **Reactive Streams** (Java Flow, Project Reactor, RxJava): subscribers call `request(n)` to authorize n items; publishers may not emit more. Node's equivalents are streams and async iterators.
- **gRPC streaming:** built on HTTP/2 flow control ([gRPC](/chapters/grpc)).
- **WebSockets:** no built-in application-level backpressure; check `ws.bufferedAmount` before sending, drop or coalesce updates for slow clients ([WebSockets](/chapters/websockets-real-time)).
- **Kafka:** consumers pull, so the backlog is the **lag**; producers have `buffer.memory` and `max.block.ms`: when the local buffer fills, `send()` blocks or throws. Pause partitions with `consumer.pause()` when your own downstream is saturated, and keep processing time under `max.poll.interval.ms` to avoid a rebalance. See [Kafka basics](/chapters/message-queues-kafka-basics) and [consumer groups](/chapters/consumer-groups-partitions).
- **RabbitMQ:** consumer `prefetch` (QoS) limits unacknowledged messages per consumer; broker memory/disk alarms block publishers (connection "blocked"); use publisher confirms and bounded queues (`x-max-length`, with `overflow` policy to drop or reject-publish).
- **SQS:** effectively unbounded; backpressure is by queue depth and age driving autoscaling; the visibility timeout controls redelivery. See [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs).
- **HTTP APIs:** when the service is saturated, return `429 Too Many Requests` or `503` with `Retry-After`, and clients back off with jitter ([rate limiting](/chapters/rate-limiting), [timeouts and retries](/chapters/timeouts-retries-circuit-breakers)). Bounded thread pools and connection pools provide the same effect internally ([thread pools](/chapters/thread-pools-non-blocking-io), [connection pooling](/chapters/connection-pooling)).

## Real-world examples

- **Log shippers** (Fluent Bit, Filebeat) pause reading files when the destination is slow, resuming later from the offset.
- **Kafka-based pipelines** let lag absorb overload, then autoscale consumers on lag; alert when lag age exceeds the SLO.
- **Video streaming and live chat** drop or degrade (lower quality, skip frames, coalesce updates) rather than delay.
- **Payment gateways** use bounded queues and reject-with-retry-later at the edge to protect downstream banks.
- **Node.js file upload/download services** use `pipeline` to stream to S3 so memory stays flat regardless of file size.
- **The 2012 retry storm pattern:** services without backpressure retried a failing dependency, amplifying load (see circuit breakers) and turning a blip into an outage.

## Trade-offs

- **Blocking producers** protects the system but pushes latency and failures to callers; if they cannot wait (user-facing requests), prefer shedding with a clear error.
- **Bounded buffers** need sizing: too small hurts throughput on bursts; too large hides overload and adds latency. Size by tolerated delay: `max queue = service rate x max acceptable wait`.
- **Dropping** loses data; only acceptable when the data is regenerable or low-value, and drops must be visible in metrics.
- **Pull-based systems** make the broker the buffer, which needs retention and capacity planning, and consumers must keep up within retention or lose data.
- **Autoscaling** reacts in tens of seconds to minutes and can overload a shared downstream (a database) by multiplying consumers.
- **End-to-end** matters: backpressure that stops at one hop (a fast queue in front of a slow DB) just moves the problem.

## Common pitfalls

- **Unbounded in-memory queues or arrays** between stages (`results.push`, unlimited `Promise.all` over a huge list).
- Ignoring `write()`'s return value and `'drain'`.
- `Promise.all(items.map(fetch))` with 100k items: no concurrency limit. Use a pool or `p-limit` style batching.
- **Retry without backoff** when rejected, which turns backpressure into a retry storm; use exponential backoff with jitter.
- **Blocking the event loop** so the process cannot even read signals or apply `pause()` in time.
- Measuring only throughput. Track queue depth, queue age and consumer lag.
- Letting a prefetch of 1000 give one slow RabbitMQ consumer a pile of messages while others idle.
- Scaling consumers beyond what the downstream database can take.
- Using a timeout shorter than queue wait time, so queued work expires after being done: wasted effort.

## Interview questions

### Q: What is backpressure, and what happens without it?

It is the feedback by which a slow consumer limits a fast producer so buffers stay bounded. Without it, queues and memory grow unbounded: latency rises (Little's Law), the process runs out of memory, messages are lost, and the failure often cascades to upstream services.

### Q: Name ways to apply backpressure.

Bounded queues that block or reject when full; pull-based consumption; credit or window flow control (TCP, HTTP/2, Reactive Streams `request(n)`); consumer prefetch limits; rate limiting at the edge; load shedding with 429/503 and `Retry-After`; pausing consumption (Kafka `pause`, stream `pause`).

### Q: How does Node.js handle backpressure in streams?

`write()` returns `false` when the internal buffer exceeds `highWaterMark`; the producer should pause and wait for `'drain'`. `pipe` and `stream.pipeline` automate this across the chain, and `for await` over a readable gives it implicitly. Ignoring it makes memory grow with the slow side's backlog.

### Q: How does Kafka deal with a slow consumer?

Kafka is pull-based, and the log retains data, so a slow consumer just accumulates lag instead of causing memory growth at the broker. You monitor lag, scale the consumer group (up to the number of partitions), or pause partitions when downstream is saturated. If lag exceeds retention, data is lost to that consumer. On the producer side, a full `buffer.memory` makes `send()` block up to `max.block.ms`.

### Q: Buffering, dropping or blocking: how do you choose?

By the data's value and the caller's tolerance. Bursts: bounded buffer. Must-not-lose work with patient callers: block or pull with durable queue. User-facing and latency-sensitive: shed with a fast error. Telemetry or "latest wins": drop or sample, with metrics. Often combined.

### Q: Backpressure vs rate limiting vs load shedding?

Rate limiting enforces a pre-set allowance per client regardless of current health. Load shedding rejects work when the system is overloaded, to protect it. Backpressure is a dynamic signal reflecting the consumer's current capacity that propagates upstream. All three keep load within capacity at different layers.

### Q: A service's memory grows steadily while processing a message stream. How do you debug?

Suspect an unbounded buffer: inspect queue/array sizes and heap snapshots, check whether the output side is slower than the input, whether `write()` results are ignored, and whether concurrency is capped. Fix with bounded queues, `pipeline`, limited concurrency and, if needed, consumer pause/resume.

## Further reading

- Node.js docs, "Backpressuring in Streams" and `stream.pipeline`.
- Reactive Streams specification (reactive-streams.org) and Reactive Manifesto, "Back-Pressure" glossary entry.
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (backpressure and buffering in messaging) and chapter 8.
- Apache Kafka docs, producer configs (`buffer.memory`, `max.block.ms`) and consumer `max.poll.interval.ms`.
- RabbitMQ docs, "Consumer Prefetch" and "Flow Control".
- Amazon Builders' Library, "Using load shedding to avoid overload".

## Hands-on practice

Build a fast producer and a slow consumer in plain Node.js and watch memory grow without backpressure, then fix it by honoring the signals a stream gives you. This exercises the core idea of the chapter: a slow consumer must be able to slow the producer, or a buffer grows until the process dies.

### Setup

Node.js 24 only, no packages. Create a folder with `naive.js` and `bounded.js`, and run with `node --max-old-space-size=200 file.js`.

### Steps

1. In `naive.js`, write a loop that generates 5 million small objects and pushes each into an array, standing in for a queue, while a consumer drains one item every millisecond with `setInterval`.
2. Print `process.memoryUsage().heapUsed` and the queue length every second. Confirm the queue and heap grow without bound and the process eventually runs out of memory or lags badly.
3. In `bounded.js`, use `stream.Readable.from(generator())` piped into a `Writable` whose `write(chunk, enc, cb)` delays `cb` by a millisecond.
4. Log `writable.writableLength` and `readable.readableFlowing` once a second and verify the buffer stays near `highWaterMark` while the producer pauses.
5. Replace `pipe` with a manual loop: `if (!ws.write(x)) await once(ws, 'drain');` and confirm the same bounded behavior.
6. Add a load-shedding variant: a bounded array of 1000 items that drops the newest item and increments a `dropped` counter when full. Print the drop rate.

### Done when

- [ ] The naive version shows heap growing steadily while the bounded version stays flat.
- [ ] `writableLength` never exceeds a small multiple of `highWaterMark` in the stream version.
- [ ] The manual `drain` loop produces the same flat memory profile as `pipe`.
- [ ] The shedding variant reports a nonzero dropped count and constant memory.

### Stretch

- Make the consumer speed variable (fast, then slow, then fast) and plot queue length over time.
- Compare `highWaterMark` values of 16 KB vs 1 MB on throughput and latency.
