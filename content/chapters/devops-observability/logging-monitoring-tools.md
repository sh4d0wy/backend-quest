---
title: "Logging & Monitoring Tools: Morgan, Prometheus & Grafana"
slug: logging-monitoring-tools
category: devops-observability
order: 2
must: false
xp: 10
summary: Set up HTTP request logging with Morgan, scrape metrics with Prometheus and turn them into Grafana dashboards and alerts, in one Docker Compose lab.
readingMinutes: 18
exercises: []
---

## TL;DR

- **Morgan** is Express middleware that writes one line per HTTP request (the access log). It does not do application logging; use a logger such as **pino** for that.
- **Prometheus** is a time series database that **pulls** (scrapes) a `/metrics` page from your app on an interval. In Node.js, `prom-client` produces that page.
- **Grafana** stores no metrics itself: it queries Prometheus (and many other sources) to draw dashboards and evaluate alerts.
- Logs answer "what happened to this request", metrics answer "how is the service doing". Join them with a request id and a shared idea of what a route is.
- The theory (the three pillars, structured logging, cardinality, RED) is in [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing). This chapter is about wiring the tools.

## Why log at all

Once a process is deployed you cannot attach a debugger to yesterday's request. Logs are the record you kept: who called what, what the service answered, how long it took and what went wrong. You use them to debug incidents, to answer support tickets ("my payment failed at 10:15"), and for security audits. An application usually writes two kinds:

| Kind | Written by | One line per | Example |
|------|-----------|--------------|---------|
| **Access log** | Middleware (Morgan) | HTTP request | `GET /orders/7 500 46ms` |
| **Application log** | Your code (pino, winston) | Notable event | `order lookup failed, orderId=7` |

## How the pieces fit

```mermaid
flowchart LR
    C["Client"] --> A["Express app: Morgan + pino + prom-client"]
    A -->|"JSON lines on stdout"| L["Docker log driver or log shipper"]
    P["Prometheus"] -->|"scrapes GET /metrics every few seconds"| A
    G["Grafana"] -->|"PromQL queries"| P
    G --> D["Dashboards"]
    G --> N["Alert notifications"]
```

*Figure: logs are pushed out of the app through stdout, while metrics are pulled from it by Prometheus, which Grafana queries.*

Note the direction of the arrows. The app never sends anything to Prometheus or Grafana, so if they are down, requests are unaffected.

## Morgan: HTTP request logging

```js
const morgan = require('morgan');
app.use(morgan('tiny'));
```

That is the whole basic setup. Morgan writes the line when the response finishes (or the connection closes), to `process.stdout` unless you pass a `stream` option.

### Predefined formats

| Format | Contains | Use for |
|--------|----------|---------|
| `dev` | method, URL, colored status, response time, size | Local development |
| `tiny` | method, URL, status, size, response time | Small services, quick checks |
| `short` | `tiny` plus remote address, user and HTTP version | A bit more context |
| `common` | Apache common log format | Tools that already parse Apache logs |
| `combined` | `common` plus referrer and user agent | The classic production access log |

`common` and `combined` record client IP addresses, which count as personal data under rules such as GDPR.

### Custom tokens and a request id

A format is a string of `:token`s, and you can define your own. The most useful one is a **request id**, which ties the access line to every application log line of the same request:

```js
const { randomUUID } = require('node:crypto');

app.use((req, res, next) => {
  req.id = randomUUID();
  res.set('x-request-id', req.id); // the client can quote it in a bug report
  next();
});

morgan.token('id', (req) => req.id);
app.use(morgan(':id :method :url :status :total-time ms'));
```

The id middleware must come **before** Morgan and your routes. If a gateway or load balancer already sends `x-request-id`, reuse it, but validate it first: it is client-controlled text that ends up in your logs (the lab below does this).

`:response-time` stops when the response headers are written; `:total-time` stops when the response has been handed off completely. They differ for large or streamed responses.

### JSON output

Log platforms index JSON fields; they cannot do that with `tiny`. Morgan also accepts a **function** as the format, so build an object and stringify it (see `app.js` in the lab). Do not assemble JSON by hand in a format string: a quote in a URL or user agent produces a broken line.

### Skipping noise

Health checks and metric scrapes can outnumber real traffic. Drop them:

```js
app.use(morgan('tiny', { skip: (req) => req.path === '/health' || req.path === '/metrics' }));
```

Another common policy is `skip: (req, res) => res.statusCode < 400` to keep only failures. Do that only if a metric still counts the successes, otherwise you lose the traffic picture.

### Where Morgan stops and pino takes over

Morgan sees the request and the response, nothing in between. It has no log levels, no error objects and no stack traces. For everything your code wants to say, use a logger:

```js
req.log = logger.child({ requestId: req.id });
// later, inside a handler
req.log.error({ err, orderId }, 'order lookup failed');
```

`pino-http` does both jobs (access line plus a per-request child logger) and is a sensible choice for a new production service. Morgan remains common in existing Express codebases and is the one interviewers tend to name.

## Prometheus: collecting metrics

### Exposing metrics

`prom-client` keeps counters, gauges and histograms in memory and renders them as text on request:

```http
GET /metrics

http_request_duration_seconds_count{method="GET",route="/orders/:id",status="200"} 275
http_request_duration_seconds_count{method="GET",route="/orders/:id",status="500"} 27
```

A histogram exports three families: `_bucket` (cumulative counts per `le` boundary), `_sum` and `_count`. So one histogram gives you request rate, error ratio and latency percentiles; a separate request counter is optional. `collectDefaultMetrics()` adds process metrics such as heap size and event loop lag.

Label with the **route template** (`/orders/:id`), never the raw URL. With Express routers, join `req.baseUrl` and `req.route.path`. Protect `/metrics` in production (internal port or network rule): it reveals your routes and traffic.

### Scraping

Prometheus reads a list of targets from `prometheus.yml` and fetches each on every `scrape_interval`. It adds `job` and `instance` labels, and a metric called `up` that is `0` when the scrape failed. Static targets are fine for a lab; on Kubernetes, service discovery finds pods as they come and go. Every instance must be scraped separately, so do not scrape through a load balancer. If you run Node in cluster mode, each worker has its own counters and needs `AggregatorRegistry`.

### PromQL basics

| Question | Query |
|----------|-------|
| Are targets reachable? | `up` |
| Requests per second by route | `sum by (route) (rate(http_request_duration_seconds_count[1m]))` |
| 5xx error ratio | `(sum(rate(http_request_duration_seconds_count{status=~"5.."}[1m])) or vector(0)) / sum(rate(http_request_duration_seconds_count[1m]))` |
| p95 latency by route | `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))` |

- `{status=~"5.."}` filters series by label with a regular expression.
- `[1m]` is a range of samples. `rate()` turns a counter into a per-second average over it and copes with resets after a restart. Make the range at least four times the scrape interval.
- `sum by (route)` adds up series, keeping only the `route` label. For quantiles you must also keep `le`.
- Order matters: `rate` first, then `sum`. Summing raw counters hides resets.
- `or vector(0)` returns 0 instead of "no data" when there has not been a single 5xx.

## Grafana: dashboards and alerts

Grafana can be clicked together in the UI, but then it exists only in Grafana's own database. **Provisioning** loads it from files you can review and version:

| Folder under `/etc/grafana/provisioning` | Loads |
|------------------------------------------|-------|
| `datasources/` | Where to query (Prometheus URL) |
| `dashboards/` | Which directory holds dashboard JSON files |
| `alerting/` | Alert rules, contact points, policies |

Build the first dashboard around **RED**: one panel each for Rate, Errors and Duration. You can design a panel in the UI and export its JSON into your repository.

An alert rule is a query, a threshold and a **pending period**. The lab's rule fires when the 5xx ratio stays above 5% for one minute; the pending period stops one bad second from paging somebody. A firing rule reaches people only after you configure a **contact point** (email, Slack, PagerDuty), which the lab leaves out.

## The lab: everything with Docker Compose

Create this layout, then run `docker compose up -d`.

```bash
mkdir -p logging-lab/grafana/dashboards logging-lab/grafana/provisioning/{datasources,dashboards,alerting}
cd logging-lab
```

`package.json`

```json
{
  "private": true,
  "dependencies": { "express": "^5.1.0", "morgan": "^1.10.0", "pino": "^10.0.0", "prom-client": "^15.1.0" }
}
```

`app.js`

```js
const { randomUUID } = require('node:crypto');
const express = require('express');
const morgan = require('morgan');
const pino = require('pino');
const client = require('prom-client');

const logger = pino({ base: { service: 'shop-api' } });
const app = express();

// 1. Request id first, so every later line can carry it.
app.use((req, res, next) => {
  const incoming = req.get('x-request-id');
  // Client input: accept only a short, safe token, otherwise make our own.
  req.id = /^[\w-]{1,64}$/.test(incoming ?? '') ? incoming : randomUUID();
  res.set('x-request-id', req.id);
  req.log = logger.child({ requestId: req.id });
  next();
});

// 2. Access log: one JSON line per request.
app.use(morgan(
  (tokens, req, res) => JSON.stringify({
    type: 'access',
    requestId: req.id,
    method: tokens.method(req, res),
    path: req.originalUrl.split('?')[0], // never log the query string
    status: Number(tokens.status(req, res)) || null, // null: client left early
    durationMs: Number(tokens['total-time'](req, res)) || null,
  }),
  { skip: (req) => req.path === '/metrics' || req.path === '/health' },
));

// 3. Metrics.
client.collectDefaultMetrics();
const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});
app.use((req, res, next) => {
  if (req.path === '/metrics' || req.path === '/health') return next();
  const end = httpDuration.startTimer();
  res.on('close', () => {
    // The route template ("/orders/:id"), never the raw URL.
    end({ method: req.method, route: req.route?.path ?? 'unmatched', status: res.statusCode });
  });
  next();
});

app.get('/health', (req, res) => res.send('ok'));
app.get('/metrics', async (req, res) => {
  res.type(client.register.contentType).send(await client.register.metrics());
});
app.get('/orders/:id', async (req, res) => {
  await new Promise((r) => setTimeout(r, Math.random() * 200));
  if (Math.random() < 0.1) {
    req.log.error({ orderId: req.params.id }, 'order lookup failed');
    return res.status(500).json({ error: 'internal' });
  }
  res.json({ id: req.params.id });
});

app.listen(3000, () => logger.info('listening on :3000'));
```

`compose.yml`

```yaml
services:
  app:
    image: node:24-alpine
    user: node   # so node_modules is not created as root on your disk
    working_dir: /app
    volumes:
      - ./:/app
    command: sh -c "npm install && node app.js"
    ports: ["127.0.0.1:3000:3000"]

  prometheus:
    image: prom/prometheus:v3.5.0
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro
    ports: ["127.0.0.1:9090:9090"]

  grafana:
    image: grafana/grafana:12.1.0
    environment:
      GF_SECURITY_ADMIN_PASSWORD: localdev # local lab only
    volumes:
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
      - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
    ports: ["127.0.0.1:3001:3000"]
```

`prometheus.yml`

```yaml
global:
  scrape_interval: 5s   # short for a lab; 15s to 60s is usual

scrape_configs:
  - job_name: shop-api
    static_configs:
      - targets: ['app:3000']   # compose service name, not localhost
```

`grafana/provisioning/datasources/prometheus.yml`

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    uid: prom
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
```

`grafana/provisioning/dashboards/files.yml`

```yaml
apiVersion: 1
providers:
  - name: files
    type: file
    options:
      path: /var/lib/grafana/dashboards
```

`grafana/dashboards/red.json`

```json
{
  "uid": "shop-red",
  "title": "Shop API: RED",
  "refresh": "5s",
  "time": { "from": "now-15m", "to": "now" },
  "panels": [
    {
      "id": 1, "type": "timeseries", "title": "Rate (req/s)",
      "gridPos": { "x": 0, "y": 0, "w": 8, "h": 8 },
      "datasource": { "type": "prometheus", "uid": "prom" },
      "fieldConfig": { "defaults": { "unit": "reqps" } },
      "targets": [{ "refId": "A", "legendFormat": "{{route}}",
        "expr": "sum by (route) (rate(http_request_duration_seconds_count[1m]))" }]
    },
    {
      "id": 2, "type": "timeseries", "title": "Error ratio (5xx)",
      "gridPos": { "x": 8, "y": 0, "w": 8, "h": 8 },
      "datasource": { "type": "prometheus", "uid": "prom" },
      "fieldConfig": { "defaults": { "unit": "percentunit", "min": 0 } },
      "targets": [{ "refId": "A", "legendFormat": "5xx",
        "expr": "(sum(rate(http_request_duration_seconds_count{status=~\"5..\"}[1m])) or vector(0)) / sum(rate(http_request_duration_seconds_count[1m]))" }]
    },
    {
      "id": 3, "type": "timeseries", "title": "Duration (p95)",
      "gridPos": { "x": 16, "y": 0, "w": 8, "h": 8 },
      "datasource": { "type": "prometheus", "uid": "prom" },
      "fieldConfig": { "defaults": { "unit": "s" } },
      "targets": [{ "refId": "A", "legendFormat": "{{route}}",
        "expr": "histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[1m])))" }]
    }
  ]
}
```

`grafana/provisioning/alerting/rules.yml`

```yaml
apiVersion: 1
groups:
  - orgId: 1
    name: shop-api
    folder: Alerts
    interval: 10s
    rules:
      - uid: shop-error-ratio
        title: High error ratio
        condition: C
        for: 1m
        noDataState: OK
        execErrState: Error
        annotations:
          summary: More than 5% of requests are failing with 5xx
        labels:
          severity: page
        data:
          - refId: A
            datasourceUid: prom
            relativeTimeRange: { from: 300, to: 0 }
            model:
              refId: A
              instant: true
              expr: (sum(rate(http_request_duration_seconds_count{status=~"5.."}[1m])) or vector(0)) / sum(rate(http_request_duration_seconds_count[1m]))
          - refId: C
            datasourceUid: __expr__
            model:
              refId: C
              type: threshold
              expression: A
              conditions:
                - evaluator: { type: gt, params: [0.05] }
```

Start it, send traffic for a couple of minutes, then look around:

```bash
docker compose up -d
docker compose logs -f app          # wait for "listening on :3000", then Ctrl+C
while true; do curl -s localhost:3000/orders/$RANDOM >/dev/null; sleep 0.1; done
```

- App: `http://localhost:3000/metrics`
- Prometheus: `http://localhost:9090` (check Status, then Target health)
- Grafana: `http://localhost:3001`, user `admin`, password `localdev`. Open the "Shop API: RED" dashboard and the Alerting page. The handler fails 10% of requests, so the alert goes from pending to firing.

The app container runs as the `node` user (uid 1000). If your Linux user has another id, set `user:` to your own `uid:gid`. Clean up with `docker compose down -v`.

## Real-world examples

- **SoundCloud** created Prometheus; it later became the second project to join the Cloud Native Computing Foundation, after Kubernetes.
- **Kubernetes** components expose Prometheus-format `/metrics` themselves, so the same setup monitors the cluster and your app (commonly installed as the `kube-prometheus-stack` chart).
- **Express applications** have long used Morgan for access logs; the Express application generator adds it by default.
- **Managed stacks** (Grafana Cloud, Amazon Managed Service for Prometheus) keep the same PromQL and dashboards while someone else runs the storage.

## Trade-offs

| Choice | Upside | Downside |
|--------|--------|----------|
| Morgan | One line to set up, familiar formats | Access log only, no levels; JSON needs your own function |
| pino-http | Fast structured access and app logs in one | Output is JSON, so you need a pretty printer locally |
| Prometheus pull | A dead target is visible, apps stay simple | Needs network access to every instance; short jobs need a Pushgateway |
| Single Prometheus server | Easy to run | Local storage, limited retention, no high availability; Thanos or Mimir add those |
| Provisioned Grafana files | Reviewed, repeatable | Editing is slower: change in the UI, export, commit |

## Common pitfalls

- **Logging the query string or headers**: reset tokens and API keys in URLs end up in the access log. The lab logs the path only; `tiny` and `combined` log the full URL.
- **Registering Morgan after the routes**: requests answered by an earlier handler are never logged.
- **Writing log files inside the container**: they vanish with it and can fill the disk. Write to stdout and let the platform collect and rotate.
- **`localhost` in `prometheus.yml` or the data source URL**: inside a container that means the container itself. Use the compose service name.
- **Raw URL or user id as a label**: every distinct value creates a new time series.
- **Measuring only on `finish`**: aborted requests are never recorded, and they are often the slow ones. The lab listens for `close`.
- **Expecting exact numbers**: `rate` and `histogram_quantile` are estimates, and quantile precision depends on your bucket boundaries.
- **Alerting on every spike**: without a pending period, people learn to ignore the alerts.

## Interview questions

### Q: What does Morgan do, and how is it different from pino or winston?

Morgan is Express middleware for HTTP access logs: one line per request with method, URL, status, size and timing, in a predefined or custom format. Pino and winston are general application loggers with levels, structured fields and error serialization. Services often use both, joined by a request id, or use pino-http to cover both.

### Q: How does Prometheus get metrics from an application? Why pull rather than push?

The application exposes its current values as text on `/metrics`, and Prometheus scrapes it on an interval. With pull, the monitoring side controls the target list and frequency, a failed scrape is itself a signal (`up == 0`), and the app has no dependency on the monitoring system. Push suits short-lived batch jobs, which may exit before a scrape, so they use the Pushgateway.

### Q: Why do you apply rate() to a counter?

A counter only increases, so its raw value mostly tells you how long the process has been running. `rate()` gives the per-second increase over a window and handles the reset to zero on restart. Apply it before aggregating with `sum`.

### Q: How do you compute p95 latency across ten instances?

Record a histogram with the same buckets on every instance, sum the bucket rates by `le` (and whatever else you group on), then apply `histogram_quantile(0.95, ...)`. You cannot average each instance's p95: percentiles are not additive.

### Q: What is Grafana's role? Does it store metrics?

Grafana is the query and visualization layer. It reads from data sources such as Prometheus or Loki, renders dashboards and can evaluate alert rules. It stores its own configuration (dashboards, users, rules), not the metric samples.

### Q: An alert says the error ratio is high. What do you do next?

On the dashboard, find which route and which instances are affected and whether it lines up with a deploy. Then filter the logs for 5xx access lines on that route, take a request id and read the application log lines with the same id to get the actual error.

## Further reading

- Morgan README (`expressjs/morgan`): tokens, formats and options.
- Prometheus documentation: querying basics, histograms and summaries, naming practices.
- `prom-client` README: metric types, default metrics, cluster mode.
- Grafana documentation: provisioning data sources, dashboards and alerting resources.
- Related chapters: [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing), [SLOs, SLAs & alerting](/chapters/slos-slas-alerting), [Docker & containers](/chapters/docker-containers), [latency percentiles](/chapters/latency-percentiles).

## Hands-on practice

Extend the lab so it can tell you not only that the service is slow, but which part of it: instrument a slow downstream call, graph it and alert on it.

### Setup

The running lab above (Docker and Docker Compose).

### Steps

1. Add `GET /checkout` that awaits a fake payment call taking 50 to 800 ms.
2. Add a `payment_call_duration_seconds` histogram around that call, with an `outcome` label, and a gauge for requests currently in flight.
3. Run `docker compose restart app`, then send traffic to both routes.
4. Add two panels to `red.json`: p99 of the payment call, and in-flight requests.
5. Add a second alert rule: p95 of `/checkout` above 500 ms for 2 minutes.
6. Restart Grafana, watch the new rule, then make the fake call fast again and watch it recover.
7. Take the `x-request-id` of one failed request and find all of its log lines.

### Done when

- [ ] `up` is 1 and the new metric appears on `/metrics` with only bounded label values.
- [ ] The new panels survive `docker compose down -v && docker compose up -d` (they come from files).
- [ ] The latency alert goes pending, then firing, then back to normal.
- [ ] One `grep` for a request id returns both the access line and the error line.
- [ ] No log line contains a query string.

### Stretch

- Replace Morgan with `pino-http` and compare the output.
- Add Loki to the compose file and jump from a Grafana panel to the matching logs.
- Add a contact point that sends the alert to a local webhook.
