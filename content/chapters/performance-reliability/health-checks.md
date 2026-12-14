---
title: Health Checks
slug: health-checks
category: performance-reliability
order: 8
must: false
xp: 10
summary: Endpoints and probes that tell load balancers and orchestrators whether an instance is alive, ready for traffic, or still starting, so failures are routed around automatically.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **health check** is a cheap probe (an HTTP endpoint, a TCP connect, a command) that an external system calls repeatedly to decide what to do with an instance: send it traffic, stop sending, or restart it.
- The three questions are different and should have different endpoints: **liveness** (is the process wedged? restart it), **readiness** (can it serve requests right now? route to it or not) and **startup** (has it finished booting? do not judge it yet). Kubernetes models exactly these three probes.
- **Liveness must be shallow.** If it checks the database and the database blips, the orchestrator restarts every instance at once and turns a partial outage into a total one.
- **Readiness may look at dependencies the instance cannot work without**, but with care: if every instance depends on the same shared dependency, failing readiness removes all instances and you serve nothing, which is often worse than serving degraded responses (see [graceful degradation](/chapters/graceful-degradation)).
- Health checks are part of [graceful shutdown](/chapters/graceful-shutdown): on SIGTERM the instance flips readiness to failing first, so the load balancer drains it before it exits.

## Why health checks exist

At any scale instances fail in many ways, and most are not "the process exited":

- the process is alive but deadlocked or stuck in an infinite loop;
- it is booting (loading config, warming caches, running migrations) and cannot serve yet;
- it is alive but its connection pool is exhausted, or its disk is full;
- it is overloaded and responding slowly (see [load shedding](/chapters/load-shedding)).

A load balancer cannot know any of this from a TCP connection to the port. Health checks give automation a signal, so recovery does not wait for a human. They are the foundation of [fault tolerance and failover](/chapters/fault-tolerance-failover).

```mermaid
flowchart LR
    LB[Load balancer / Kubernetes] -- "GET /readyz every 5s" --> I1[Instance 1: 200]
    LB -- "GET /readyz every 5s" --> I2[Instance 2: 503]
    LB -- "GET /readyz every 5s" --> I3[Instance 3: timeout]
    U[Client traffic] --> LB
    LB -- traffic --> I1
    LB -. removed from rotation .-> I2
    LB -. removed from rotation .-> I3
```
*Figure: the load balancer polls each instance and only routes traffic to those that pass. Instances rejoin when they pass again.*

## Liveness, readiness, startup

| Probe | Question | On failure | Should check | Should NOT check |
|-------|----------|-----------|--------------|------------------|
| Liveness | Is this process irrecoverably broken? | **Restart** the container | Event loop responds, no deadlock | Databases, other services, anything shared |
| Readiness | Should this instance receive traffic now? | **Remove from load balancing** (no restart) | Finished startup, not draining, critical local resources (pool has connections) | Optional dependencies |
| Startup | Has the app finished starting? | Keep waiting; restart after a long timeout | Same as readiness | Nothing else; disables liveness until it passes |

Why separate: restart and remove-from-rotation are different remedies. A pod waiting for a slow dependency needs *time*, not a restart. A pod with a memory leak and a stuck event loop needs a *restart*, not more time. Using one endpoint for everything makes you choose the wrong remedy for one of them.

Kubernetes example:

```yaml
containers:
  - name: api
    image: myorg/api:1.4.2
    ports: [{ containerPort: 3000 }]
    startupProbe:
      httpGet: { path: /healthz, port: 3000 }
      periodSeconds: 2
      failureThreshold: 30        # up to 60 s to boot before liveness starts
    livenessProbe:
      httpGet: { path: /healthz, port: 3000 }
      periodSeconds: 10
      timeoutSeconds: 2
      failureThreshold: 3         # 3 misses (30 s) before restart
    readinessProbe:
      httpGet: { path: /readyz, port: 3000 }
      periodSeconds: 5
      timeoutSeconds: 2
      failureThreshold: 2
      successThreshold: 1
```

The thresholds matter: `failureThreshold x periodSeconds` is how long a broken instance keeps receiving traffic (or stays unrestarted), and a threshold that is too tight flaps on a single GC pause.

## Implementing the endpoints in Node.js

```js
const http = require('node:http');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();

let started = false;   // set after config loaded, caches warmed
let draining = false;  // set on SIGTERM (see graceful shutdown)

async function checkDb(pool) {
  // Cheap, bounded in time. Never let a health check hang.
  const ctrl = AbortSignal.timeout(500);
  await Promise.race([
    pool.query('SELECT 1'),
    new Promise((_, rej) => ctrl.addEventListener('abort', () => rej(new Error('db timeout')))),
  ]);
}

function route(req, res) {
  if (req.url === '/healthz') {
    // Liveness: purely local. Reaching this handler proves the event loop runs.
    const stuck = lag.percentile(99) / 1e6 > 5000;   // loop blocked >5 s
    res.writeHead(stuck ? 503 : 200).end(stuck ? 'stuck' : 'ok');
  } else if (req.url === '/readyz') {
    if (!started || draining) return res.writeHead(503).end(draining ? 'draining' : 'starting');
    checkDb(pool).then(
      () => res.writeHead(200).end('ready'),
      () => res.writeHead(503).end('db unavailable'),
    );
  } else {
    handleApp(req, res);
  }
}
```

Practices:

- Return a **status code**, not just a body: load balancers decide on `2xx/3xx` versus the rest.
- Keep it **fast and cheap** (milliseconds). Probes run every few seconds from many probers; an expensive check is itself a load source.
- **Bound every dependency call with a timeout** shorter than the probe timeout. A hung health check is a failed one, but also ties up resources.
- **Cache dependency results** for a few seconds (or check in the background and read a flag) so 50 probers do not generate 50 database queries a second.
- Do not require authentication on probe endpoints, but do not expose them publicly either: put them on an internal port or path, and do not leak versions, hostnames or dependency details to the internet.
- Distinct from [observability](/chapters/logging-metrics-tracing): health is a binary routing signal, metrics tell you *how* healthy.

## Shallow versus deep checks, and the cascading failure

A **shallow** check returns 200 if the process can answer. A **deep** check exercises dependencies (DB, cache, downstream APIs).

```mermaid
sequenceDiagram
    participant K as Orchestrator
    participant A as Instances A, B, C
    participant DB as Shared database
    Note over DB: 10 s blip
    K->>A: liveness (deep: SELECT 1)
    A->>DB: SELECT 1
    DB--xA: timeout
    A-->>K: 503 (all three)
    K->>A: restart ALL instances
    Note over A: cold caches, new connection storm
    A->>DB: reconnect + warm-up queries
    Note over DB: now overloaded by the herd: outage extended
```
*Figure: a deep liveness check turns a short dependency blip into a full restart storm. Dependencies belong in readiness (and even there, carefully), never in liveness.*

Guidelines:

1. **Liveness: local only.** Ask "can the process do any work?", never "is the world healthy?".
2. **Readiness: only what this instance cannot do without and that is *per-instance*.** An instance whose own connection pool is broken should be removed. A shared dependency that is down for everyone should usually not remove everyone; consider keeping readiness passing and returning degraded responses or errors for the affected routes.
3. **Beware the fleet-wide effect.** Many load balancers have a "panic threshold" (Envoy's default: if fewer than 50% of hosts are healthy, ignore health status and spread traffic over all hosts) precisely because routing everything to the few healthy ones overloads them. AWS ALB similarly routes to all targets if all are unhealthy ("fail open").
4. **Separate checks for separate consumers.** The load balancer, the orchestrator, a synthetic monitor and a human dashboard want different depths; expose `/healthz`, `/readyz` and a deeper `/status` for monitors that never gate routing.

## Related patterns

- **Passive health checking / outlier detection.** Instead of (or besides) active probes, watch real traffic: eject a host after N consecutive 5xx or timeouts (Envoy outlier detection, NGINX `max_fails`). It catches failures a synthetic probe would miss (a bug on one route) but needs traffic to detect.
- **Heartbeats.** For long-running workers and consumers, the instance pushes "I'm alive" to a registry (Consul TTL checks, etcd leases, Kafka consumer heartbeats and session timeouts). Absence means dead. See [service discovery](/chapters/service-discovery) and [leader election](/chapters/leader-election-consensus).
- **Synthetic / black-box checks.** An external prober hits a real user journey (login then fetch) every minute from outside, catching problems that internal probes cannot (DNS, certificates, CDN). These feed [alerting](/chapters/slos-slas-alerting), not routing.
- **DNS-level health checks.** Route 53 health checks can fail over DNS records between regions (see [multi-region deployment](/chapters/multi-region-deployment)); remember DNS TTLs delay the effect.

## Real-world examples

- **Kubernetes**: liveness, readiness and startup probes drive restarts and Service endpoint membership. A pod failing readiness is removed from the Service's endpoints but keeps running.
- **AWS ALB/NLB target groups**: configurable path, interval, healthy and unhealthy thresholds, and a matcher for status codes (for example `200-299`). Auto Scaling groups can use ELB health to replace instances.
- **Envoy / service meshes**: active health checking plus outlier detection and the panic threshold, see [service mesh](/chapters/service-mesh).
- **Spring Boot Actuator** exposes `/actuator/health/liveness` and `/readiness` groups, and its docs explicitly warn against putting external dependencies in the liveness group.
- **Database failover tooling** (Patroni, RDS) probes primaries and replicas to trigger promotion, where a false positive causes an unnecessary failover and split-brain risk.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Aggressive thresholds (fail after 1 miss) | Fast failure detection | Flapping on GC pauses, noisy restarts |
| Lenient thresholds | Stable | Broken instances keep serving errors for longer |
| Deep readiness | Catches real unreadiness | Couples instance health to dependencies; fleet-wide removal risk |
| Shallow readiness | Robust against dependency blips | Sends traffic to an instance that cannot serve some routes |
| Frequent probes | Quick detection | Load on the instance and on dependencies |
| Active only | Works with no traffic | Misses route-specific failures |
| Active + passive | Best coverage | More config, more ways to eject hosts unexpectedly |

## Common pitfalls

- **Dependencies in liveness**, causing restart storms (above).
- **Health endpoint behind auth or middleware** that rate-limits or logs it, so a normal probe is rejected, or the logs fill with probe lines.
- **Health check shares the saturated resource.** If `/healthz` queues behind the same thread pool or connection pool as real requests, it times out under load, and the orchestrator kills overloaded instances, reducing capacity further. Keep it on a cheap path (see [thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io)).
- **Returning 200 with `{"status":"down"}`** in the body. Load balancers read status codes.
- **Slow starts judged by liveness.** A JVM or large Node app that needs 60 s to boot gets killed in a loop. Use a startup probe or an `initialDelaySeconds`.
- **Not failing readiness on shutdown.** Traffic keeps arriving at a terminating instance and errors during every deploy (see [graceful shutdown](/chapters/graceful-shutdown)).
- **Unbounded probe work**, such as a `SELECT count(*)` on a big table.
- **Health-check-driven autoscaling** confusion: unhealthy instances are replaced, but replacing them does not fix a shared-dependency failure.

## Interview questions

### Q: What is the difference between liveness and readiness probes?

Liveness asks whether the process is broken beyond self-recovery; failure triggers a restart. Readiness asks whether the instance can take traffic right now; failure removes it from the load balancer without restarting. A starting app is not ready but is alive, and a deadlocked app is neither. Conflating them leads to restart loops on slow starts or to traffic sent to unready instances.

### Q: Should a health check verify the database connection?

For liveness, no: a database blip would restart the entire fleet and extend the outage with a reconnection herd. For readiness it is a judgement call: check what is specific to this instance (its pool can obtain a connection), and be cautious about failing everyone because a shared dependency is down. If all instances fail readiness the service serves nothing, while serving degraded responses might have been acceptable.

### Q: What happens in Kubernetes when a readiness probe fails? A liveness probe?

Readiness: the pod's IP is removed from the Service endpoints, so it stops receiving new connections; it keeps running and is re-added when it passes. Liveness: the kubelet kills the container and restarts it according to the pod's `restartPolicy`, with crash-loop backoff.

### Q: Why might health checks make an outage worse?

Examples: deep liveness checks that restart everything on a shared dependency blip; probes that run on the saturated worker pool and time out under load, so overloaded instances get killed; aggressive thresholds causing flapping; and removing too many hosts so survivors are overwhelmed (hence Envoy's panic threshold).

### Q: How do health checks fit into zero-downtime deploys?

During a rolling deploy new pods must pass readiness before receiving traffic, and old pods must fail readiness (and finish in-flight requests) before being killed. Without the second half, requests are routed to a terminating pod. See [graceful shutdown](/chapters/graceful-shutdown) and [blue-green deployment](/chapters/blue-green-deployment).

### Q: Active versus passive health checks?

Active probes poll a dedicated endpoint, so they work without traffic and see unready instances early but only test what the endpoint tests. Passive checks watch live responses and eject on error rates, catching real failures including route-specific ones but needing traffic and risking ejecting on client-caused errors. Production setups combine them.

## Further reading

- Kubernetes docs, "Configure Liveness, Readiness and Startup Probes".
- AWS Builders' Library, "Implementing health checks" (David Yanacek).
- Envoy docs, "Health checking", "Outlier detection" and "Panic threshold".
- Google SRE Workbook, sections on cascading failures and load balancing.
- Spring Boot reference, "Kubernetes probes" (why liveness should not include external systems).

## Hands-on practice

Implement separate liveness, readiness and startup endpoints for a service with a flaky dependency, and see how a deep check can cause a cascading failure. This is the chapter's core idea: each probe answers a different question and triggers a different action.

### Setup

```bash
mkdir health-lab && cd health-lab && npm init -y
node --version   # 24.x
```

Use `node:http`. A second tiny server on port 4000 plays the dependency.

### Steps

1. Write `dep.js` on port 4000 with `GET /ping` and a `POST /break` / `POST /fix` toggle that makes it return `500`.
2. Write `app.js` on port 3000 with `GET /livez` (does not touch the dependency, `200` if the event loop responds), `GET /readyz` and `GET /startupz`.
3. Make `/startupz` return `503` for the first 5 s (simulated warm-up) then `200`.
4. Implement `/readyz` first as a deep check that calls `dep.js` on every request, with a 300 ms timeout. Return `503` when the dependency fails.
5. Write `prober.js`, a mini kubelet: it polls both endpoints every second, counts 3 consecutive failures, and prints `RESTART` for liveness failures and `REMOVED FROM LB` for readiness failures.
6. Break the dependency and watch what your prober does. Then change `/readyz` to use a cached result refreshed every 5 s in the background, and break the dependency again.
7. Hit `/readyz` with `npx autocannon -c 50 -d 5 http://localhost:3000/readyz` for both versions and compare how many calls reached `dep.js`.

### Done when

- [ ] A dead dependency makes readiness fail but never triggers a liveness restart.
- [ ] `/startupz` is `503` during warm-up and `200` afterwards.
- [ ] The cached readiness version sends at most about one dependency call per 5 s regardless of probe load.
- [ ] You can explain in two sentences why putting the dependency in `/livez` would be a bug.

### Stretch

- Add a `/readyz` that returns `503` during graceful shutdown (see [Graceful Shutdown](/chapters/graceful-shutdown)).
- Return a JSON body listing each check and its latency.
