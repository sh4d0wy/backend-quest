---
title: Logging, Metrics & Tracing
slug: logging-metrics-tracing
category: devops-observability
order: 1
must: true
xp: 20
summary: The three pillars of observability, what each one answers, and how to wire them together so a production incident can be debugged from the outside.
readingMinutes: 22
exercises: []
---

## TL;DR

- **Observability** is the ability to understand what a system is doing internally from the data it emits. Monitoring tells you *that* something is wrong; observability helps you ask *why*, including questions you did not anticipate.
- The three classic signals: **logs** (discrete events with context), **metrics** (numeric time series, cheap to store and alert on), **traces** (the path of one request across services with timing per hop).
- Use each for what it is good at: metrics to **detect** (dashboards, alerts), traces to **localize** (which service or call is slow), logs to **explain** (the exact error and its context).
- Glue them together with a **correlation ID** (the trace ID): put it in every log line so one click goes from a slow trace to its logs.
- The big failure modes are cost and cardinality: unbounded metric labels (user IDs) can blow up your metrics backend, and verbose logs can cost more than the servers that produce them.

## Why observability

A monolith on one box can be debugged by `ssh` and `tail -f`. A request in a distributed system touches a gateway, three services, a cache, a queue and two databases, running on dozens of ephemeral containers. When a customer says "checkout is slow", no single machine has the answer. You need data that is emitted *by default*, aggregated centrally, and queryable after the fact, because the pod that misbehaved may no longer exist.

A useful framing is **known unknowns vs unknown unknowns**. Dashboards and alerts cover failure modes you predicted (disk full, error rate high). Observability is about having enough high-quality, high-detail data to investigate failures you did not predict.

## The three pillars at a glance

| Signal | What it is | Cardinality / cost | Best question it answers |
|--------|------------|--------------------|--------------------------|
| **Logs** | Timestamped records of discrete events | High volume; cost grows with traffic | "What exactly happened to *this* request / what was the error?" |
| **Metrics** | Aggregated numbers over time (counters, gauges, histograms) | Cost grows with number of distinct label combinations, *not* traffic | "Is the system healthy? Is it getting worse?" |
| **Traces** | A tree of timed **spans** for one request across services | Usually **sampled**; cost grows with traffic times sampling rate | "Where did the time go? Which dependency failed?" |

```mermaid
flowchart LR
    A["Alert fires: p99 latency high (METRIC)"] --> B["Open a slow trace for that endpoint (TRACE)"]
    B --> C["One span, the inventory DB call, takes 2.1 s"]
    C --> D["Jump to logs with the same trace_id (LOGS)"]
    D --> E["Log: lock wait timeout on table stock"]
```

*Figure: a typical debugging workflow moves from metrics to traces to logs, narrowing from "something is wrong" to "this is the cause".*

## Logs

A log is an immutable, timestamped record of an event. The quality of your logs depends almost entirely on whether they are **structured**.

### Structured logging

Unstructured: `User 42 failed to pay 19.99 USD: card declined`. To query it you need regexes. Structured logging emits one JSON object per line, so the log platform can index fields:

```json
{"ts":"2026-03-01T10:15:32.114Z","level":"warn","service":"payments","msg":"payment declined","user_id":42,"amount":19.99,"currency":"USD","reason":"card_declined","trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","request_id":"req_8f3a"}
```

Now `reason="card_declined" AND service="payments"` is a query, not a grep. In Node.js, use a fast JSON logger such as **pino** (or winston) rather than `console.log`:

```js
const pino = require('pino');
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: ['req.headers.authorization', '*.password', '*.card_number'],
});

app.use((req, res, next) => {
  req.log = logger.child({ request_id: req.id, trace_id: req.traceId });
  next();
});

req.log.warn({ user_id: 42, reason: 'card_declined' }, 'payment declined');
```

Key habits:

- **Log levels** carry meaning: `error` (something failed and needs attention), `warn` (unexpected but handled), `info` (business-significant events, such as order placed), `debug` (developer detail, off in production by default). If everything is `error`, nothing is.
- **Log to stdout/stderr**, not to files inside the container (twelve-factor). The platform (Docker, Kubernetes) collects the stream and a shipper (Fluent Bit, Vector, Filebeat) forwards it to storage.
- **Never log secrets or PII**: tokens, passwords, full card numbers, and, depending on regulation, emails or IPs. Use redaction at the logger level, since reviewers will miss one.
- **Log once, at the boundary.** Catching an error, logging it and re-throwing it produces the same failure five times in five layers. Log where you *handle* the error.
- **Include context, not narration.** `"processing"` is useless; `"charge created"` with `order_id`, `amount` and `provider_ref` is useful.

### Log pipeline

```mermaid
flowchart LR
    S1["Service A (stdout JSON)"] --> AG["Node agent: Fluent Bit / Vector"]
    S2["Service B (stdout JSON)"] --> AG
    AG --> Q["Buffer / queue (Kafka)"]
    Q --> ST["Log store: Elasticsearch / Loki / ClickHouse"]
    ST --> UI["Search UI and alerts"]
```

*Figure: logs flow from container stdout to an agent, an optional buffer that absorbs spikes, a store, and a query UI.*

The buffer matters: during an incident log volume spikes exactly when you need the pipeline most. Also decide retention up front (for instance 7 days hot, 30 days cold, 1 year archived for audit logs).

## Metrics

A metric is a number sampled over time, identified by a name and a set of **labels** (dimensions). Because metrics are pre-aggregated, they are cheap to store for months and fast to query, which makes them the right input for dashboards and alerts.

### Metric types (Prometheus vocabulary)

- **Counter**: only goes up (resets on restart). `http_requests_total`. You almost always query its *rate*: `rate(http_requests_total[5m])`.
- **Gauge**: goes up and down. `queue_depth`, `memory_bytes`, `in_flight_requests`.
- **Histogram**: counts observations into buckets (`le="0.1"`, `le="0.5"`, ...), so you can compute **percentiles** server side with `histogram_quantile`. Latency should be a histogram, never an average. See [latency percentiles](/chapters/latency-percentiles) for why p99 matters more than the mean.
- **Summary**: client-side computed quantiles; cannot be aggregated across instances, so prefer histograms.

```js
const client = require('prom-client');
client.collectDefaultMetrics(); // event loop lag, heap, GC, CPU

const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP latency',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
});

app.use((req, res, next) => {
  const end = httpDuration.startTimer();
  res.on('finish', () => {
    // req.route.path is the template ("/users/:id"), NOT the raw URL
    end({ method: req.method, route: req.route?.path ?? 'unmatched', status: res.statusCode });
  });
  next();
});

app.get('/metrics', async (_req, res) => {
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});
```

Prometheus **pulls** (scrapes) `/metrics` on an interval, typically every 15 s. Pull makes it easy to detect dead targets (a failed scrape is a signal in itself). Short-lived batch jobs use a push gateway instead.

### What to measure: RED and USE

Two checklists cover most needs:

- **RED** (for request-driven services): **R**ate (requests/s), **E**rrors (failed requests/s or ratio), **D**uration (latency distribution).
- **USE** (for resources: CPU, disk, connection pools): **U**tilization, **S**aturation (queue length, waiting), **E**rrors.

Google's SRE book adds the **four golden signals**: latency, traffic, errors and saturation. Notice they are the same ideas. Add business metrics too (orders per minute): a system can be technically healthy while checkout silently stops producing revenue.

### Cardinality: the metric killer

Every unique combination of label values is a separate time series. `route` with 50 values times `status` with 5 values times `method` with 4 values is 1000 series: fine. Add `user_id` with a million values and you have a billion series, which will take down Prometheus or give you a very large bill with a hosted vendor. Rules:

- Labels must be **bounded** and low-cardinality: route templates, status classes, region, version.
- Never use user IDs, emails, raw URLs, trace IDs or error message text as labels. Those belong in logs and traces.
- Use `status_class="5xx"` rather than 40 distinct codes if you only alert on classes.

## Traces

A **distributed trace** follows one request across process boundaries. It is a tree of **spans**: each span has a name, start time, duration, status, attributes (key-value metadata) and a parent span ID. All spans of one request share a **trace ID**.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant G as API Gateway
    participant O as Order Service
    participant I as Inventory Service
    participant P as Payment Service
    C->>G: POST /orders (trace starts, trace_id = T)
    G->>O: traceparent: 00-T-spanG-01
    O->>I: reserve stock (child span)
    I-->>O: ok (40 ms)
    O->>P: charge card (child span)
    P-->>O: ok (850 ms)
    O-->>G: 201
    G-->>C: 201
```

*Figure: the trace context travels in a header on every hop, so each service attaches its spans to the same trace; here the payment call dominates total latency.*

### Context propagation

The hard part of tracing is **context propagation**: every service must read the incoming trace context and pass it on to every outgoing call (HTTP headers, gRPC metadata, message headers on a queue). The standard is the W3C **Trace Context** header:

```http
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             ver  trace-id (16 bytes)            parent span-id   flags (01 = sampled)
```

If one service in the middle drops the header (an old proxy, a hand-rolled HTTP client, a queue consumer that does not extract the headers), the trace breaks into disconnected fragments. In Node.js, libraries like OpenTelemetry's auto-instrumentation patch `http`, `express`, `pg`, `ioredis` and others, and use `AsyncLocalStorage` internally to carry the current span through async calls.

### OpenTelemetry

**OpenTelemetry (OTel)** is the vendor-neutral CNCF standard for generating and exporting telemetry (traces, metrics and logs): APIs/SDKs for each language, a wire protocol (**OTLP**), and the **Collector**, an agent/gateway that receives, batches, filters and forwards data to any backend (Jaeger, Tempo, Datadog, Honeycomb, ...). Instrumenting with OTel avoids vendor lock-in: swap the backend by changing Collector config, not application code.

```js
// tracing.js: load BEFORE the app: node --require ./tracing.js server.js
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');

new NodeSDK({
  serviceName: 'order-service',
  traceExporter: new OTLPTraceExporter({ url: 'http://otel-collector:4318/v1/traces' }),
  instrumentations: [getNodeAutoInstrumentations()],
}).start();
```

Manual spans cover business operations auto-instrumentation cannot see:

```js
const { trace, SpanStatusCode } = require('@opentelemetry/api');
const tracer = trace.getTracer('order-service');

async function priceCart(cart) {
  return tracer.startActiveSpan('priceCart', async (span) => {
    try {
      span.setAttribute('cart.items', cart.items.length);
      return await compute(cart);
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}
```

### Sampling

Tracing every request at high traffic is expensive. Strategies:

- **Head-based sampling**: decide at the start (for instance keep 1%). Cheap and simple, but the decision is made before you know the request will be slow or fail, so rare interesting traces are mostly dropped.
- **Tail-based sampling**: the Collector buffers whole traces and keeps those that were errors or slow, plus a random baseline. Much better signal, but it needs all spans of a trace to reach the same Collector instance and uses memory.
- **Always sample errors**, whatever else you choose.

## Tying the pillars together

The single most valuable practice is **putting the trace ID in every log line** (the pino snippet above does it through a child logger). Then:

- from a trace, search logs by `trace_id` to see everything every service logged for that request;
- from a log line, jump to the trace waterfall;
- attach **exemplars** to histogram buckets (a sample trace ID per bucket), so a latency spike on a dashboard links straight to a representative slow trace.

Also return a **request ID** (or the trace ID) to the client in a response header, so a support ticket that says "failed at 10:15, request id X" is directly searchable.

## Real-world examples

- **Google Dapper** (2010 paper) introduced low-overhead, sampled distributed tracing at Google scale and inspired Zipkin (Twitter) and Jaeger (Uber).
- **Prometheus + Grafana** is the de facto open-source metrics stack, especially on Kubernetes; Prometheus came out of SoundCloud and was inspired by Google's Borgmon.
- **ELK / EFK** (Elasticsearch, Logstash or Fluentd, Kibana) is the classic log stack; **Loki** is a cheaper alternative that indexes only labels and stores raw log chunks in object storage.
- **Honeycomb** popularized "wide events": one structured event per request with dozens of fields, queried interactively, which blurs the line between logs and traces.
- Incident post-mortems at large companies frequently cite missing or uncorrelated telemetry as the reason that detection or diagnosis took hours.

## Trade-offs

| Decision | Upside | Downside |
|----------|--------|----------|
| Verbose logging | Rich debugging detail | Storage and ingest cost, slower services, noise, privacy risk |
| High-cardinality labels | Fine-grained slicing | Metrics backend memory blow-up and cost |
| 100% trace sampling | Complete picture | Cost and overhead; rarely needed |
| Head vs tail sampling | Head: simple, cheap. Tail: keeps the interesting traces | Tail needs buffering and routing complexity |
| Self-hosted stack | Control, lower per-GB cost at scale | Operating it is a job in itself |
| Vendor SaaS | Fast to start, integrated UX | Per-GB/host pricing can become a top-3 cloud bill; lock-in unless using OTel |
| Pull vs push metrics | Pull: easy health detection, central config | Push needed for short-lived jobs and some network setups |

## Common pitfalls

- **Logging unstructured strings**, then trying to parse them with regexes in the query layer.
- **Alerting on logs or averages** instead of metrics and percentiles: averages hide the slow tail.
- **Unbounded labels** (user ID, raw path with IDs in it, e.g. `/users/123/orders`) instead of route templates.
- **Broken propagation**: a queue consumer or async job that starts a new trace rather than continuing the producer's context, so traces end at the queue.
- **Logging secrets or PII** and discovering it in an audit.
- **Synchronous log shipping** in the request path: a slow log backend then slows the service. Write to stdout and let an agent ship it.
- **No retention policy** and no sampling, leading to surprise bills.
- **Dashboards nobody looks at**: tie every alert to a runbook and delete dead panels.
- **Not observing the observers**: monitor the telemetry pipeline itself (dropped spans, scrape failures, queue lag).

## Interview questions

### Q: What is the difference between monitoring and observability?

Monitoring checks known failure modes with predefined dashboards and alerts ("CPU above 90%", "error rate above 1%"). Observability is a property of the system: its telemetry is rich enough (high-cardinality, high-detail, correlated) that you can ask new questions during an incident without shipping new code. In practice you need both: monitoring to detect, observability to diagnose.

### Q: Explain the three pillars and when you would use each.

Metrics are cheap aggregated numbers, good for dashboards, trends and alerting. Traces show one request's path and per-hop latency across services, good for finding *where* time or errors come from. Logs are detailed event records, good for finding *why* in the exact context. A good workflow is metric alert, then trace to localize, then logs for the root cause, joined by the trace ID.

### Q: How would you debug "the checkout is slow for some users" in a microservice system?

Start with RED metrics for the checkout endpoint segmented by low-cardinality dimensions (region, app version, status) to see whether the slowness is global or segmented and whether it correlates with a deploy. Pull slow traces (p99, or exemplars) to see which span dominates, say the payment provider call or a DB query. Then open the logs for that trace ID in that service for the error or lock wait. Check saturation metrics (connection pool, CPU throttling, queue depth) for that dependency. Confirm with a hypothesis, fix, and verify the p99 drops.

### Q: What is cardinality and why does it matter for metrics?

Cardinality is the number of distinct time series, which equals the product of distinct values across a metric's labels. Each series costs memory and storage in the TSDB, so unbounded labels such as user ID cause explosions, slow queries and big bills. Keep labels to bounded sets, and put high-cardinality identifiers in logs or trace attributes instead.

### Q: How does distributed tracing work across service boundaries?

The first service creates a trace ID and a root span. When it calls another service it injects the trace context (W3C `traceparent` header, or message headers for queues) with the trace ID and its current span ID. The callee extracts it, creates a child span with that parent, and continues. Spans are exported asynchronously to a collector that assembles them by trace ID. Propagation must be implemented on every hop, otherwise the trace fragments.

### Q: Head-based vs tail-based sampling?

Head-based decides at the root (for instance 1% random), which is cheap and stateless but discards most slow or failed requests, since it cannot know the outcome yet. Tail-based buffers a whole trace in the Collector and decides after it completes, so it can keep all errors and slow traces. The cost is memory and the need to route all spans of a trace to one Collector.

### Q: Why use histograms rather than averages for latency?

Averages hide tail latency: 99 fast requests and one 10 s request average to something that looks fine while 1% of users suffer, and in fan-out systems the tail dominates. Histograms let you compute p50/p95/p99, and, unlike pre-computed summaries, bucket counts can be summed across instances before computing quantiles. Choose bucket boundaries around your SLO threshold.

### Q: What should and should not go into logs?

Do log structured events with identifiers, outcome and timing, at a sensible level, with the trace ID. Do not log secrets, tokens, full card numbers or unnecessary PII; redact at the logger. Do not log in hot loops or log the same error at every layer.

## Further reading

- Google SRE Book, chapter "Monitoring Distributed Systems" (the four golden signals).
- OpenTelemetry documentation: signals, context propagation, Collector.
- Prometheus documentation: metric types and instrumentation best practices (naming, labels).
- Cindy Sridharan, *Distributed Systems Observability* (O'Reilly, free ebook).
- W3C Trace Context specification.
- Related chapters: [SLOs, SLAs & alerting](/chapters/slos-slas-alerting), [latency percentiles](/chapters/latency-percentiles), [health checks](/chapters/health-checks), [service mesh](/chapters/service-mesh).
- Hands-on tooling: [Morgan, Prometheus & Grafana](/chapters/logging-monitoring-tools).

## Hands-on practice

Instrument two small Node.js services so a single request can be followed through logs, metrics and a propagated trace id. You will emit structured JSON logs with a correlation id, expose a Prometheus histogram, and see the metrics in Prometheus. This exercises the chapter's core idea: the three pillars answer different questions and are joined by shared identifiers.

### Setup

```bash
node --version   # v24.x
docker --version
mkdir obs-lab && cd obs-lab && npm init -y && npm i prom-client
```

### Steps

1. Create `gateway.js` (port 3000) and `orders.js` (port 3001) using `node:http`. The gateway calls the orders service with `fetch` and returns the result.
2. In the gateway, read the `traceparent` header or generate one (`00-<32 hex>-<16 hex>-01`). Forward it on the outgoing call. In orders, reuse the same trace id with a new span id.
3. Write a `log(level, msg, fields)` helper printing one JSON line to stdout with `ts`, `level`, `service`, `traceId`, `route`, `status` and `durationMs`. Make orders fail randomly 10% of the time and log the error.
4. Add `prom-client` to both services: an `http_request_duration_seconds` histogram with labels `route` and `status` (never a user or trace id as a label), and expose `/metrics`.
5. Run Prometheus with a `prometheus.yml` that scrapes `host.docker.internal:3000` and `:3001`:

```bash
docker run -p 9090:9090 -v "$PWD/prometheus.yml:/etc/prometheus/prometheus.yml" prom/prometheus
```

6. Generate load with `for i in $(seq 200); do curl -s localhost:3000/order >/dev/null; done`.
7. In Prometheus run `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))` and a 5xx ratio query.
8. Pick one failed request: find its `traceId` in the gateway log, then `grep` the same id in the orders log.

### Done when

- [ ] Both services print one valid JSON object per line, and `jq` can filter by `traceId`.
- [ ] Prometheus shows both targets `UP` and returns a p95 per route.
- [ ] You can follow one failing request across the two logs using only its trace id.
- [ ] No metric label has unbounded cardinality (check `/metrics` for the label set).

### Stretch

- Replace the manual `traceparent` code with the OpenTelemetry Node SDK and send spans to Jaeger (`jaegertracing/all-in-one`).
- Add the trace id as an exemplar on the histogram.
