---
title: Canary Releases
slug: canary-releases
category: devops-observability
order: 9
must: true
xp: 20
summary: Expose a new version to a small slice of real traffic first, compare it against the old version, and expand or abort based on metrics.
readingMinutes: 18
exercises: []
---

## TL;DR

- A **canary release** sends a small fraction of production traffic (say 1%) to the new version while the rest stays on the stable one. If the canary's health matches the baseline, the share grows in steps (1%, 5%, 25%, 50%, 100%); if it degrades, traffic is withdrawn and the blast radius was only that small slice.
- The name comes from the canary in the coal mine: a cheap early-warning signal for danger.
- It catches what pre-production testing cannot: real data shapes, real traffic volume, real third-party behaviour, real users.
- It only works if you can **measure**: error rate, latency percentiles, saturation and business metrics, compared canary versus baseline. Without observability a canary is just a slow rollout.
- Traffic can be split by **weight** (random percentage), by **cohort** (internal users, a region, a customer tier, a header or cookie), or by **sticky hashing** of user ID so a given user always sees the same version.
- Canaries require **mixed-version compatibility** for the whole duration, and automation (progressive delivery controllers) to be practical. Related: [blue-green](/chapters/blue-green-deployment) (all-at-once flip), [feature flags](/chapters/feature-flags) (release control inside the code).

## Why canaries

Staging environments lie. They have fewer users, smaller data, no weird clients, and none of the production traffic mix that finds the bug on the 50-millionth row. Unit and integration tests prove the code does what you thought; they cannot prove it does what *reality* demands. The only complete test environment is production.

The risk-management insight: **limit the blast radius, then widen it as evidence accumulates.** A bug that hits 1% of users for 5 minutes is an incident report; the same bug hitting 100% is an outage. If a release has a 5% chance of a serious bug, a canary changes the expected cost by roughly 100x.

## The flow

```mermaid
flowchart TD
    D["Deploy new version beside the stable version"] --> S1["Step 1: route 1% of traffic to the canary"]
    S1 --> A1{"Analysis: canary vs baseline over the bake window"}
    A1 -- "healthy" --> S2["Step 2: 5%, then 25%, 50%"]
    S2 --> A2{"Analysis again at every step"}
    A2 -- "healthy" --> P["Promote: 100% on the new version, retire the old"]
    A1 -- "degraded" --> RB["Abort: route 0% to the canary, keep stable"]
    A2 -- "degraded" --> RB
    RB --> IN["Investigate with logs, traces and the canary's captured requests"]
```
*Figure: progressive traffic shift with an analysis gate at every step. Any failed gate aborts and returns all traffic to the stable version.*

A typical timeline:

| Step | Traffic to canary | Minimum bake | What you are looking for |
|---|---|---|---|
| 0 | 0% (internal or synthetic only) | minutes | Crashes on startup, bad config, failing health checks |
| 1 | 1-5% | 10-30 min | Error spikes, latency regression, memory leaks starting |
| 2 | 25% | 30-60 min | Issues that need volume: lock contention, DB load, cache hit rate |
| 3 | 50% | 1+ hours | Capacity effects, slow leaks, business metrics |
| 4 | 100% | until the baseline fleet retires | Finish; keep the old version briefly for rollback |

Bake times must cover your traffic pattern. A 10-minute canary at 3 a.m. proves little for a daytime-peak bug, and a weekly batch job will not run in a 30-minute window.

## Splitting traffic

```mermaid
flowchart LR
    C["Clients"] --> E["Edge: load balancer, ingress or mesh sidecar"]
    E -- "95% by weight" --> ST["Stable pods, v1"]
    E -- "5% by weight or cohort" --> CA["Canary pods, v2"]
    ST --> DB[("Shared database")]
    CA --> DB
    ST -. "metrics" .-> M["Metrics backend"]
    CA -. "metrics" .-> M
    M --> AN["Analysis: compare canary to baseline"]
    AN -. "adjust weights" .-> E
```
*Figure: the router splits traffic, both versions emit metrics tagged by version, and an analysis loop adjusts the weights.*

Options, from crude to refined:

1. **Instance ratio.** One canary instance among 20 gets roughly 5% of requests by round-robin. No special tooling, but the ratio is tied to instance counts, so a 1% canary needs 100 instances. It also gives no stickiness.
2. **Weighted routing at the load balancer** (AWS ALB weighted target groups, NGINX `split_clients`, Envoy weighted clusters). Independent of instance counts.
3. **Service mesh or gateway rules** (Istio VirtualService weights, Linkerd TrafficSplit, Gateway API `HTTPRoute` weights, Argo Rollouts and Flagger controlling them).
4. **Cohort routing.** Send employees first (dogfooding), then a low-risk region, then a customer tier. Done by header, cookie or claim, e.g. route when `X-Canary: true` or user ID is in a list.
5. **Sticky hashing.** Hash a stable identifier into 0-99 and route users with a bucket below the current percentage to the canary. A user never flips between versions mid-session, and the same bucket logic is used by [feature flags](/chapters/feature-flags).

A tiny deterministic bucketing function in Node.js:

```js
const crypto = require('node:crypto');

// Stable bucket 0..99 for a user. Same input, same bucket, so a user stays on one version.
function bucket(userId, salt = 'release-2026-12') {
  const h = crypto.createHash('sha256').update(`${salt}:${userId}`).digest();
  return h.readUInt32BE(0) % 100;
}

const inCanary = (userId, percent) => bucket(userId) < percent;
// Raising percent from 5 to 25 keeps the original 5% in the canary (monotonic ramp).
```

Changing the salt per release rotates which users are exposed first, so the same unlucky 1% does not always take the risk.

## Deciding automatically: canary analysis

The core question is **"is the canary at least as good as the baseline?"** Compare like with like:

- Compare the canary to the **concurrent baseline** (stable pods *right now*), not to yesterday's numbers; time-of-day effects otherwise create false alarms and false passes. Netflix's Kayenta compares the canary against a freshly started baseline of the same size, so that instance age, cache warmth and JIT state do not bias the result.
- Use the **golden signals** (see [logging, metrics and tracing](/chapters/logging-metrics-tracing)): error rate (5xx), latency p50/p95/p99 (see [latency percentiles](/chapters/latency-percentiles)), traffic and saturation (CPU, memory, event-loop lag, DB connections).
- Add **business metrics**: checkout conversion, login success, payments completed, messages delivered. Many regressions return HTTP 200 and still break the product.
- Add **error budget** awareness: tie the abort threshold to your [SLO](/chapters/slos-slas-alerting), for instance abort if canary error rate exceeds baseline by 1 percentage point, or if p99 latency is more than 20% worse for 5 consecutive minutes.
- Mind **statistical power.** At 1% of 100 requests per second you have one request per second; a 0.1% error difference is invisible in noise for a long time. Either hold each step long enough, raise the step size, or use statistical tests (Mann-Whitney U as in Kayenta, or sequential tests) instead of eyeballing thresholds.

A simplified judge function:

```js
function judgeCanary(canary, baseline, { maxErrorDelta = 0.01, maxP99Ratio = 1.2, minRequests = 500 } = {}) {
  if (canary.requests < minRequests) return { verdict: 'wait', reason: 'not enough samples' };
  if (canary.errorRate - baseline.errorRate > maxErrorDelta)
    return { verdict: 'abort', reason: `error rate ${canary.errorRate} vs ${baseline.errorRate}` };
  if (canary.p99 > baseline.p99 * maxP99Ratio)
    return { verdict: 'abort', reason: `p99 ${canary.p99}ms vs ${baseline.p99}ms` };
  return { verdict: 'promote' };
}
```

Note the `wait` state: "no data" must never be read as "healthy".

## Automation: progressive delivery

Hand-driving a canary does not scale. **Progressive delivery** controllers run the loop for you:

- **Argo Rollouts** (Kubernetes): a `Rollout` resource with `steps: [setWeight: 5, pause, analysis, setWeight: 25, ...]`. `AnalysisTemplate`s query Prometheus or other providers and fail the rollout automatically.
- **Flagger**: works with Istio, Linkerd, NGINX, Gateway API and others; runs metric checks and webhooks per step and rolls back on failure.
- **Spinnaker + Kayenta** (Netflix, Google): automated canary analysis (ACA) scoring.
- **AWS CodeDeploy** canary and linear configs for ECS and Lambda (for example `Canary10Percent5Minutes`, `Linear10PercentEvery1Minute`) with CloudWatch alarms that trigger rollback. Lambda aliases support weighted traffic shifting between versions.

They plug into the [CI/CD pipeline](/chapters/ci-cd-pipelines) as the final stage: CI builds and tests, the controller does the progressive rollout.

```yaml
# Argo Rollouts, abbreviated
strategy:
  canary:
    steps:
      - setWeight: 5
      - pause: { duration: 10m }
      - analysis: { templates: [{ templateName: error-rate-vs-baseline }] }
      - setWeight: 25
      - pause: { duration: 30m }
      - setWeight: 50
      - pause: { duration: 30m }
```

## Mixed versions: the compatibility contract

For the whole rollout, v1 and v2 serve traffic against the same database, cache, queues and downstream services. Rules that follow:

1. **Schema changes are backward compatible** (expand/contract, see [database migrations](/chapters/database-migrations)). The canary may write rows v1 must read and vice versa.
2. **API contracts only add.** A new response field is fine; renaming or removing one breaks v1 callers or v1 consumers of v2's responses ([API versioning](/chapters/api-versioning)).
3. **Message formats are versioned.** v2 may publish events v1 consumers read, and the reverse ([delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers)).
4. **Cache entries are tolerant** of both shapes, or keys are versioned ([cache invalidation](/chapters/cache-invalidation-ttl)).
5. **Stickiness for stateful interactions.** A multi-step flow (checkout wizard) that alternates versions per request can produce inconsistent results. Use user-sticky routing or make steps version-agnostic.

Behaviour changes that are hard to run side by side (a pricing algorithm that must be consistent for a user) are better handled with a [feature flag](/chapters/feature-flags) and a deliberate rollout of that flag.

## Canary, blue-green, rolling, flags: how they relate

| Strategy | Traffic exposure | Rollback | Extra capacity | Main weakness |
|---|---|---|---|---|
| Rolling update | Grows as instances are replaced, uncontrolled percentage | Another rollout | Little | No pause-and-analyse gate by default |
| [Blue-green](/chapters/blue-green-deployment) | 0% then 100% | Instant flip | ~2x | All-or-nothing exposure |
| Canary | Gradual, controlled, measured | Withdraw weight | Small | Needs metrics and automation; longer-lived mixed versions |
| [Feature flag](/chapters/feature-flags) | Per user or percent, independent of deploys | Flip flag, no deploy | None | Flag debt, code-path combinations |

They compose well. Typical modern setup: deploy by canary for infrastructure-level safety, and ship risky *behaviour* behind a flag so it can be turned on, ramped and killed independently.

## Real-world examples

- **Facebook** has described rolling new code to employees first, then a small percentage of users, then everyone, with automatic health checks between stages (see the "Rapid release at massive scale" engineering post).
- **Netflix** open-sourced Kayenta, the automated canary analysis engine integrated with Spinnaker, which scores canary versus baseline metrics and gives a pass or fail.
- **Google** documents canarying in the SRE book chapter "Release Engineering" and in *The Site Reliability Workbook* chapter "Canarying Releases", including how to choose canary size and population, and how to detect failures.
- **Istio and Argo Rollouts** users commonly implement 5%/25%/50%/100% progressions with Prometheus-based analysis.
- **Mobile and desktop apps** use staged rollouts: Google Play staged rollout percentages and Apple phased release over 7 days are canary releases where you cannot roll back a binary on devices, only halt the rollout and ship a fix.
- **Cloud providers** deploy changes region by region and zone by zone ("one box, one AZ, one region") so a bad change hits a small part of the fleet first; see [multi-region deployment](/chapters/multi-region-deployment).

## Trade-offs

| Benefit | Cost |
|---|---|
| Small blast radius, bugs caught with real traffic | Need solid observability and alerting first |
| Evidence-based promotion, fewer judgement calls | Statistical subtlety at low volume; slow rollouts at low traffic |
| Withdrawing traffic is fast and does not require redeploying | Mixed versions for hours; every change must be compatible |
| Works with stateless services very naturally | Stateful systems (databases, stream processors) are much harder to canary |
| Combines with flags for behaviour-level control | More moving parts: router, controller, analysis templates |
| Cheap in capacity compared with blue-green | Debugging is harder when only some users hit a bug; version must be a label on every log, metric and trace |

Canaries are not worth it for tiny internal tools with 10 users, where the exposure percentage is meaningless. They are strongly worth it for high-traffic, user-facing services where a bad release is expensive.

## Common pitfalls

1. **Canary without metrics.** If you cannot tell canary from baseline health, you are guessing. Tag all telemetry with the version (`service.version`) before you start.
2. **Comparing against the wrong baseline.** Yesterday's numbers or the whole-fleet average introduces time-of-day and fleet-age bias. Compare to concurrent stable instances.
3. **Too little traffic, too short a window.** A 1% canary that sees 20 requests cannot prove anything. Set a minimum sample size and treat "no data" as "wait".
4. **Averages hide tail problems.** Mean latency can be flat while p99 doubles. Look at percentiles, and at errors per endpoint, not only global.
5. **Only watching technical metrics.** A bug that charges the wrong currency returns 200 OK. Include business KPIs.
6. **Random per-request routing for stateful flows.** Users bounce between versions mid-session and see inconsistent behaviour or hit session-format mismatches. Use sticky cohorts.
7. **Incompatible schema or message changes.** The canary writes data the stable version cannot parse, and rollback leaves corrupted or unreadable state. Make writes compatible first.
8. **A canary that never promotes.** Releases stuck at 5% for weeks mean permanent version skew. Time-box each step and finish the rollout.
9. **Ignoring non-HTTP effects.** The canary consumes from the same queue and its slow bug poisons messages, or it runs cron jobs twice. Account for background workers and schedulers.
10. **Cascading blame.** A downstream outage during the canary window looks like a canary regression (or hides one). Correlate with dependency health and keep the baseline comparison.

## Interview questions

**1. What is a canary release and why use it?**
A deployment strategy that routes a small, growing share of real traffic to the new version while the rest stays on the stable version, comparing metrics at each step. It limits the blast radius of defects that tests and staging missed, and gives evidence to promote or abort.

**2. How is it different from blue-green?**
Blue-green flips all traffic at once between two full environments, giving instant rollback but full exposure. Canary exposes gradually with automated analysis, giving smaller blast radius and real-traffic validation, at the cost of long-lived mixed versions and a need for strong metrics. They can be combined.

**3. How do you decide automatically whether the canary is healthy?**
Compare canary metrics with a concurrent baseline: error rate, latency percentiles, saturation and business metrics, with minimum sample sizes and thresholds or statistical tests, tied to the SLO. If a threshold is breached, abort; if data is insufficient, wait; otherwise advance.

**4. How do you route users to the canary?**
By weight at a load balancer, mesh or gateway; by cohort (internal users, region, tier, header); or by hashing a stable user ID into a bucket for stickiness. Sticky hashing avoids users flipping between versions and makes ramps monotonic.

**5. What breaks if you ignore mixed-version compatibility?**
Both versions share data stores and messaging. A non-backward-compatible schema change, an event format change or a removed API field will make one version fail on the other's data, and rollback may not recover. Use expand/contract and additive API changes.

**6. Your canary at 1% shows no errors. Can you safely go to 100%?**
Not necessarily. Low volume may hide problems; effects like lock contention, connection pool pressure, or memory growth appear only at scale or over time. Step up gradually with holds, check saturation and percentiles, and size the bake time to your traffic pattern.

**7. How do you canary a change that is a database schema migration or a stateful service?**
Hard to do with traffic splitting alone. Use backward-compatible migrations, roll them out ahead of the code, shadow or dual-write and compare, canary a single shard or replica, or use flags to switch read paths gradually. See database migrations.

**8. What is the role of feature flags in progressive delivery?**
Deployment puts code on servers; a flag controls whether users run it. Canary protects the deployment, flags protect the behaviour. Together you can ship dark, enable for staff, ramp to 1%, 10%, 100%, and kill instantly without redeploying.

**9. How do mobile apps do canaries?**
They cannot roll back an installed binary, so stores offer staged rollouts (Google Play percentage rollouts, Apple phased release). You halt the rollout when crash rates rise and ship a fix; server-side flags provide quicker mitigation.

**10. Which tools implement this on Kubernetes?**
Argo Rollouts and Flagger, driving weights on a service mesh, ingress or Gateway API, with metric checks against Prometheus or similar and automatic rollback.

## Further reading

- Google, *The Site Reliability Workbook*, chapter 16 "Canarying Releases".
- Google, *Site Reliability Engineering*, chapter 8 "Release Engineering".
- Danilo Sato, "CanaryRelease" (martinfowler.com bliki).
- Netflix Tech Blog, "Automated Canary Analysis at Netflix with Kayenta".
- Argo Rollouts and Flagger documentation (canary strategy, analysis templates).
- Jez Humble and David Farley, *Continuous Delivery*, chapter 10.

## Hands-on practice

Build a weighted router in Node.js that sends a small share of users to a buggy v2, then write an automated canary analysis that detects the regression and rolls back. This exercises the chapter's core idea: expose a small slice, compare its metrics with the baseline, and promote or abort on evidence.

### Setup

```bash
node --version   # v24.x
mkdir canary-lab && cd canary-lab && npm init -y
```

### Steps

1. Create `v1.js` (port 4001) and `v2.js` (port 4002) as `http` servers. v1 returns 200 always; v2 returns 500 for 15% of requests and adds 100 ms latency.
2. Create `router.js` (port 4000) that proxies requests to v1 or v2. Pick the version by hashing the `x-user-id` header into 100 buckets, so `bucket < canaryPercent` goes to v2 and a user stays on the same version (sticky).
3. Record per-version request count, error count and p95 latency in memory, and expose them at `/stats`.
4. Write `load.js` that sends 2,000 requests with 500 distinct user ids and prints the observed split.
5. Write `analyze.js` that reads `/stats` and applies a rule: abort if the canary error rate exceeds the baseline by more than 2 percentage points, or if its p95 is more than 1.5x the baseline. Otherwise print "promote".
6. Drive a rollout loop: 5%, 25%, 50%, 100%. At each step set `canaryPercent` via `POST /config`, run load, analyze, and either continue or reset to 0.
7. Run the loop once with the buggy v2 (it should abort at 5%) and once after fixing v2 (it should reach 100%).

### Done when

- [ ] At `canaryPercent = 5`, roughly 5% of distinct users reach v2, and each user always reaches the same version.
- [ ] The buggy v2 is aborted at the first step and the router sends 0% to it afterwards.
- [ ] The fixed v2 is promoted through all four steps.
- [ ] You can explain why 5% of 2,000 requests gives enough samples for a 15% error rate but not for a 0.5% one.

### Stretch

- Replace the fixed thresholds with a two-proportion z-test.
- Add a header override (`x-canary: always`) so testers can pin themselves to v2.
