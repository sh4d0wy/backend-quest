---
title: SLOs, SLAs & Alerting
slug: slos-slas-alerting
category: devops-observability
order: 2
must: false
xp: 10
summary: Define reliability as a measurable target (SLI, SLO, SLA), spend the error budget deliberately, and alert on user pain instead of noise.
readingMinutes: 14
exercises: []
---

## TL;DR

- **SLI** (indicator) is a measurement of service quality, such as the fraction of requests that succeed under 300 ms. **SLO** (objective) is the internal target for that SLI, such as 99.9% over 30 days. **SLA** (agreement) is the contractual promise to customers, with penalties, and is usually *looser* than the SLO.
- 100% reliability is the wrong target: it is infinitely expensive and users cannot tell the difference past a point. The gap between 100% and the SLO is the **error budget**, which you are allowed to "spend" on releases and experiments.
- **Alert on symptoms that hurt users** (burn of the error budget), not on causes (CPU 85%). Every page must be urgent, actionable and need a human.
- The modern recipe is **multi-window, multi-burn-rate alerts**: page when the budget is burning fast, ticket when it is burning slowly.
- Alert fatigue is a reliability problem: noisy pagers make people ignore the real one.

## Definitions

```mermaid
flowchart LR
    SLI["SLI: measured ratio, e.g. good requests / total requests"] --> SLO["SLO: internal target, e.g. 99.9% over 30 days"]
    SLO --> SLA["SLA: contract with customers, e.g. 99.5% or credits are owed"]
    SLO --> EB["Error budget = 100% - SLO = 0.1%"]
    EB --> POL["Error budget policy: freeze launches when spent"]
```

*Figure: SLIs are measured, SLOs set targets on them, SLAs are the weaker external promise, and the error budget turns the SLO into a decision tool.*

- **SLI**: a quantitative measure, nearly always a ratio `good events / valid events`. Good SLIs reflect what users experience: availability (non-5xx responses), latency (served under a threshold), correctness/freshness, durability, throughput.
- **SLO**: a target for an SLI over a window, for example "99.9% of requests to `/checkout` succeed in under 500 ms, measured over a rolling 28 days".
- **SLA**: a business and legal commitment, with consequences (service credits, refunds). Set it with margin: if your SLA is 99.5%, run an SLO of 99.9% so you notice trouble *before* you owe money. Cloud examples: many managed services publish 99.9% to 99.99% SLAs with credits.

## Choosing good SLIs

Measure **at the closest point to the user** that you control: load balancer or gateway logs beat per-service internals, because they include failures inside the load balancer's reach (no healthy backends). Principles:

- Pick **a few** SLIs per user journey (login, search, checkout), not 40.
- Use ratios, and define "valid events" carefully (exclude client 4xx caused by bad input; include timeouts).
- Latency SLIs use **thresholds on distributions** ("95% under 300 ms and 99% under 1 s"), not averages. See [latency percentiles](/chapters/latency-percentiles).
- Count what the user sees. A 200 with an empty page caused by a failed downstream call is still bad: that is where synthetic probes and correctness checks help.

Example PromQL for an availability SLI:

```text
sum(rate(http_requests_total{route="/checkout",status!~"5.."}[5m]))
/
sum(rate(http_requests_total{route="/checkout"}[5m]))
```

## Error budgets

The arithmetic is simple and worth memorizing:

| SLO | Allowed downtime / 30 days | Per year |
|-----|----------------------------|----------|
| 99% | 7 h 12 min | 3.65 days |
| 99.9% ("three nines") | 43 min | 8.8 h |
| 99.95% | 21.6 min | 4.4 h |
| 99.99% ("four nines") | 4.3 min | 52.6 min |
| 99.999% | 26 s | 5.3 min |

Each extra nine costs roughly an order of magnitude more effort (redundancy, multi-region, slower releases). Also, your availability is bounded by your dependencies: serial dependencies **multiply** (three 99.9% services in series give about 99.7%). See [fault tolerance and failover](/chapters/fault-tolerance-failover).

The **error budget** is `1 - SLO`. With 99.9% over 30 days and 10 million requests, you may fail 10,000 requests. The budget aligns incentives between product (wants features) and operations (wants stability): while there is budget, ship fast; when it is spent, an **error budget policy** says what happens (freeze risky launches, spend the sprint on reliability, escalate). This replaces opinion fights with data.

## Alerting philosophy

An alert should exist only if it is:

1. **Actionable**: a human can do something right now.
2. **Urgent**: it cannot wait until morning (otherwise it is a ticket or dashboard item).
3. **Symptom-based**: it describes user-visible impact ("checkout error rate high"), not a possible cause ("CPU high"). Cause metrics belong on dashboards for diagnosis.
4. **Linked to a runbook** describing first steps.

Page vs ticket vs log: pages wake people up; tickets are reviewed in business hours; everything else is a dashboard. A rule of thumb from SRE practice is to keep pages to at most a couple per on-call shift, because anything more erodes attention.

### Why naive threshold alerts fail

"Error rate above 1% for 5 minutes" has two problems. It is **noisy** at low traffic (2 errors out of 100 requests trips it) and it is **blind to slow burns** (a steady 0.5% error rate never alerts but eats a 99.9% budget five times faster than allowed).

### Burn rate

**Burn rate** is how fast you consume budget relative to the "exactly on budget" pace. Burn rate 1 means you would use exactly the whole budget by the end of the window. With a 99.9% SLO over 30 days, a 1.44% error rate is a burn rate of 14.4 (1.44 / 0.1), which would exhaust the budget in about 2 days (30 / 14.4).

The Google SRE Workbook recommends **multi-window, multi-burn-rate** alerts:

| Severity | Burn rate | Long window | Short window | Budget consumed | Action |
|----------|-----------|-------------|--------------|-----------------|--------|
| Page | 14.4 | 1 h | 5 min | 2% | Wake someone |
| Page | 6 | 6 h | 30 min | 5% | Wake someone |
| Ticket | 1 | 3 days | 6 h | 10% | Handle in work hours |

The **short window** makes the alert reset quickly once the problem is fixed (so it does not keep paging after recovery); the **long window** ensures the problem is significant, not a blip.

```yaml
# Prometheus alert rule: fast burn for a 99.9% SLO
groups:
- name: checkout-slo
  rules:
  - alert: CheckoutErrorBudgetFastBurn
    expr: |
      (sum(rate(http_requests_total{route="/checkout",status=~"5.."}[1h]))
         / sum(rate(http_requests_total{route="/checkout"}[1h]))) > (14.4 * 0.001)
      and
      (sum(rate(http_requests_total{route="/checkout",status=~"5.."}[5m]))
         / sum(rate(http_requests_total{route="/checkout"}[5m]))) > (14.4 * 0.001)
    labels: { severity: page }
    annotations:
      summary: "Checkout burning error budget 14x too fast"
      runbook: "https://runbooks.example.com/checkout-errors"
```

```mermaid
flowchart TD
    M["Metrics: error ratio per window"] --> E{"Burn rate above threshold in BOTH windows?"}
    E -- "no" --> OK["No alert"]
    E -- "yes, fast burn" --> P["Page on-call (Alertmanager to PagerDuty)"]
    E -- "yes, slow burn" --> T["Open ticket"]
    P --> R["Runbook, mitigate (rollback, failover), then post-mortem"]
```

*Figure: alerting decision flow driven by burn rate over two windows, routing to page or ticket.*

## Alert routing and hygiene

- **Alertmanager** (Prometheus), PagerDuty or Opsgenie handle **grouping** (one page for 50 related alerts), **deduplication**, **inhibition** (suppress downstream alerts when the root one fires), **silences** during maintenance, and **escalation** policies (page secondary after 10 minutes unacknowledged).
- Use **`for:` durations** and sensible windows to avoid flapping.
- Review alerts after each incident and monthly: which fired without action? Delete or downgrade them. Track pages per shift as a team health metric.
- **Blameless post-mortems** turn incidents into lasting fixes: timeline, impact against the SLO, root causes and contributing factors, action items with owners.

## Real-world examples

- **Google SRE** popularized SLOs and error budgets; the SRE book and workbook are the canonical references, including the burn-rate alerting table above.
- Cloud providers publish SLAs (for example 99.99% for multi-AZ managed databases) with credits as the remedy, which is a *financial* remedy, not a guarantee of uptime.
- Many teams run **internal SLOs stricter than their SLAs**, and tools such as Sloth and Pyrra generate Prometheus recording and alert rules from a short SLO spec.
- Dependency SLOs: an internal platform team may publish "99.95% for the queue service" and product teams build their own SLOs on top, accounting for it.

## Trade-offs

| Decision | Pros | Cons |
|----------|------|------|
| Tighter SLO (more nines) | Happier users, fewer incidents | Exponentially costlier; slows feature work |
| Looser SLO | Faster delivery, cheaper | More user-visible failures |
| Rolling window | Smooth, no cliff at month-end | Harder to reason about "this month" |
| Calendar window | Matches SLA reporting periods | Budget resets encourage risky launches early in the period |
| Symptom alerts only | Low noise, user-aligned | Less early warning; keep cause alerts as low-priority tickets for things like disk filling |
| Many SLOs | Fine-grained coverage | Attention overload; pick few per journey |

## Common pitfalls

- **Setting SLO = SLA** (no margin), so the first incident means paying credits.
- **Targeting 100%**, which is unattainable and makes every deploy a crisis.
- **Averages as SLIs**: they hide the tail.
- **Measuring from inside the service only**: you miss failures upstream of your process (DNS, load balancer, TLS).
- **Alerting on causes** (CPU, memory, a single pod restart) which pages people with no user impact.
- **No runbook**: the page arrives and nobody knows the first step.
- **Never enforcing the error budget policy**, so the SLO is decoration.
- **Ignoring dependency math**: promising 99.99% on top of a 99.9% dependency with no fallback.
- **Alert fatigue**: dozens of noisy alerts train responders to mute the channel.

## Interview questions

### Q: Explain SLI, SLO and SLA with an example.

For a checkout API: the SLI is the proportion of `POST /checkout` requests that return non-5xx in under 500 ms. The SLO is 99.9% of those over a rolling 28 days. The SLA is what we promise customers contractually, say 99.5% monthly, with service credits if we miss it. The SLO is stricter than the SLA so we get an internal warning before a contractual breach.

### Q: What is an error budget and how is it used?

It is `1 - SLO`, the amount of unreliability we are allowed. At 99.9% that is about 43 minutes of full outage per 30 days or 0.1% of requests. While budget remains, teams can ship and experiment. When it is exhausted, the error budget policy kicks in: pause feature launches, prioritize reliability work. It makes the product-versus-stability trade-off explicit and data-driven.

### Q: How do you decide what to page on?

Page only for urgent, actionable, user-impacting symptoms, ideally expressed as error-budget burn. Causes go to dashboards for diagnosis, and non-urgent problems become tickets. Each page has a runbook. If an alert fires and nobody does anything, delete or downgrade it.

### Q: What is burn rate and what is multi-window alerting?

Burn rate is the error rate divided by the allowed error rate, so burn 1 uses exactly the budget over the window. Multi-window alerting requires a high burn over a long window (significance) and a short window (still happening now). Combine tiers: fast burn pages, slow burn files a ticket. It gives fast detection of big outages, detection of slow leaks, and low false positives.

### Q: Your service depends on three services each with 99.9% availability. What can you promise?

If the dependencies are hard serial dependencies, roughly 0.999 cubed, about 99.7%, before counting your own failures. To promise more you reduce coupling: caching, graceful degradation, fallbacks, timeouts and retries with [circuit breakers](/chapters/timeouts-retries-circuit-breakers), or redundant providers.

### Q: Why measure latency SLOs with percentiles or thresholds instead of the mean?

Users experience individual requests. The mean can look fine while 1% of requests take many seconds, and in systems that fan out to many backends the tail dominates. A threshold SLI ("99% under 1 s") maps directly to user pain and to a budget.

### Q: How do you reduce alert fatigue?

Alert on symptoms, use burn-rate windows rather than raw thresholds, group and deduplicate, inhibit downstream alerts, require runbooks, review every page in retros, and delete alerts that are not acted on. Measure pages per on-call shift as a health metric.

## Further reading

- Google, *Site Reliability Engineering*, chapters on SLOs and "Being On-Call"; *The Site Reliability Workbook*, "Alerting on SLOs".
- Prometheus Alertmanager documentation (grouping, inhibition, routing).
- Related chapters: [logging, metrics and tracing](/chapters/logging-metrics-tracing), [health checks](/chapters/health-checks), [disaster recovery](/chapters/disaster-recovery), [load testing](/chapters/load-testing).

## Hands-on practice

Turn a request log into SLIs, an SLO and an error budget, then implement multi-window burn-rate alerting in Node.js and see when it pages. This exercises the chapter's core idea: alert on how fast you are consuming the error budget, not on raw error spikes.

### Setup

```bash
node --version   # v24.x
mkdir slo-lab && cd slo-lab && npm init -y
```

### Steps

1. Write `gen.js` that creates a synthetic 30-day log of requests, one record per minute with `total`, `errors` and `slowOver300ms` counts. Use about 1,000 requests per minute, a baseline error rate of 0.05%, and inject two incidents: a 10-minute outage at 50% errors on day 12, and a slow leak at 0.5% errors for 6 hours on day 20.
2. Define two SLIs in `slo.js`: availability (non-5xx / total) and latency (requests under 300 ms / total).
3. Set the SLO at 99.9% over 30 days. Compute the error budget in requests and the share consumed so far.
4. Compute burn rate for any window as `windowErrorRate / (1 - SLO)`.
5. Implement the pair of alerts: page when burn rate over 1 hour is above 14.4 AND over 5 minutes is above 14.4. Open a ticket when the 6 hour burn rate is above 1 and the 30 minute is above 1. Replay the log minute by minute and print when each alert would fire.
6. Compare with a naive alert, "error rate above 1% for 1 minute", and count its pages.
7. Write `SLO.md` with the SLI definitions, SLO target, budget policy (what you do when the budget is exhausted) and a one-line owner for each alert.

### Done when

- [ ] The script prints the remaining error budget for the 30 days as a percentage.
- [ ] The day-12 outage pages within a few minutes and clears soon after it ends.
- [ ] The slow leak on day 20 raises a ticket but not a page.
- [ ] You can explain why the 5-minute window is paired with the 1-hour window (fast reset after recovery).

### Stretch

- Translate the burn-rate rule into a Prometheus alerting rule expression.
- Add a latency SLO and see which incident each SLI catches.
