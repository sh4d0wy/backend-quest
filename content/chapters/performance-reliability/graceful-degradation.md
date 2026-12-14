---
title: Graceful Degradation
slug: graceful-degradation
category: performance-reliability
order: 3
must: false
xp: 10
summary: When parts of the system fail or overload, keep the core working with reduced functionality instead of failing completely.
readingMinutes: 10
exercises: []
---

## TL;DR

- **Graceful degradation** means that when a component fails or capacity runs out, the system keeps serving the **most important functionality**, possibly with stale, partial or simplified results, rather than returning errors for everything.
- It is a *design decision made in advance*: for each dependency, ask "what do we do when this is down?" and have an answer that is better than a 500.
- Common techniques: **cached or stale data**, **default / static fallbacks**, **disabling non-essential features** (feature flags, kill switches), **partial responses**, **queueing work for later**, **read-only mode**, and **shedding low-priority traffic**.
- It relies on the other reliability tools: [timeouts and circuit breakers](/chapters/timeouts-retries-circuit-breakers) detect failure fast; [bulkheads](/chapters/bulkhead-pattern) contain it; [load shedding](/chapters/load-shedding) decides what to drop.
- Degraded modes must be **tested** and **visible** (metrics, alerts). An untested fallback is a second, hidden outage.

## Core vs non-core

The first step is classifying what your product actually needs. On an e-commerce page:

| Feature | Criticality | If its dependency fails |
|---------|-------------|-------------------------|
| Product details, price, add to cart | Core | Must work; otherwise page is useless |
| Checkout and payment | Core | Fail clearly, or queue the order for later confirmation |
| Recommendations ("you may also like") | Optional | Hide the section or show generic bestsellers |
| Reviews | Optional | Show cached summary or hide |
| Personalised banner | Optional | Show default banner |
| Analytics / tracking | Fire-and-forget | Drop or buffer; never block the page |

A request that depends on ten services must not have availability equal to the *product* of all ten (ten services at 99.9% each is about 99.0%). By making most of them optional, availability tracks the core path only.

```mermaid
flowchart TD
    R[Request: product page] --> C{Core data available?}
    C -- no --> E[Return clear error / maintenance page]
    C -- yes --> REC{Recommendations ok within 150ms?}
    REC -- yes --> P1[Personalised recommendations]
    REC -- no --> CACHE{Cached copy?}
    CACHE -- yes --> P2[Stale recommendations]
    CACHE -- no --> P3[Generic bestsellers or hide section]
    P1 --> OUT[200 page]
    P2 --> OUT
    P3 --> OUT
```
*Figure: a degradation ladder for one optional feature. Each rung is a worse but still useful answer.*

## Techniques

### 1. Serve stale or cached data

If the source is down, return the last known good value, marked as stale. Many caches support `stale-if-error` (HTTP, see [HTTP Caching](/chapters/http-caching)) or "serve stale while revalidating". For data that changes slowly (catalogue, config, exchange rates) this is almost free. See [Caching Strategies](/chapters/caching-strategies).

### 2. Defaults and static fallbacks

Return a safe default: an empty recommendations list, a generic banner, the last-known feature flags, a precomputed "top 10" file in object storage. Fallbacks should depend on *nothing* that shares the failing component's fate.

### 3. Turn features off

Feature flags and kill switches (see [Feature Flags](/chapters/feature-flags)) let operators, or automation, disable expensive or failing features in seconds without a deploy. Examples: disable search suggestions, comments, image processing, or "export to CSV" during an incident to protect the core.

### 4. Partial responses

An aggregate endpoint calling five services can return what it has plus an explicit marker for what is missing.

```js
async function homePage(userId) {
  const settled = await Promise.allSettled([
    withTimeout(getProfile(userId), 300),
    withTimeout(getRecommendations(userId), 150),
    withTimeout(getBanner(userId), 150),
  ]);
  const [profile, recs, banner] = settled;
  if (profile.status === 'rejected') throw profile.reason; // core: fail
  return {
    profile: profile.value,
    recommendations: recs.status === 'fulfilled' ? recs.value : [],   // optional
    banner: banner.status === 'fulfilled' ? banner.value : DEFAULT_BANNER,
    degraded: settled.some((s) => s.status === 'rejected'),
  };
}

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref())]);
```

`Promise.allSettled` is the idiom: one failure does not reject the whole group. Note that `withTimeout` only stops waiting; pass an `AbortSignal` where possible so the work is cancelled too.

### 5. Defer the work

If a write cannot be completed synchronously, accept it and process later: enqueue the email, the report, even the order confirmation (see [Async Processing & Background Jobs](/chapters/async-processing-background-jobs)). The user sees "we received your order"; the system catches up when the dependency returns. This needs idempotent processing.

### 6. Read-only mode

When the primary database is failing over or overloaded, keep serving reads from replicas or cache and reject writes with a clear message. Better than a dead site, especially for content and browsing products.

### 7. Reduce quality, not availability

Lower image resolution, skip personalisation, cut page size, return fewer search results, use a cheaper ranking model, shorten video bitrate. Under load, trade accuracy for latency.

### 8. Shed low-priority load

When capacity is truly exhausted, reject the least important requests early (bots, batch, free tier, background refreshes) so critical traffic still succeeds. See [Load Shedding](/chapters/load-shedding) and [Rate Limiting](/chapters/rate-limiting).

```mermaid
stateDiagram-v2
    [*] --> Normal
    Normal --> Degraded1: dependency errors or latency over threshold
    Degraded1 --> Degraded2: load still rising
    Degraded2 --> ReadOnly: primary unavailable
    Degraded1 --> Normal: recovered
    Degraded2 --> Degraded1: load drops
    ReadOnly --> Degraded2: primary back
    Normal: Normal - all features
    Degraded1: L1 - optional features off, stale caches
    Degraded2: L2 - low-priority traffic shed
    ReadOnly: Read-only - writes queued or rejected
```
*Figure: a system with named degradation levels, entered and left automatically or by an operator switch.*

## Designing it properly

- **Decide per dependency**, in design review: what is the fallback, and who owns it?
- **Make fallbacks cheap and independent**. A fallback that calls the same failing service, or a heavy database, adds load to the failure.
- **Tell the client**. Include a flag in the response (`degraded: true`, a header) so UIs can show "recommendations are unavailable" and so metrics can count it.
- **Recover automatically** with hysteresis: don't flap between modes. Breakers with half-open probing do this.
- **Test it**. Run game days and fault injection; disable each dependency in staging and verify the page still renders. Netflix's Chaos Monkey exists for this reason.
- **Alert on degraded rate**, not only on errors. A system silently serving fallbacks for a week is an outage nobody noticed.

## Real-world examples

- **Netflix**: if the personalised recommendation service fails, the UI falls back to a generic, cached popular list; the app keeps playing video.
- **Amazon**: the "shopping cart must always accept adds" principle behind Dynamo favoured availability over strict consistency.
- **Twitter/X, Facebook** during overloads: disable heavy features (e.g., image previews, "who to follow") to protect timeline reads.
- **CDNs**: "serve stale on origin error" keeps websites up while the origin is down.
- **Banking apps**: show cached balance with an "as of" timestamp when the core system is unreachable, and queue transfers.

## Trade-offs

| Benefit | Cost |
|---------|------|
| Higher perceived availability, fewer incidents become outages | Extra code paths, each needing tests and maintenance |
| Protects the core during overload | Users may see stale, incomplete or lower-quality data |
| Buys time for recovery | Fallbacks can mask real problems if not monitored |
| Cheap business continuity | Product decisions needed: what is acceptable staleness or omission? |

Staleness is a **consistency trade-off** (see [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency)): showing a 5-minute-old price may be fine on a listing page but not at payment.

## Common pitfalls

- **Fallback never exercised**, so it has a bug, or relies on config that does not exist in production.
- **Fallback depends on the failing thing** (for example the cache is populated by the same service).
- **Silent degradation**: no metric, no alert, no user hint.
- **Degrading the wrong things**: removing core functionality while keeping decoration.
- **Stale data where correctness matters**: balances at withdrawal, inventory at reservation, permissions checks. Failing closed is right for authorization.
- **Retry plus fallback loops** that amplify load; combine with breakers.
- **No way back**: modes that stick after recovery.

## Interview questions

### Q: What is graceful degradation and how does it differ from fault tolerance?

Fault tolerance masks a failure so users see no difference (replicas, failover; see [Fault Tolerance & Failover](/chapters/fault-tolerance-failover)). Graceful degradation accepts that something is lost and keeps a reduced but useful service, for failures you cannot fully mask or loads you cannot fully serve.

### Q: Give examples of fallbacks for a failing recommendations service.

Cached results from the last success, a precomputed popular-items list, a static default, or hiding the widget. Choose via a timeout (100 to 200 ms) so a slow service does not slow the page, and flag the response as degraded for metrics.

### Q: How do you decide what is core and what is optional?

Tie it to the user journey and revenue: what is the minimum for the user to accomplish their primary goal (browse, buy, pay)? Everything else gets a timeout, a fallback and, ideally, a kill switch. Product, not only engineering, makes this call.

### Q: How do you keep fallbacks trustworthy?

Keep them simple and independent of the failing component, test with fault injection and game days, run canary checks that exercise fallback paths, and alert on degraded-mode rate.

### Q: Should an authorization service failure degrade gracefully?

Generally no: fail closed. Returning data on "unknown" permission is a security hole. Degrade the experience, not the guarantees: use short-lived cached decisions only if the security model explicitly allows it.

## Further reading

- AWS Well-Architected Reliability Pillar, "Implement graceful degradation to transform applicable hard dependencies into soft dependencies".
- AWS Builders' Library, "Avoiding fallback in distributed systems".
- Google SRE Book, "Addressing Cascading Failures" (graceful degradation section).
- Michael Nygard, *Release It!*, stability patterns.
- Netflix Tech Blog, "Fault Tolerance in a High Volume, Distributed System".

## Hands-on practice

Build an endpoint that composes several upstream calls and keeps returning useful (reduced) responses when non-core pieces fail. This exercises the chapter's core idea: classify core versus non-core features and decide a fallback for each.

### Setup

```bash
mkdir degrade-lab && cd degrade-lab && npm init -y
node --version   # 24.x
```

Use `node:http` and `fetch` with `AbortSignal.timeout`.

### Steps

1. Write `upstreams.js` with three fake services: `/product` (core), `/recommendations` and `/reviews` (non-core). Each can be made to fail or sleep through an env var or a `POST /chaos` toggle.
2. Write `GET /page/:id` in `api.js` that calls all three in parallel with `Promise.allSettled`. Give each its own timeout (core 800 ms, non-core 150 ms).
3. If a non-core call fails, return the page with a fallback: cached last-good value, a static default list, or `null` plus a `degraded: ["reviews"]` field in the JSON.
4. If the core call fails, return `503` with a clear error body.
5. Add a `GET /health` that stays `200` while only non-core parts are down.
6. Turn the chaos toggles on one by one and record the status code, body and latency in a table.
7. Run `npx autocannon -c 20 -d 10 http://localhost:3000/page/1` with recommendations down and compare p99 with a version that has no timeouts.

### Done when

- [ ] With recommendations or reviews down, `/page/1` still returns `200` and lists them under `degraded`.
- [ ] With the core service down you get a `503`, not a half-empty `200`.
- [ ] Response time with a hung non-core service is bounded by its timeout, not by the hang.
- [ ] Your table documents every failure combination and the user-visible result.

### Stretch

- Add a feature flag to switch recommendations off manually during an incident.
- Serve stale cached values and mark them with an `age` field.
