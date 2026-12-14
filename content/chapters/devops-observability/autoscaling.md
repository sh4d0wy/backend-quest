---
title: Autoscaling
slug: autoscaling
category: devops-observability
order: 5
must: false
xp: 10
summary: Scale capacity up and down automatically with demand, choosing the right metric, thresholds and cooldowns, in Kubernetes and on cloud VMs and queues.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Autoscaling** adjusts capacity automatically to follow load: scale **out** when demand rises (latency and cost protection), scale **in** when it falls (cost saving).
- **Horizontal** scaling changes the number of instances; **vertical** scaling changes the size of one. Autoscaling usually means horizontal, which requires **stateless** instances behind a [load balancer](/chapters/load-balancing). See [horizontal vs vertical scaling](/chapters/horizontal-vs-vertical-scaling).
- It is a **feedback control loop**: measure a metric, compare it to a target, add or remove capacity, wait. Scaling takes time (boot, pull image, warm up, pass health checks), so it is always *behind* the load.
- Types: **reactive** (metric thresholds or target tracking), **scheduled** (known daily or event peaks), **predictive** (forecast from history). Most real setups combine reactive with a **headroom** buffer.
- Pick a metric that reflects load and moves with capacity (CPU, requests per second per instance, queue depth), and protect against **flapping** with cooldowns and asymmetric scale-up and scale-down.

## What gets scaled

```mermaid
flowchart TB
    L["Load grows"] --> M["Metric rises (CPU, RPS, queue depth)"]
    M --> D{"Above target?"}
    D -- "yes" --> OUT["Scale out: add instances / Pods"]
    D -- "no, well below" --> IN["Scale in: remove instances (after cooldown)"]
    OUT --> W["Warm-up: boot, pull image, readiness"]
    W --> LB["Instances join load balancer"]
    LB --> M
    IN --> M
```

*Figure: the autoscaling feedback loop; the warm-up delay between deciding and serving traffic is the main source of overshoot and lag.*

Layers that scale separately:

1. **Application replicas** (Kubernetes Pods, ECS tasks, Lambda concurrency).
2. **Nodes / VMs** underneath (cluster autoscaler, EC2 Auto Scaling Groups).
3. **Data tier**: read replicas, partitions, managed-database storage and capacity. Databases generally scale much less elastically than stateless tiers; see [replication](/chapters/replication) and [sharding](/chapters/sharding-partitioning).

## Scaling policies

- **Target tracking** (recommended default): "keep average CPU at 60%". The controller computes the needed capacity. AWS calls this target tracking; Kubernetes HPA does the same by formula.
- **Step scaling**: "CPU above 70%: add 2; above 90%: add 5". More manual, reacts to size of breach.
- **Scheduled**: "scale to 20 at 08:50 on weekdays, or before the Black Friday sale". Removes cold-start lag for predictable peaks.
- **Predictive**: models daily and weekly patterns to scale ahead of load (supported by AWS and GCP).
- **Event-driven / queue-based**: scale consumers on backlog (KEDA in Kubernetes, SQS-depth-based scaling). Best for async workers; see [message queues](/chapters/message-queues-kafka-basics).

### Choosing the metric

| Metric | Good for | Caveat |
|--------|----------|--------|
| CPU utilization | CPU-bound services | A Node.js process is single-threaded: one pod can be saturated at 100% of one core while the node shows low overall CPU. Use per-pod CPU against a per-core request |
| Memory | Rarely | Memory usually does not drop when load drops (GC, caches), so it scales out but never in |
| Requests per second per instance | Web APIs | Needs a custom or external metric; ties capacity to load directly |
| Latency (p95) | User experience | Lagging and noisy; it also rises when a dependency is slow, where adding instances does not help |
| Queue depth / consumer lag | Workers, stream consumers | Scale to drain the backlog within a target time |
| Concurrent connections | WebSockets, long polling | Cap per instance |

Scaling on a metric that **does not fall when you add capacity** is a trap (for example a slow database causing high latency: more app Pods mean more database pressure).

## Kubernetes autoscaling

- **HorizontalPodAutoscaler (HPA)** adjusts replicas of a Deployment. The core formula:

```text
desiredReplicas = ceil( currentReplicas * currentMetricValue / targetMetricValue )
```

Example: 4 replicas at 90% CPU with a 60% target gives `ceil(4 * 90 / 60) = 6`.

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 3
  maxReplicas: 30
  metrics:
  - type: Resource
    resource:
      name: cpu
      target: { type: Utilization, averageUtilization: 60 }   # relative to the Pod's CPU *request*
  behavior:
    scaleUp:   { stabilizationWindowSeconds: 0,   policies: [{ type: Percent, value: 100, periodSeconds: 60 }] }
    scaleDown: { stabilizationWindowSeconds: 300, policies: [{ type: Pods,    value: 2,   periodSeconds: 60 }] }
```

HPA utilization is a percentage of the CPU **request**, so missing or wrong requests make it meaningless. Do not run HPA and VPA on the same CPU/memory metric.
- **VerticalPodAutoscaler (VPA)** recommends or sets requests and limits per Pod (changing them typically restarts the Pod).
- **Cluster Autoscaler / Karpenter** add or remove **nodes** when Pods are unschedulable (Pending for lack of capacity) or nodes are underused. The full chain is therefore: load, HPA adds Pods, Pods Pending, node autoscaler adds a node, Pods start. That chain can take minutes, so keep spare headroom (for example low-priority "pause" Pods that get evicted instantly) for fast spikes.
- **KEDA** scales from external event sources (Kafka lag, SQS depth, cron), including **to zero**.

```mermaid
sequenceDiagram
    autonumber
    participant M as Metrics server / Prometheus
    participant H as HPA controller
    participant D as Deployment
    participant S as Scheduler
    participant CA as Cluster Autoscaler
    H->>M: Read average CPU (every ~15 s)
    M-->>H: 90% (target 60%)
    H->>D: Set replicas 4 to 6
    D->>S: 2 new Pods need nodes
    S-->>CA: 2 Pods Pending (no capacity)
    CA->>CA: Provision a node (1 to several minutes)
    S->>D: Schedule Pods, readiness passes, traffic flows
```

*Figure: scaling on Kubernetes is two nested loops: HPA for Pods, then the node autoscaler when the cluster is out of room.*

## Making autoscaling work in practice

- **Stateless services**: no in-memory sessions or local files; use Redis, a database or object storage. See [session vs JWT](/chapters/session-vs-jwt).
- **Fast startup**: small [images](/chapters/docker-containers), lazy initialization, correct [readiness checks](/chapters/health-checks). Slow boot means scaling lags spikes.
- **Graceful scale-in**: instances being removed must drain ([graceful shutdown](/chapters/graceful-shutdown)); otherwise scale-in drops requests.
- **Min and max bounds**: `min` guards availability and absorbs baseline (and spreads across zones); `max` caps your bill and protects downstreams from a runaway loop.
- **Asymmetric speed**: scale out fast, scale in slowly (stabilization windows of 5+ minutes), to avoid **flapping** (add, remove, add...).
- **Protect dependencies**: connection pools times replicas must not exceed database `max_connections`. 30 Pods times 20 connections is 600. See [connection pooling](/chapters/connection-pooling).
- **Combine with [load shedding](/chapters/load-shedding) and rate limits**: autoscaling cannot absorb a spike in seconds, so shedding keeps the system alive while it catches up.
- **Validate with [load tests](/chapters/load-testing)**: find the per-instance capacity and check that the policy responds as intended.

## Real-world examples

- **Retail on sale days** use scheduled scaling ahead of a known start time plus reactive scaling on top, because reactive alone is too slow for a spike that starts at 00:00:00.
- **Netflix** popularized predictive autoscaling (Scryer) for its strongly diurnal traffic.
- **Queue workers** (image processing, emails) scale by backlog with KEDA or SQS-driven policies, down to zero overnight.
- **AWS Lambda and Cloud Run** scale concurrency per request automatically, down to zero, trading cold-start latency for no idle cost. See [serverless](/chapters/serverless).

## Trade-offs

| Choice | Pros | Cons |
|--------|------|------|
| Aggressive scale-out | Protects latency | Higher cost, may overload dependencies |
| Aggressive scale-in | Lower cost | Flapping, dropped capacity before the next spike |
| High min replicas | Availability and warm capacity | Pay for idle |
| Scale to zero | Zero idle cost | Cold starts; first request is slow |
| Predictive/scheduled | Capacity is ready before load | Wrong forecasts waste money or miss spikes |
| Over-provision vs autoscale | Over-provision is simple and robust | Wastes money; autoscale adds moving parts to debug |

## Common pitfalls

- **Scaling a stateful or sticky service** without fixing the state.
- **Missing resource requests** (HPA divides by zero meaning).
- **Scaling on memory** or on a metric that does not drop when load drops.
- **Ignoring the downstream**: scaling the app 10x collapses the database. Autoscaling just moves the bottleneck.
- **Cooldowns too short**: thrash; or too long: slow reaction.
- **Slow startup and no headroom** so the spike has already passed or caused errors before new capacity serves.
- **No max cap** so a retry storm or a bug scales to a huge bill.
- **Single-threaded CPU**: scaling on node-level CPU for a Node.js app where one core is pegged.
- **Testing in production only**: not rehearsing the scale-out path under load.

## Interview questions

### Q: Horizontal vs vertical scaling, and which does autoscaling usually do?

Horizontal adds instances; vertical makes an instance bigger. Autoscaling typically scales horizontally since it has no practical ceiling, gives redundancy and fits stateless services, whereas vertical scaling hits hardware limits and often needs restarts.

### Q: How does the Kubernetes HPA decide how many replicas to run?

It periodically reads a metric and computes `ceil(current replicas * current value / target value)`, bounded by min and max, with stabilization windows and rate policies to avoid flapping. For CPU the utilization is relative to the Pods' CPU requests.

### Q: Your service is autoscaled on CPU but latency spikes at the start of every traffic surge. Why, and what can you do?

Reactive scaling lags: metrics are scraped and averaged, then new Pods need scheduling, a possible node provisioning, image pull, startup and readiness. Mitigate with scheduled or predictive scaling, higher baseline headroom or a lower CPU target, faster images and startup, scaling on a leading indicator such as RPS or queue depth, and [load shedding](/chapters/load-shedding) while capacity arrives.

### Q: What is flapping and how do you prevent it?

Repeatedly scaling out and in around the threshold. Use a gap between scale-out and scale-in thresholds (or target tracking), stabilization windows and cooldowns, and slower scale-in than scale-out.

### Q: What metrics would you scale a queue consumer on?

Backlog per consumer or consumer lag, so replicas are proportional to the work waiting, bounded by max replicas and by what the downstream can take. CPU can be misleading when consumers are I/O-bound.

### Q: What can go wrong when you autoscale the application tier but not the database?

Each new instance opens more connections and issues more queries, so the database becomes the bottleneck or hits `max_connections`. Use pooling (for example PgBouncer), caps on replicas, read replicas and [caching](/chapters/caching-strategies), and scale the database tier deliberately.

### Q: What does "scale to zero" cost you?

Cold start latency on the first request and the loss of warm caches and connections. It suits spiky or rare workloads, not latency-critical steady traffic.

## Further reading

- Kubernetes docs: Horizontal Pod Autoscaling (algorithm details and `behavior`), Cluster Autoscaler, KEDA.
- AWS docs: EC2 Auto Scaling target tracking and predictive scaling.
- Related chapters: [Kubernetes basics](/chapters/kubernetes-basics), [load balancing](/chapters/load-balancing), [SLOs and alerting](/chapters/slos-slas-alerting), [backpressure](/chapters/backpressure).

## Hands-on practice

Build a small Node.js simulation of a target-tracking autoscaler and watch it react to a traffic spike. You will implement the Kubernetes HPA formula, then add a cooldown and a scale-down stabilization window to stop flapping. This exercises the chapter's core idea: scaling on a utilization metric against a target, with asymmetric (fast up, slow down) policies.

### Setup

```bash
node --version   # v24.x
mkdir autoscale-sim && cd autoscale-sim && npm init -y
```

### Steps

1. Create `sim.js` that advances in 10-second ticks. Model each replica as handling 100 requests per second, and feed it a load curve: 200 rps for 20 ticks, a spike to 1200 rps for 30 ticks, then back to 200 rps for 60 ticks.
2. Each tick compute `utilization = load / (replicas * 100)` and print `tick, load, replicas, utilization`.
3. Implement the HPA rule: `desired = ceil(replicas * utilization / target)` with `target = 0.6`, clamped to `minReplicas = 2` and `maxReplicas = 20`.
4. Add a startup delay: a newly created replica serves no traffic for 3 ticks. Observe the overload that happens during the delay.
5. Run with no stabilization and with a noisy load (add random jitter of +/-30%). Count how many times `replicas` changes direction.
6. Add a scale-down stabilization window: scale down only to the highest `desired` seen in the last 30 ticks, while scale up stays immediate. Re-run and compare the number of direction changes.
7. Write three sentences in `NOTES.md` on why scale-down is slower than scale-up and what you would set `minReplicas` to.

### Done when

- [ ] During the spike the replica count rises to roughly `ceil(1200 / (100 * 0.6)) = 20` (clamped by max) and never exceeds `maxReplicas`.
- [ ] The log shows utilization above 1.0 during the startup delay.
- [ ] With jittery load, the stabilization window cuts direction changes by at least half compared with no window.
- [ ] After the spike ends, replicas return to `minReplicas` only after the window has elapsed.

### Stretch

- Add a predictive pre-scale: scale up 5 ticks before a known scheduled spike.
- Replace CPU with queue depth per replica as the metric and compare behavior.
