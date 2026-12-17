---
title: Blue-Green Deployment
slug: blue-green-deployment
category: devops-observability
order: 8
must: true
xp: 20
summary: Run two identical production environments and switch traffic between them, so releases are instant to cut over and instant to roll back.
readingMinutes: 18
exercises: []
---

## TL;DR

- **Blue-green** keeps two full production environments: **blue** (currently serving users) and **green** (idle, or running the new version). You deploy to the idle one, verify it, then flip traffic to it in one step. The old environment stays warm as an instant rollback target.
- The win is **fast, low-risk cutover and rollback**: no half-upgraded fleet, no in-place mutation of a running system, and rollback is "flip the switch back", not "redeploy the old build".
- The switch can happen at the load balancer, a DNS record, a service-mesh route, or a Kubernetes Service selector. DNS is the weakest option because of caching and TTLs.
- The hard part is **state**. Both colours usually share one database, so every schema change must be **backward compatible** (expand/contract) and every release must tolerate the previous version running against the same data. In-flight requests, sessions, caches and background workers need an explicit plan.
- Cost: you pay for roughly **double capacity** during the release window. Compared with [canary releases](/chapters/canary-releases), blue-green is all-or-nothing at the traffic level: you test *before* the flip, not on a slice of real users.

## The problem: deploying without downtime or fear

The naive deploy is **in-place**: stop the old process, copy the new code, start it. Users see errors during the gap, and if the new version is broken you scramble to rebuild and redeploy the old one while the outage continues. Rolling updates (replace instances a few at a time) remove the gap but introduce two other problems:

1. **Mixed versions are live at once.** For the duration of the rollout, some requests hit v1 and some hit v2. Every API and data format must work with both.
2. **Rollback is another rollout.** Reverting means running the same slow, stepwise process in reverse, while users are already affected.

Blue-green attacks both. The new version is deployed **beside** the old one, fully started and tested with no user traffic. Cutover is a single routing change, so at any instant essentially all users are on one version. And because the old environment is still running, rollback is the same single routing change in the other direction.

## The mechanics

```mermaid
flowchart LR
    U["Users"] --> R{"Router: load balancer, mesh or Service selector"}
    R -- "100% before the switch" --> B["Blue: v1, live"]
    R -. "0% before the switch" .-> G["Green: v2, idle and verified"]
    B --> DB[("Shared database")]
    G --> DB
    T["Smoke tests and synthetic traffic"] -. "direct URL, bypasses router" .-> G
```
*Figure: both environments are identical and connected to the same data. Tests reach green directly; users reach whichever colour the router points at.*

The lifecycle of one release:

```mermaid
sequenceDiagram
    autonumber
    participant CI as CI/CD pipeline
    participant G as Green (idle)
    participant R as Router
    participant B as Blue (live)
    CI->>G: deploy v2, run migrations (expand only)
    CI->>G: health checks, smoke tests, warm caches
    G-->>CI: all green
    CI->>R: switch 100% of traffic to green
    R->>G: new requests
    B-->>R: finish in-flight requests (connection draining)
    Note over CI,B: Observe error rate and latency for a bake period
    alt metrics healthy
        CI->>B: keep as rollback target, then repurpose for v3
    else regression detected
        CI->>R: flip back to blue
    end
```
*Figure: the cutover is one step; blue stays intact during the bake period so rollback is one step too.*

Key points in the sequence:

- **Identical environments.** Same instance types, config, network rules, secrets and capacity. Anything that differs (a missing environment variable, a smaller pool) is a bug that only appears *after* the flip. This is the strongest argument for building environments from code ([infrastructure as code](/chapters/infrastructure-as-code)) and from immutable images ([Docker containers](/chapters/docker-containers)).
- **Pre-switch verification.** Green receives smoke tests, a synthetic checkout, health checks and often a replay of captured traffic. This catches broken config and missing dependencies, but it cannot catch every bug that only real traffic reveals; that is where canaries are stronger.
- **Warm-up.** A freshly started environment has cold caches, cold JIT, empty connection pools. If you flip 100% of traffic onto a cold green, latency spikes and downstream databases get hammered. Pre-warm caches and open pools before the switch, or shift traffic gradually (which edges toward a canary).
- **Bake period.** Keep blue alive for minutes to hours after the flip. Rollback is only instant while blue still exists and is still compatible with the data.
- **Colours alternate.** After a successful release, blue becomes the idle environment and receives the next version. The names carry no meaning; some teams call them "A/B" or "live/stage".

## Where the switch lives

| Mechanism | Cutover speed | Rollback speed | Notes |
|---|---|---|---|
| Load balancer target group swap (AWS ALB listener rule, NGINX upstream, HAProxy backend) | Seconds | Seconds | The classic choice. Supports connection draining. |
| Kubernetes Service selector (`version: green`) or Ingress/Gateway backend | Seconds | Seconds | Two Deployments, one Service whose selector you patch. |
| Service mesh route weights (Istio VirtualService, Linkerd) | Seconds | Seconds | Weight 100/0 flips to 0/100; the same mechanism does canaries. |
| DNS record change (Route 53 weighted or CNAME swap) | Minutes to hours in practice | Same | Clients and resolvers cache beyond the TTL; some never honour it. Use only when nothing better exists. |
| Platform feature (AWS Elastic Beanstalk "swap environment URLs", ECS/CodeDeploy blue/green, Azure App Service deployment slots) | Seconds | Seconds | Managed version of the above. |

A Kubernetes sketch:

```yaml
# Two Deployments: orders-blue (v1) and orders-green (v2), labels app=orders, color=blue|green
apiVersion: v1
kind: Service
metadata: { name: orders }
spec:
  selector: { app: orders, color: blue }   # patch to "green" to cut over
  ports: [{ port: 80, targetPort: 3000 }]
```

```bash
kubectl patch service orders -p '{"spec":{"selector":{"app":"orders","color":"green"}}}'
```

A Service selector patch is atomic from the API's point of view, but kube-proxy and endpoint propagation take a moment, and long-lived connections (HTTP keep-alive, gRPC, WebSocket) stay pinned to the old pods until they close. That is why draining and graceful shutdown matter.

## The database is the hard part

Code is stateless and cheap to duplicate. Data is neither. There are three ways to handle it.

**1. Shared database, backward-compatible schema (the common answer).** Both colours talk to one database. During and after the cutover, blue (v1) and green (v2) must both work against the current schema. This is the **expand/contract** (parallel change) pattern, covered in [database migrations](/chapters/database-migrations):

```mermaid
flowchart LR
    A["Release N: EXPAND. Add new column or table, nullable. Old code ignores it. Dual-write if needed"] --> B["Release N+1: MIGRATE. Backfill data, read from new, still write both"]
    B --> C["Release N+2: CONTRACT. Stop writing old, then drop old column"]
```
*Figure: a destructive schema change is split across several releases, each one safe to roll back one step.*

The rule: **never ship a migration that breaks the version you might roll back to.** Dropping or renaming a column in the same release that stops using it means rollback to blue hits a missing column. Splitting the change across releases costs process but is what makes instant rollback real.

**2. Separate databases with replication.** Green gets its own database kept in sync (logical replication, dual writes). You can cut over and promote the replica. This allows more radical schema changes but is complex, and rollback is hard: writes made on green after the flip must be replicated back, or they are lost.

**3. Accept a write freeze.** For a major migration, put the app in read-only mode briefly during the cutover. Simple, but it is downtime for writes; use it only when the data change really cannot be made compatible.

Other state to plan for:

- **Sessions.** If sessions live in process memory, flipping logs everyone out. Use a shared store (Redis) or stateless tokens ([session vs JWT](/chapters/session-vs-jwt)).
- **Caches.** A shared cache holding serialized objects in v1's format may be read by v2 and vice versa. Version your cache keys or make formats forward and backward compatible ([cache invalidation](/chapters/cache-invalidation-ttl)).
- **Background workers and queues.** If both colours consume from the same queue, jobs are processed by a mix of versions, and a message produced by v2 may arrive at a v1 consumer. Either pause the idle colour's consumers or keep message formats compatible ([message queues](/chapters/message-queues-kafka-basics)). Scheduled jobs (cron) must run in only one colour, or you double-send emails.
- **In-flight requests.** Drain blue: stop sending it new requests, let existing ones finish (with a timeout), then it can be idle. See [graceful shutdown](/chapters/graceful-shutdown).
- **External side effects.** Webhooks registered to a URL, third-party callbacks, and idempotency stores must behave identically across colours ([idempotency](/chapters/idempotency)).

## Automating the switch with a health gate

Blue-green is best when the flip and the rollback are scripted and driven by metrics, not by someone watching a dashboard. A minimal Node.js gate that checks green's health, flips, watches the error rate, and rolls back automatically:

```js
// deploy-gate.js (illustrative). Assumes router.setActive(color) and metrics.errorRate(color, windowMs).
async function waitHealthy(url, tries = 30) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

async function release({ router, metrics, idle, live }) {
  if (!(await waitHealthy(idle.url))) throw new Error(`${idle.color} never became healthy`);
  await router.setActive(idle.color);                    // the flip
  const bakeMs = 10 * 60_000, stepMs = 30_000;
  for (let t = 0; t < bakeMs; t += stepMs) {
    await new Promise(r => setTimeout(r, stepMs));
    if (await metrics.errorRate(idle.color, 60_000) > 0.02) {
      await router.setActive(live.color);                // instant rollback
      throw new Error(`rolled back to ${live.color}: error rate above 2%`);
    }
  }
  return `${idle.color} is live; ${live.color} kept warm as rollback target`;
}
```

Real pipelines express this in [CI/CD](/chapters/ci-cd-pipelines) stages or in a deploy controller (Argo Rollouts, AWS CodeDeploy, Spinnaker), but the shape is the same: verify, flip, observe, decide. The signals you watch are the golden ones from [logging, metrics and tracing](/chapters/logging-metrics-tracing): error rate, latency percentiles and saturation, ideally compared against blue's baseline and tied to an [SLO](/chapters/slos-slas-alerting).

## Blue-green versus the alternatives

```mermaid
flowchart TD
    Q1{"Need near-zero downtime and instant rollback?"} -- "no" --> IP["In-place or recreate: simplest, accept downtime"]
    Q1 -- "yes" --> Q2{"Can you afford a second full environment?"}
    Q2 -- "no" --> RU["Rolling update: replace a few instances at a time, mixed versions, slower rollback"]
    Q2 -- "yes" --> Q3{"Need to test on a slice of real users before full exposure?"}
    Q3 -- "yes" --> CA["Canary release, possibly on top of blue-green"]
    Q3 -- "no" --> BG["Blue-green"]
```
*Figure: choosing a deployment strategy. They compose: many teams run blue-green infrastructure and shift traffic to green in canary-style steps.*

- **Rolling update** (the Kubernetes Deployment default): no extra capacity, but mixed versions and slow rollback.
- **Recreate**: stop all, start all. Downtime, but no version mixing; sometimes right for batch systems or incompatible schema changes.
- **[Canary](/chapters/canary-releases)**: shift 1%, 5%, 25%, 100% of real traffic with automated analysis. Smaller blast radius, but needs good metrics and mixed-version tolerance.
- **Feature flags** ([feature flags](/chapters/feature-flags)): decouple *deploy* from *release*. You can deploy to green with new behaviour dark, flip traffic, then enable the feature separately.
- **Shadow (mirror) traffic**: copy real requests to green and discard the responses, to test with realistic load before the flip. Be careful with side effects.

## Real-world examples

- **AWS CodeDeploy and ECS** offer a blue/green deployment type: a replacement task set is started, a test listener lets you validate it, then the production listener is shifted (all at once, linear, or canary), with the original set kept for a configurable wait time before termination.
- **Elastic Beanstalk "Swap Environment URLs"** and **Azure App Service deployment slots** are the PaaS version: deploy to a staging slot, warm it, swap. Azure swaps also warm the slot before routing.
- **Kubernetes** teams implement it with two Deployments plus a Service selector or Gateway route, or use **Argo Rollouts** which has a blue-green strategy with `previewService`, `activeService` and `autoPromotionEnabled`.
- **Heroku** and similar platforms' "preboot" feature starts new dynos before stopping old ones, a lightweight form of the same idea.
- Netflix popularised a related pattern, "red/black" deployments, in its Asgard and Spinnaker tooling: bring up a new auto scaling group, shift traffic, keep the old group disabled but available.
- Martin Fowler's *BlueGreenDeployment* bliki entry (originating in Jez Humble and David Farley's *Continuous Delivery*) is the canonical reference.

## Trade-offs

| Benefit | Cost |
|---|---|
| Cutover is near-instant; users never see a half-deployed system | Roughly 2x infrastructure during the window (mitigated by cloud elasticity: scale blue down after the bake period) |
| Rollback is a routing change, not a redeploy | Rollback is only safe while data stays compatible with the old version |
| Full pre-flip testing in a production-identical environment | Pre-flip tests cannot reveal problems that only real traffic produces |
| Same artifact is tested and released; no in-place drift | Requires disciplined environment parity and immutable artifacts |
| Simple mental model compared with long rolling or canary state | All-at-once exposure: if a bug slips through, 100% of users get it until you flip back |
| Clean fit with expand/contract migrations | Forces slower, multi-step schema changes |

Blue-green shines for stateless services with compatible schemas and strict uptime goals. It fits poorly when the database is huge and tightly coupled to the version, when the environment is very expensive (GPU fleets, large licensed appliances), or when you need gradual exposure to detect subtle behavioural regressions.

## Common pitfalls

1. **Breaking schema change in the same release.** The flip works, then the rollback fails because blue cannot read the migrated schema. Always expand first, contract later.
2. **Cold green.** Flipping to an environment with empty caches and pools causes a latency spike or a database stampede ([cache stampede](/chapters/cache-stampede)). Warm up first, or ramp traffic.
3. **Environment drift.** Green differs from blue in config, secrets, security groups or autoscaling limits. Build both from the same code and image.
4. **Both colours running workers or schedulers.** Jobs run twice, or a v1 consumer chokes on a v2 message. Gate consumers and cron to the live colour or keep formats compatible.
5. **Relying on DNS for the flip.** Caches ignore TTLs, so some users stay on blue for hours and rollback is slow. Prefer a load balancer or mesh.
6. **Killing blue too soon.** Tearing it down immediately removes the rollback you paid for. Keep it until the bake period ends.
7. **Dropping in-flight requests and long-lived connections.** Without connection draining, WebSocket and streaming clients see resets at the flip. Drain gracefully and let clients reconnect with backoff.
8. **Testing only what is easy.** A `/healthz` that returns 200 without touching the database proves little. Make smoke tests exercise real dependencies and a critical user path.
9. **No automated rollback criteria.** If rollback depends on a human noticing, the instant rollback is not instant. Define thresholds before the release.
10. **Ignoring third-party state.** Webhook URLs, OAuth redirect URIs and allow-lists keyed to IPs may not follow the flip.

## Interview questions

**1. What is blue-green deployment and what problem does it solve?**
Two identical production environments; one serves users, the other receives the new version. After verification, traffic is switched at the router. It removes deployment downtime and the slow, risky rollback of in-place and rolling updates, since the old environment is still running and the switch can be reversed instantly.

**2. How do you handle the database in a blue-green release?**
Usually both colours share one database, so schema changes must be backward compatible with both versions: expand/contract. Add nullable columns or new tables first, deploy code that works with both shapes, backfill, and only later remove the old structures in a separate release. Never ship a destructive migration together with the code that stops using the old schema, or rollback breaks. For major changes you can use replication to a separate database or a short write freeze, accepting the complexity or downtime.

**3. Blue-green versus canary: when would you choose each?**
Blue-green switches all traffic at once after pre-flip testing: simple, with an instant rollback, but full exposure if something slips through, and costs double capacity. Canary exposes a small percentage of real users and expands based on metrics, which limits blast radius and catches issues only real traffic reveals, but it needs good observability, tolerates mixed versions for longer, and is more complex. Many teams combine them: blue-green infrastructure with a gradual traffic shift.

**4. Why is DNS a poor mechanism for the switch?**
Resolvers, operating systems and clients cache records, some ignoring TTLs, so cutover is gradual and unpredictable, and rollback is equally slow. A load balancer, mesh route or Service selector changes behaviour centrally in seconds.

**5. How do you handle sessions and in-flight requests during the flip?**
Externalise sessions (shared store or stateless tokens) so users are not logged out. Use connection draining: stop routing new requests to blue, let in-flight requests finish within a timeout, and have clients reconnect for long-lived connections. See graceful shutdown.

**6. What do you do about background workers and scheduled jobs?**
Only one colour should run schedulers, and queue consumers should either be paused on the idle colour or be tolerant of mixed message versions. Otherwise you get duplicated jobs or consumers that cannot parse newer messages.

**7. Your green environment passes all tests, but 5 minutes after the flip errors spike. What now?**
Flip back immediately (that is the point of keeping blue warm), then investigate using logs and traces from green. Afterwards, add the missing signal to pre-flip checks or move to a gradual rollout, and verify the schema is still compatible with blue before relying on rollback.

**8. How would you reduce the double-capacity cost?**
Provision green only for the release window, scale blue down after the bake period, use autoscaling, run the idle environment at minimum size and scale it up before the flip, and use spot or preemptible capacity for the idle colour where acceptable.

**9. How does this work on Kubernetes?**
Two Deployments labelled by colour, and a Service (or Gateway route) whose selector or backend you switch. Readiness probes ensure pods only receive traffic when ready, `preStop` hooks and termination grace periods drain old pods. Argo Rollouts' blue-green strategy automates preview, promotion and scale-down.

**10. How do you make sure green really equals blue?**
Immutable images built once and promoted (never rebuilt per environment), environment config injected from the same source, and infrastructure defined as code and applied to both colours.

## Further reading

- Martin Fowler, "BlueGreenDeployment" (martinfowler.com bliki).
- Jez Humble and David Farley, *Continuous Delivery*, chapter 10 (deploying and releasing applications).
- AWS documentation, "Blue/Green Deployments on AWS" whitepaper and CodeDeploy blue/green deployment types.
- Argo Rollouts docs, "BlueGreen strategy".
- Pramod Sadalage and Martin Fowler, "Evolutionary Database Design" and the "ParallelChange" (expand/contract) entry.
- Kubernetes docs, "Deployments" and "Service" (selectors, endpoint propagation, termination of Pods).

## Hands-on practice

Run two versions of a Node.js app side by side behind nginx and switch traffic from blue to green with a single reload, gated by a health check, then roll back instantly. This exercises the chapter's core idea: the idle environment is fully deployed and verified before the router flips.

### Setup

Docker with the compose plugin and Node.js 24.

```bash
docker compose version
mkdir bluegreen && cd bluegreen && mkdir blue green nginx
```

### Steps

1. In `blue/server.js` and `green/server.js` write a tiny `http` server that answers `/` with `{"version":"blue"}` (or `green`) and `/healthz` with 200. Use the same Dockerfile for both, passing `VERSION` as an env var.
2. In `docker-compose.yml` define services `blue`, `green` and `nginx` (image `nginx:alpine`, port `8080:80`, mounting `./nginx/active.conf` at `/etc/nginx/conf.d/active.conf`).
3. Write `nginx/active.conf` with an `upstream app { server blue:3000; }` and a `server` block that proxies to `app`.
4. Start everything and loop requests in a second terminal: `while true; do curl -s localhost:8080; echo; sleep 0.2; done`.
5. Write `switch.sh` that curls green's `/healthz` first, aborts if it fails, otherwise rewrites `active.conf` to point at `green`, runs `docker compose exec nginx nginx -t` and then `nginx -s reload`.
6. Run `switch.sh` while the request loop is running. Then switch back to blue to simulate a rollback.
7. Break green (make `/healthz` return 500) and confirm that `switch.sh` refuses to switch.

### Done when

- [ ] The request loop shows `blue`, then `green` after the switch, with no failed requests in between.
- [ ] Rolling back restores `blue` in under a few seconds with a single script run.
- [ ] With green unhealthy, `switch.sh` exits non-zero and traffic stays on blue.
- [ ] `nginx -t` runs before every reload.

### Stretch

- Add a shared Postgres container and write an expand/contract migration where both versions work against the same schema.
- Add a smoke-test step to `switch.sh` that hits a real endpoint on green through a separate test port.
