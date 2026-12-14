---
title: Async Processing & Background Jobs
slug: async-processing-background-jobs
category: performance-reliability
order: 4
must: true
xp: 20
summary: Move slow, unreliable or bursty work out of the request path into queues and workers, and make that work safe to retry.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Do in the request only what the user must wait for.** Everything else (emails, thumbnails, reports, webhooks, search indexing, third-party calls) can be turned into a **job** placed on a queue and run by a **worker**.
- Async processing gives **lower latency**, **load levelling** (queues absorb bursts), **isolation** from flaky dependencies, and **retries** without the user waiting. It costs **complexity**: eventual consistency, duplicate delivery, ordering, observability, and a new component to run.
- Queues generally give **at-least-once** delivery, so **workers must be idempotent** (see [Idempotency](/chapters/idempotency) and [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers)).
- Enqueue **reliably**: writing to the database and publishing a message are two systems; use the [transactional outbox](/chapters/transactional-outbox) or a database-backed queue so you do not lose or invent jobs.
- Plan the lifecycle: **retries with backoff, a dead-letter queue, visibility timeouts, priorities, concurrency limits, scheduling, and monitoring queue depth and age**.
- To tell the client what happened, return **202 Accepted** with a status URL, or push the result later (webhook, WebSocket, SSE).

## Sync vs async

In a synchronous design the request handler does everything and the user waits for the slowest step.

```mermaid
sequenceDiagram
    participant U as User
    participant API as API server
    participant DB as Database
    participant Q as Queue
    participant W as Worker
    participant X as Email / PDF / 3rd party
    U->>API: POST /orders
    API->>DB: INSERT order (+ outbox row), COMMIT
    API-->>U: 202 Accepted {orderId, statusUrl}
    Note over U,API: User sees a response in tens of ms
    DB-->>Q: relay publishes job "send-confirmation"
    Q->>W: deliver job
    W->>X: send email
    alt success
        W->>Q: ack
    else failure
        W->>Q: nack, retry after backoff
    end
```
*Figure: the request path does only the essential write; slow, failure-prone work runs later in a worker with retries.*

### What belongs in the background

| Work | Why async |
|------|-----------|
| Sending email / SMS / push | Third-party latency and failures |
| Image and video processing, PDF generation | CPU-heavy, seconds to minutes |
| Report and export generation | Long-running, large |
| Webhook delivery to customers | Customers' endpoints are slow or down (see [Webhooks](/chapters/webhooks)) |
| Search index, cache, analytics updates | Derived data, eventual consistency is fine |
| Fan-out (notify all followers) | Amplified work (see [Fan-out](/chapters/fan-out-push-vs-pull)) |
| Scheduled work (billing, cleanup, digests) | Time-triggered, not request-triggered |
| Bulk imports, migrations, ML inference batches | Large, throttled |

What must stay synchronous: anything the response depends on (validation, the core write, a payment authorisation the user must see the result of). The skill is deciding the boundary, and being honest with the user about what "done" means.

## Benefits

1. **Latency**: respond after the minimal work.
2. **Load levelling**: a queue turns a spike of 10,000 jobs/second into a steady 500/second the workers can sustain. The backlog grows temporarily rather than the service falling over. (When producers outpace consumers for long, see [Backpressure](/chapters/backpressure).)
3. **Decoupling and isolation**: if the email provider is down, orders still succeed; mail piles up and drains later. This is a form of [graceful degradation](/chapters/graceful-degradation).
4. **Independent scaling**: scale workers by queue depth, separately from the API (see [Autoscaling](/chapters/autoscaling)).
5. **Retries**: failures are handled by infrastructure, not by an unhappy user pressing refresh.

## Building blocks

### Queue and broker choices

| Option | Fits when | Notes |
|--------|-----------|-------|
| **Database table as a queue** (`SELECT ... FOR UPDATE SKIP LOCKED`) | Low to moderate volume, want transactional enqueue, minimal infra | Enqueue in the same transaction as your data. Postgres-based systems: pg-boss, Graphile Worker. |
| **Redis-based** (BullMQ, Sidekiq, Celery with Redis) | Fast, rich job features (delay, priorities, rate limit) | Durability depends on Redis persistence config |
| **RabbitMQ / SQS** | Classic task queues with acks, DLQs, visibility timeouts | See [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs) |
| **Kafka** | High throughput event streams, replay, many consumers | Not a per-message task queue; no per-message ack or delay (see [Kafka basics](/chapters/message-queues-kafka-basics)) |
| **Workflow engines** (Temporal, AWS Step Functions) | Multi-step, long-running, human-in-loop processes | Durable state, timers and retries built in |
| **In-process** (`setImmediate`, `setTimeout`) | Never for important work | Lost on crash or deploy |

### Worker loop

A worker pulls a job, processes it, and acknowledges. Until the ack, the broker considers the job in flight and, after a **visibility timeout** (SQS) or when the connection drops (RabbitMQ), redelivers it. That is why at-least-once is the norm: a worker that crashes after doing the work but before acking will get the job again.

A Postgres-backed claim using `SKIP LOCKED`, which lets many workers dequeue without blocking one another:

```sql
UPDATE jobs SET status = 'running', locked_at = now(), attempts = attempts + 1
WHERE id = (
  SELECT id FROM jobs
  WHERE status = 'queued' AND run_at <= now()
  ORDER BY priority DESC, run_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
RETURNING *;
```

```js
async function workerLoop(queue, handlers, { concurrency = 5 } = {}) {
  const inFlight = new Set();
  while (!queue.closed) {
    if (inFlight.size >= concurrency) { await Promise.race(inFlight); continue; }
    const job = await queue.claim();           // long-poll / SKIP LOCKED
    if (!job) { await sleep(500); continue; }
    const p = handle(job).finally(() => inFlight.delete(p));
    inFlight.add(p);
  }
  await Promise.allSettled(inFlight);          // drain on shutdown
}

async function handle(job) {
  try {
    await handlers[job.type](job.payload);     // must be idempotent
    await queue.ack(job);
  } catch (err) {
    if (job.attempts >= job.maxAttempts) await queue.deadLetter(job, err);
    else await queue.retryLater(job, backoffWithJitter(job.attempts));
  }
}
```

Two details matter for a real worker: bound **concurrency** (an unbounded `Promise.all` over a batch of jobs overwhelms downstream services), and **drain** in-flight jobs on `SIGTERM` (see [Graceful Shutdown](/chapters/graceful-shutdown)).

### Retries and the dead-letter queue

Distinguish failures:

- **Transient** (timeout, 503): retry with exponential backoff and jitter, as in [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).
- **Permanent** (invalid payload, bug, record deleted): retrying is pointless. Send straight to the **dead-letter queue** (see [Dead Letter Queue](/chapters/dead-letter-queue)) or mark failed.
- **Poison messages** that crash the worker every time: cap attempts, then DLQ, and alert on DLQ depth. Provide a tool to inspect and replay DLQ items after the fix.

```mermaid
stateDiagram-v2
    [*] --> Queued: enqueue
    Queued --> Running: worker claims
    Running --> Succeeded: handler ok, ack
    Running --> Retrying: transient error, attempts left
    Retrying --> Queued: after backoff + jitter
    Running --> Dead: permanent error or attempts exhausted
    Running --> Queued: worker crashed, visibility timeout expires
    Dead --> Queued: manual replay after fix
    Succeeded --> [*]
```
*Figure: a job's lifecycle. Note the crash path, which is what makes duplicates possible.*

### Idempotent handlers

Because a job can run more than once, design handlers so the second run is harmless:

- Give each job a stable **job ID / idempotency key** and record completion in the same transaction as the effect (`INSERT INTO processed_jobs(id) ... ON CONFLICT DO NOTHING`).
- Prefer set-style writes over increments.
- Pass idempotency keys to external APIs (payments) and use "send once" tables for emails.
- Pass **IDs, not whole objects**, in the payload and reload current state in the worker; the snapshot in the queue may be stale.

### Enqueue reliably: the dual-write problem

```js
await db.insert('orders', order);
await queue.publish('order.created', order);   // crash between the two lines = order without job
```

If the process dies between the lines, the order exists but no job does. Reversing the order risks a job for a non-existent order. Fixes: the **[transactional outbox](/chapters/transactional-outbox)** (insert the job row in the same DB transaction, a relay publishes it), a DB-backed queue in the same database, or [change data capture](/chapters/change-data-capture).

## Telling the client what happened

For user-initiated long work, use the **async request-reply** pattern:

1. `POST /reports` returns `202 Accepted` with `Location: /reports/abc123` (or a body with `statusUrl`).
2. The client polls `GET /reports/abc123`, which returns `{status: "queued"|"running"|"done"|"failed", ...}` and, when done, a link to the result. Add `Retry-After` to pace polling.
3. Or push the completion by [webhook](/chapters/webhooks), [WebSocket](/chapters/websockets-real-time) or [SSE](/chapters/server-sent-events).

Remember the user's mental model: a UI that shows "Sent!" when the email is merely queued will generate support tickets.

## Operational concerns

- **Metrics**: queue depth, **age of the oldest job** (the best health signal: depth alone doesn't say how late you are), processing time, success/failure/retry rates, DLQ size, worker utilisation. Alert on age and DLQ growth.
- **Scaling**: autoscale workers on queue depth or age; mind downstream limits, since 500 workers can DDoS your own database. Cap concurrency per job type.
- **Priorities and fairness**: separate queues for urgent vs bulk (a bulkhead; see [Bulkhead Pattern](/chapters/bulkhead-pattern)) so a 1M-row import can't delay password-reset emails. Per-tenant limits avoid noisy neighbours.
- **Ordering**: standard queues don't guarantee order. If order matters per entity, partition by key (Kafka partitions, SQS FIFO message groups). See [Message Ordering](/chapters/message-ordering).
- **Long jobs**: heartbeat/extend the visibility timeout, or chunk the work into many small jobs with checkpoints, so a crash doesn't restart a 2-hour job from scratch.
- **Scheduled / delayed jobs**: cron-like triggers must run on **exactly one** node (leader election or a lock; see [Distributed Locking](/chapters/distributed-locking)), otherwise every instance fires it. Prefer a scheduler that persists schedules.
- **Deploy safety**: job payloads outlive code versions. Keep handlers backward compatible with in-flight jobs; version payloads.
- **Cancellation and timeouts**: each job needs a maximum runtime, otherwise a stuck job holds a worker slot forever.

## Real-world examples

- **Shopify** uses Resque/Sidekiq-style job queues for webhooks, emails and order processing so storefront requests stay fast.
- **GitHub** (Sidekiq/Resque historically) moves webhook deliveries, notifications, and git post-receive work to background workers.
- **Stripe** delivers webhooks asynchronously with retries over days using exponential backoff.
- **YouTube / Instagram**: upload returns quickly; transcoding and thumbnails run as pipelines of background jobs.
- **Uber** and Airbnb use workflow engines (Cadence/Temporal lineage) for multi-step processes with durable state and retries.
- **AWS SQS + Lambda**: a managed queue triggers functions, with DLQs and visibility timeouts configured per queue.

## Trade-offs

| Benefit | Cost |
|---------|------|
| Fast responses, smooth bursts | Eventual consistency: "done" is not immediate |
| Failure isolation and retries | Duplicate execution; idempotency required |
| Independent scaling of workers | More infrastructure to deploy, monitor and secure |
| Natural place for rate-limited calls | Harder debugging: a request becomes distributed across components, so propagate correlation IDs (see [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing)) |
| Decoupled teams and services | Ordering and exactly-once expectations are easy to get wrong |

Rule of thumb: if the user needs the result to continue, keep it synchronous (with timeouts); if they only need to know it was accepted, make it async.

## Common pitfalls

- **Non-idempotent handlers** leading to double emails, double charges.
- **Enqueue-after-commit without outbox**: lost jobs on crash.
- **Enqueue-before-commit**: the worker runs before the row is visible and fails with "not found".
- **Infinite retries** on permanent errors; no DLQ; nobody alerted.
- **Unbounded concurrency** that hammers the database or a third-party rate limit.
- **Giant payloads** in the queue (message size limits: SQS 256 KB; store blobs elsewhere and pass references).
- **Shared queue for everything**, so bulk work blocks urgent work.
- **Treating in-memory timers/`setTimeout` as a job system**: lost at every deploy.
- **No visibility**: queue depth grows for days unnoticed.
- **Ignoring shutdown**: SIGKILL mid-job with no ack path leaves partial side effects.

## Interview questions

### Q: When would you make something asynchronous?

When the user does not need the result to proceed and the work is slow, failure-prone, bursty, or CPU-heavy: emails, media processing, webhooks, reports, fan-out. Keep it synchronous when the response depends on the outcome, such as validation or authorising a payment the UI must show.

### Q: How do you make sure a job is not lost between saving to the DB and enqueuing?

That's the dual-write problem. Use a transactional outbox: write the job record in the same DB transaction as the business data, and have a relay publish it (at-least-once). Or use a queue stored in the same database, or CDC from the write-ahead log.

### Q: Your queue delivers at-least-once. How do you avoid sending two emails?

Make the handler idempotent: store a processed-job (or email-sent) record keyed by the job/event ID in the same transaction as the side effect, or use the provider's idempotency key. Exactly-once delivery is not realistic; effectively-once = at-least-once + idempotency.

### Q: What is a visibility timeout?

When a consumer receives a message, the broker hides it for N seconds. If the consumer acks, it's deleted; if not, the message reappears and is redelivered. Set it above typical processing time, and extend it for long jobs, otherwise another worker picks up a job that is still running.

### Q: How do you handle a poison message?

Limit attempts, with backoff, then move it to a dead-letter queue with the error and metadata. Alert on DLQ depth, investigate, fix, and replay. Never let it block the queue: for FIFO/partitioned streams, skip and park it so later messages proceed.

### Q: A user uploads a video. Design the flow.

Upload to object storage via a pre-signed URL, create a DB record, enqueue a "transcode" job (via outbox). Workers pull the job, transcode into several renditions, write outputs and update status. The client gets `202` plus a status URL, or a push when ready. Retries with backoff, DLQ, idempotent writes keyed by video+rendition, autoscale on queue age.

### Q: Which metric best tells you the worker fleet is healthy?

Age of the oldest message (queue latency), plus DLQ count and failure rate. Depth alone is ambiguous; ten thousand tiny jobs may be fine while ten stuck large ones are not.

### Q: Database queue vs Redis vs Kafka?

DB queue: transactional enqueue, simple, limited throughput (thousands per second). Redis (BullMQ): fast, good features, durability depends on config. Kafka: very high throughput, replay and many consumers, but not designed for per-job retry/delay semantics. Choose by volume, durability needs, and operational burden.

## Further reading

- Gregor Hohpe and Bobby Woolf, *Enterprise Integration Patterns* (Competing Consumers, Dead Letter Channel).
- Microsoft Azure Architecture Center, "Asynchronous Request-Reply pattern" and "Queue-Based Load Leveling pattern".
- AWS Builders' Library, "Avoiding insurmountable queue backlogs".
- Chris Richardson, "Transactional outbox" at microservices.io.
- BullMQ and pg-boss documentation (Node.js job queues).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (messaging and stream processing).

## Hands-on practice

Build a tiny in-process job queue with retries and a dead-letter list, behind an HTTP endpoint that answers `202 Accepted` immediately and exposes a status URL. This exercises the chapter's core idea: move slow work off the request path, and make the worker safe against failure and duplicate delivery.

### Setup

```bash
mkdir async-lab && cd async-lab && npm init -y
node --version   # 24.x
```

Create `server.js` using only `node:http` and `node:crypto`. No Redis is needed: keep jobs in a `Map` and a plain array.

### Steps

1. Add `POST /reports` that creates a job `{id, status: "queued", attempts: 0}`, pushes the id on a queue and returns `202` with `Location: /reports/<id>`.
2. Add `GET /reports/:id` returning the job status (`queued`, `running`, `done`, `failed`).
3. Write a worker loop with concurrency 2. The fake work is `await sleep(500)` and fails randomly 30% of the time.
4. On failure, retry with exponential backoff and jitter (`delay = base * 2 ** attempts * random`), up to 4 attempts, then move the job to a `deadLetters` array.
5. Make the handler idempotent: accept an `Idempotency-Key` header and return the existing job instead of creating a second one.
6. Fire 50 requests with a bash loop or `node:test` plus `fetch`, then poll until every job is `done` or dead-lettered.
7. Print per-job attempt counts, so you can see retries happening.

### Done when

- [ ] `POST /reports` returns in under 20 ms even though the work takes 500 ms.
- [ ] Sending the same `Idempotency-Key` twice creates exactly one job.
- [ ] Failed jobs are retried with growing delays, and a job that exhausts its attempts appears in the dead-letter list.
- [ ] No job is processed by two workers at the same time.

### Stretch

- Persist the queue to a JSON file so jobs survive a restart, and note which delivery guarantee you now have.
- Add a `/metrics` endpoint with queue depth and oldest-job age.
