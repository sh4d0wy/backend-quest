---
title: Serverless (AWS Lambda)
slug: serverless
category: backend-architecture
order: 12
must: false
xp: 10
summary: Running code as short-lived, event-triggered functions on managed infrastructure that scales to zero, with Lambda as the reference, and the cold-start, state and cost trade-offs that follow.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Serverless** means you ship functions or containers and the platform handles servers, scaling and patching. You pay per use (requests and execution time) rather than for idle capacity, and it can **scale to zero**. Servers still exist; you just do not manage them.
- **AWS Lambda** is the reference model: a function is triggered by an event (HTTP request via API Gateway, queue message, S3 upload, schedule), runs in a managed **execution environment** (microVM), and returns. One environment handles **one request at a time**; concurrency is achieved by running many environments in parallel.
- Defining properties: **event-driven**, **stateless** (local memory and disk may vanish at any time), **short-lived** (Lambda max timeout is 15 minutes), **automatically scaled**, and **billed per invocation and per GB-second**.
- Main costs: **cold starts**, limits (timeout, memory, payload), **no long-lived connections** by default (hence database connection storms), harder local testing and observability, vendor coupling, and cost that can exceed always-on servers at steady high load.
- Good fit: spiky or unpredictable traffic, event processing, glue code, cron, low-traffic APIs. Poor fit: steady high-throughput services, long-running jobs, low-latency-critical paths that cannot tolerate cold starts, stateful or connection-heavy workloads.

## Serverless model

"Serverless" covers a family: **FaaS** (Functions as a Service: Lambda, Google Cloud Functions, Azure Functions, Cloudflare Workers) and **managed backend services** that share the pay-per-use, no-ops traits (DynamoDB, SQS, S3, Aurora Serverless, Fargate). A serverless architecture typically glues FaaS to these managed services.

Compared with other compute models:

| | VM / bare server | Container on orchestrator | Serverless function |
|---|---|---|---|
| You manage | OS, runtime, scaling | Images, cluster, scaling policy | Code and configuration |
| Scale to zero | No | Possible with tooling | Native |
| Billing | Per hour provisioned | Per resource provisioned | Per request and duration |
| Startup | Minutes | Seconds | Milliseconds to seconds (cold start) |
| Max run time | Unlimited | Unlimited | Bounded (Lambda 15 min) |
| State | Local disk and memory | Same | Ephemeral, assume none |

## How Lambda works

```mermaid
flowchart LR
    subgraph Sources["Event sources"]
        APIGW["API Gateway / Function URL"]
        SQS["SQS queue"]
        S3["S3 event"]
        EB["EventBridge schedule"]
    end
    Sources --> SVC["Lambda service: routing and scaling"]
    SVC --> E1["Execution environment 1 (warm)"]
    SVC --> E2["Execution environment 2 (warm)"]
    SVC --> E3["New environment (cold start)"]
    E1 --> DDB[("DynamoDB")]
    E2 --> RDS[("RDS via RDS Proxy")]
    E3 --> OUT["Other AWS services"]
```

A Node.js Lambda is just an exported handler:

```js
// index.mjs
export const handler = async (event, context) => {
  const body = JSON.parse(event.body ?? '{}');
  // ... business logic ...
  return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true }) };
};
```

**Invocation types**:

- **Synchronous** (API Gateway, function URL, SDK `RequestResponse`): the caller waits; errors go back to the caller, which decides whether to retry.
- **Asynchronous** (S3, SNS, EventBridge, SDK `Event`): Lambda queues the event and retries on failure (two retries by default), with optional **dead-letter queue** or on-failure destination.
- **Poll-based event source mappings** (SQS, Kinesis, DynamoDB Streams): Lambda polls and invokes your function with a batch. On failure, a batch is retried, so partial batch failure reporting (`batchItemFailures`) matters, and a poison message belongs in a [dead letter queue](/chapters/dead-letter-queue).

## Execution environment lifecycle and cold starts

```mermaid
sequenceDiagram
    participant R as Request
    participant L as Lambda service
    participant E as Execution environment
    R->>L: invoke (no idle environment)
    L->>E: Init: download code, start runtime, run top-level code
    Note over E: Cold start = Init time
    L->>E: Invoke handler
    E-->>R: response
    R->>L: next invoke soon after
    L->>E: reuse the same environment: only Invoke, no Init
    E-->>R: response (warm)
    Note over E: idle too long, environment is frozen then reclaimed
```

A **cold start** happens when no idle environment exists: Lambda creates one, loads your code and dependencies, starts the runtime and runs code outside the handler. This adds latency, typically from under a hundred milliseconds up to a couple of seconds for Node.js, more with heavy bundles, VPC-bound setups in the past (greatly improved) and JVM or .NET runtimes. Subsequent calls reuse the **warm** environment. After an invocation the environment is frozen, and it may be reused later or discarded without notice.

Mitigations:

- **Small bundles**: bundle and tree-shake with esbuild, avoid importing the whole AWS SDK v2; use modular SDK v3 clients; fewer dependencies.
- **Do expensive setup outside the handler** so warm invocations reuse it (clients, config, connections).
- **Provisioned concurrency**: pre-initialised environments kept warm, at a price. Good for latency-critical endpoints with predictable load.
- **SnapStart** (originally Java, now also offered for other runtimes) restores from a snapshot of an initialised environment to cut startup.
- **Lazy-load** rarely used modules, choose fast runtimes, and give more memory (CPU scales with memory in Lambda, so a bigger setting can lower both duration and cost).
- Avoid trick "warmers" that ping functions: they only keep a few environments warm and do not help under bursts.

```js
// Reuse across warm invocations: create clients once, outside the handler
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));   // runs once per environment

export const handler = async (event) => {
  const { Item } = await ddb.send(new GetCommand({ TableName: process.env.TABLE, Key: { id: event.pathParameters.id } }));
  return { statusCode: Item ? 200 : 404, body: JSON.stringify(Item ?? {}) };
};
```

Global state is a cache, not a store: it is per environment, not shared between concurrent environments, and can disappear. Never keep per-user data in a module variable and assume it is there next time, or, worse, leak one user's data to another request that reuses the environment.

## Scaling and concurrency

Each concurrent request needs its own environment. **Concurrency** is roughly `requests per second x average duration in seconds`: 100 RPS at 200 ms is about 20 concurrent environments. Limits:

- **Account regional concurrency** (default 1000, can be raised): a runaway function can starve others in the account, so set **reserved concurrency** per function to guarantee or cap capacity.
- **Burst scaling rate** limits how fast new environments are added.
- **Throttling** returns 429 to synchronous callers; async and queue sources retry.

**Concurrency is a double-edged sword for downstreams.** Lambda can scale faster than a relational database can accept connections. Thousands of environments each opening a connection overwhelm PostgreSQL's connection limit (see [connection pooling](/chapters/connection-pooling)). Solutions: **RDS Proxy** or pgBouncer, reserved concurrency to cap the fan-out, DynamoDB or HTTP-based data APIs that do not need connections, and one connection per environment with a small pool max of 1.

## Designing serverless applications

- **Stateless by construction**: state goes to DynamoDB, S3, Redis or RDS.
- **Event-driven glue**: functions react to events and chain through queues and topics ([event-driven architecture](/chapters/event-driven-architecture), [pub/sub](/chapters/pub-sub-pattern)). Put an SQS queue between producer and function to buffer spikes, control concurrency and get retries and a DLQ. This is [load levelling](/chapters/backpressure) in practice.
- **Idempotent handlers**: every Lambda trigger is at-least-once (queues, async retries, even API clients retrying). Duplicate invocations are normal. See [idempotency](/chapters/idempotency) and [idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers). AWS Lambda Powertools provides an idempotency utility backed by DynamoDB.
- **Orchestration of multi-step flows**: use **AWS Step Functions** (state machines with retries, waits, parallel branches and compensation) rather than functions calling functions synchronously, which doubles billing while the caller waits and couples failure. This is the managed form of a [saga](/chapters/saga-pattern).
- **Timeouts**: set the function timeout below the upstream timeout (API Gateway's integration timeout is 29 seconds by default) and use `context.getRemainingTimeInMillis()` to stop gracefully.
- **Single-purpose vs monolithic function** ("Lambdalith"): one function per route gives fine-grained permissions and scaling but more cold starts and deployment units; one function serving a whole API through a router is simpler to build and keeps more environments warm. Both are valid, pick by team and traffic shape.
- **Infrastructure as code**: define functions, permissions and triggers in AWS SAM, CDK, Serverless Framework or Terraform ([infrastructure as code](/chapters/infrastructure-as-code)). Apply least-privilege IAM per function.
- **Observability**: structured logs to CloudWatch, distributed tracing with X-Ray or OpenTelemetry, and metrics for errors, duration, throttles and iterator age (queue lag). See [logging, metrics, tracing](/chapters/logging-metrics-tracing).

## Cost model

Lambda charges per request plus per GB-second of duration (rounded to the millisecond), with a free tier. Cost falls to zero when idle. But at **steady high utilisation**, always-on containers or VMs are cheaper per unit of work, since you pay a premium for elasticity. A rough way to reason: compute `monthly requests x duration x memory` and compare with the cost of the smallest fleet that would serve peak load. Also count the surrounding bill: API Gateway per-request charges, data transfer, CloudWatch log ingestion, NAT gateways for VPC functions, and provisioned concurrency.

## Real-world examples

- **Image and video processing on upload**: S3 triggers a Lambda that generates thumbnails. Bursty, event-driven, no servers idle between uploads.
- **Scheduled jobs and glue**: EventBridge cron invoking a Lambda for reports or cleanup replaces a dedicated cron box.
- **Webhook receivers**: unpredictable spikes; a function validates and enqueues to SQS for processing ([webhooks](/chapters/webhooks)).
- **Event pipelines**: Netflix has described using AWS Lambda for media-encoding and file-validation workflows, and iRobot and Coca-Cola vending use Lambda-backed IoT backends in AWS case studies.
- **Amazon Prime Video** moved one monitoring service from a Step Functions plus Lambda design to a single process application in 2023, cutting infrastructure cost by about 90 percent. The lesson: serverless orchestration charges per state transition, and a high-volume, tightly coupled pipeline can be cheaper as a monolith. It is a reminder to match the model to the workload, not a verdict against serverless.
- **Edge functions** (Cloudflare Workers, Lambda@Edge) run code near users for redirects, auth and personalisation, with V8 isolates giving very fast starts.

## Trade-offs

| Benefit | Cost |
|---|---|
| No server management, patching or capacity planning | Less control over the runtime, network and performance |
| Scales automatically and to zero; pay for use | Cold starts add tail latency; cost can exceed servers at steady load |
| Fast to ship small event-driven features | Hard limits: timeout, memory, payload size, ephemeral disk |
| Built-in integration with managed services and events | Vendor lock-in (event shapes, IAM, tooling); portability costs |
| Fine-grained isolation and permissions per function | Many small units to deploy, trace and debug |
| Natural fit for event-driven design | Local reproduction of the cloud is imperfect; integration tests need real or emulated services |
| High availability across zones by default | Downstream limits (database connections) hit before Lambda does |

## Common pitfalls

1. **Database connection exhaustion.** Hundreds of environments, each with a pool. Use RDS Proxy, cap concurrency, keep pools to size 1.
2. **Doing initialisation inside the handler**, paying client creation on every call; or conversely, global mutable state that leaks across requests.
3. **Non-idempotent handlers** with at-least-once triggers causing double charges or duplicate emails.
4. **Function chains calling each other synchronously**, paying twice and compounding timeouts. Use queues or Step Functions.
5. **Unbounded retries and recursion**: a function triggering itself (an S3 write that triggers the same function) can run away and generate a large bill. Use separate buckets or prefixes, and set budgets and alarms.
6. **Ignoring timeouts and memory settings.** Defaults can be too low; more memory gives more CPU and can lower cost. Use power-tuning tools to measure.
7. **Over-privileged IAM roles** shared by all functions.
8. **Fat deployment packages** inflating cold starts.
9. **Assuming local disk or memory persists.** `/tmp` is ephemeral and per environment.
10. **Choosing serverless for a steady, heavy, latency-critical service** because it is fashionable, then fighting cold starts and costs.

## Interview questions

### Q: What is serverless and what does it really mean?

A model where the cloud provider runs and scales the infrastructure and you deploy code, paying only for actual usage. Servers exist but are abstracted away. Characteristics: event-driven invocation, automatic scaling including to zero, statelessness, and per-request billing. FaaS such as Lambda is the compute part; managed services like DynamoDB, SQS and S3 are its building blocks.

### Q: What is a cold start and how do you reduce it?

The extra latency when Lambda must create a new execution environment (download code, start the runtime, run initialisation) because none is idle. Reduce it by shrinking and bundling code, minimising imports and initialisation, using a faster runtime, increasing memory (more CPU), using provisioned concurrency for predictable latency-sensitive paths or SnapStart where supported. Reuse expensive objects across invocations by creating them outside the handler.

### Q: How does Lambda scale, and what can go wrong?

Lambda runs one request per environment and adds environments as concurrent requests grow, up to account and function concurrency limits and burst rates. Problems: throttling at limits, one function starving others (use reserved concurrency), and overwhelming downstreams such as a relational database with connection storms (use RDS Proxy and concurrency caps, or put a queue in front).

### Q: How do you handle duplicates and retries in Lambda?

Assume at-least-once delivery. Make handlers idempotent with an idempotency key stored in DynamoDB using a conditional write, check it before side effects, and return the saved result on repeats. For queue sources report partial batch failures, and configure DLQs or on-failure destinations for messages that keep failing.

### Q: When would you choose containers or VMs over Lambda?

Steady high-throughput workloads where per-request pricing exceeds provisioned cost, long-running tasks beyond 15 minutes, workloads needing persistent connections or in-memory state (WebSockets at scale, heavy caches), strict low-latency requirements without cold-start tolerance, specialised hardware or runtimes, and when portability across clouds matters.

### Q: How do you build a multi-step workflow with Lambda?

Use Step Functions for orchestration: each state invokes a function or service, with built-in retries, error handling, timeouts, parallelism and wait states, and a visible execution history. Avoid having a Lambda synchronously invoke another and wait. For decoupled flows, chain through SQS, SNS or EventBridge.

### Q: Is serverless always cheaper?

No. It is cheapest for spiky, low-to-moderate or unpredictable traffic because you never pay for idle. At constant high utilisation a right-sized container or VM fleet is cheaper per request. Account for ancillary costs: API Gateway, logging, NAT, data transfer, orchestration state transitions. Prime Video's 2023 monitoring-service rewrite is a well-known example where a monolithic process was far cheaper than a Step Functions based design.

## Further reading

- AWS Lambda Developer Guide: "Understanding the Lambda execution environment lifecycle", "Lambda function scaling" and "Best practices for working with AWS Lambda functions".
- AWS Compute Blog, "Operating Lambda" series (Julian Wood).
- Martin Fowler / Mike Roberts, "Serverless Architectures" (martinfowler.com, 2018).
- Prime Video Tech, "Scaling up the Prime Video audio/video monitoring service and reducing costs by 90%" (2023).
- Powertools for AWS Lambda (Node.js): idempotency, logger, tracer and metrics utilities.
- Jeremy Daly, "Serverless" newsletter and articles on Lambda and database connections.

## Hands-on practice

Simulate the Lambda execution model locally: write a handler, drive it with a minimal event runner, and observe cold-start versus warm behavior, plus why module-scope state and connections matter.

### Setup

```bash
mkdir lambda-lab && cd lambda-lab && node --version   # Node.js 24
touch handler.mjs runner.mjs
```

No AWS account is needed.

### Steps

1. In `handler.mjs`, write the module-scope init: log "cold start", record `const initAt = Date.now()`, and simulate an expensive init (`await new Promise(r => setTimeout(r, 300))` using top-level await). Export `handler(event, context)` that returns `{ statusCode: 200, body }` including an invocation counter held in module scope.
2. In `runner.mjs`, emulate an execution environment: `import()` the handler once and call it sequentially 5 times, timing each call.
3. Emulate scale-out: spawn 3 concurrent environments by importing with a cache-busting query (`import('./handler.mjs?env=' + i)`) and send overlapping events. Count cold starts.
4. Emulate a frozen idle environment: wait past a fake idle timeout, drop the module reference and import again to show a new cold start.
5. Show a bug: store per-request data (such as the user ID) in a module-scope variable, send two overlapping events, and watch it leak between requests. Fix by keeping it in locals.
6. Add an idempotency guard: a handler fed the same `event.id` twice (simulating an at-least-once retry) must only perform its side effect once.

### Done when

- [ ] Cold start cost shows up once per environment, and warm calls are fast.
- [ ] Three parallel environments produce three cold starts.
- [ ] The leak from step 5 is reproduced, then fixed.
- [ ] A duplicate `event.id` produces a single side effect.

### Stretch

- Move the expensive init lazily behind the first request and compare p99 with eager init.
