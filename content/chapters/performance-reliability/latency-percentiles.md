---
title: Latency Percentiles (p50, p95, p99)
slug: latency-percentiles
category: performance-reliability
order: 10
must: false
xp: 10
summary: Why averages hide the pain, how to read and compute p50, p95 and p99, and how tail latency compounds across fan-out and queues.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Latency** is a distribution, not a number. The **average** is a poor summary because latency is skewed with a long tail: a few very slow requests barely move the mean but ruin real users' experience.
- **p50** (median): half of requests are faster. **p95**: 95% are faster, 1 in 20 is slower. **p99**: 1 in 100 is slower. **p99.9**: 1 in 1000. Higher percentiles describe the **tail**.
- The tail matters more than it looks: heavy users make many requests so most of them hit the tail, and a page that fans out to 50 backend calls hits *some* backend's p99 on about 40% of page loads.
- **Percentiles cannot be averaged.** The mean of per-instance p99s is not the fleet p99. Aggregate histograms (or raw buckets), then compute the percentile.
- Set [SLOs](/chapters/slos-slas-alerting) on percentiles ("99% of requests under 300 ms over 30 days"), measure at the client or edge, and beware coordinated omission when load testing (see [load testing](/chapters/load-testing)).

## What is a percentile

Sort N latency samples ascending. The p-th percentile is the value below which p% of samples fall. With 1000 requests, p99 is roughly the 990th fastest, so the 10 slowest are at or above it.

| Samples (ms) | 12 | 14 | 15 | 15 | 16 | 17 | 18 | 20 | 25 | 900 |
|---|---|---|---|---|---|---|---|---|---|---|
| Mean | 105 | | | | | | | | | |
| p50 | 16.5 | | | | | | | | | |
| p90 | 25 to 900 depending on the method | | | | | | | | | |

The mean (105 ms) describes *nobody*: nine requests took 12-25 ms and one took 900 ms. The median (16.5 ms) shows the typical user and a high percentile shows the outlier. Report them together.

Computing exactly (nearest-rank method) in Node.js:

```js
function percentile(sortedAsc, p) {            // p in (0, 100]
  if (sortedAsc.length === 0) return NaN;
  const rank = Math.ceil((p / 100) * sortedAsc.length); // 1-based nearest rank
  return sortedAsc[Math.max(rank, 1) - 1];
}

const samples = [12, 14, 15, 15, 16, 17, 18, 20, 25, 900].sort((a, b) => a - b);
console.log(percentile(samples, 50));  // 16  (nearest rank; interpolating methods give 16.5)
console.log(percentile(samples, 99));  // 900
```

Different tools use different interpolation, so tiny differences between systems are normal. What matters is sample size: **p99 from 50 samples is meaningless** (it is the maximum), and p99.9 needs thousands of samples per window to be stable.

## Why averages lie

1. **Skew.** Latency distributions are roughly log-normal with a heavy tail: caches hit (fast) or miss (slow), GC pauses, retries, lock contention, cold connections. Means are dominated by the tail but do not tell you about it.
2. **Bimodal behaviour.** A 95%-cache-hit service has two populations (2 ms and 80 ms). The mean (6 ms) is a value no request ever experienced.
3. **Averages cannot be alerted on usefully.** A regression that makes 2% of requests take 10 s hardly moves the mean.
4. **Users see their own experience**, not the mean. A user making 100 requests in a session almost surely experiences the p99 at least once (`1 - 0.99^100` = 63%).

```mermaid
flowchart LR
    subgraph Distribution
      A[Most requests<br/>fast: p50 = 40 ms] --> B[Slower group<br/>p95 = 180 ms]
      B --> C[Long tail<br/>p99 = 900 ms<br/>p99.9 = 4 s]
    end
    M[Average = 70 ms<br/>hides all of it]
```
*Figure: one service, one mean, three very different experiences. Report the percentiles.*

## Where tail latency comes from

- **Queueing.** As utilization approaches 100%, waiting time grows sharply (in an M/M/1 queue average time in system is `1 / (mu - lambda)`, which blows up as lambda approaches mu). Tail percentiles blow up even earlier. This is why 70-80% utilization is a common ceiling (see [load shedding](/chapters/load-shedding)).
- **Garbage collection, JIT, event-loop blocking.** A synchronous 200 ms task in Node.js delays every request that arrives during it (see [thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io)).
- **Cache misses and cold starts.** Misses go to the database; serverless cold starts add hundreds of ms (see [caching strategies](/chapters/caching-strategies), [serverless](/chapters/serverless), [cache stampede](/chapters/cache-stampede)).
- **Lock contention and slow queries**, e.g. a missing index on a rarely used filter (see [query optimization](/chapters/query-optimization)).
- **Network**: TCP retransmits (RTO of 200 ms+), DNS lookups, TLS handshakes on new connections, noisy neighbours.
- **Retries and timeouts**: a request that hits a timeout and is retried costs timeout + retry latency (see [timeouts, retries and circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
- **Background work**: compactions, backups, cron jobs, batch exports on shared resources.
- **Head-of-line blocking** behind a slow request on the same connection or thread.

## Tail at scale: fan-out amplification

If a request needs responses from N backends in parallel and each is slow with probability 1% (its p99 is slow), the probability that *at least one* is slow is `1 - 0.99^N`:

| Fan-out N | P(request sees a p99-slow backend) |
|-----------|------------------------------------|
| 1 | 1% |
| 10 | 9.6% |
| 50 | 39.5% |
| 100 | 63.4% |

So the backend's p99 becomes the page's *median-ish* latency at fan-out 100. This is the central result in Dean and Barroso's "The Tail at Scale" (Google, CACM 2013). Mitigations:

- **Hedged requests**: send the same request to a second replica if the first has not answered within, say, the p95 latency, and use the first response. Adds only about 5% extra load but cuts the tail dramatically. Requires idempotent reads (see [idempotency](/chapters/idempotency)).
- **Tied requests**, **canceling duplicates** once one replica starts.
- **Per-request deadlines** and returning partial results (see [graceful degradation](/chapters/graceful-degradation)).
- **Shrinking fan-out**: denormalize, batch, cache (see [normalization vs denormalization](/chapters/normalization-vs-denormalization), [backend for frontend](/chapters/backend-for-frontend)).
- **Isolating slow work** from the hot path (see [bulkhead pattern](/chapters/bulkhead-pattern)).

## Measuring correctly

**Histograms, not averages.** Applications record each request's duration into a histogram with fixed buckets (Prometheus histogram, for example `le="0.05"`, `0.1`, `0.25`, `0.5`, `1`, `2.5`) or a high-resolution structure (HdrHistogram, DDSketch, t-digest). Percentiles are then derived from the merged buckets. In Prometheus:

```promql
histogram_quantile(0.99,
  sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[5m])))
```

The `sum by (le)` merges all instances *before* the quantile. Calling `histogram_quantile` per instance and averaging the results is the classic wrong answer.

```js
// Node.js: record with prom-client; choose buckets around your SLO
const client = require('prom-client');
const latency = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'request latency',
  labelNames: ['route', 'status'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.3, 0.5, 1, 2.5, 5], // put a bucket edge AT the SLO (0.3)
});
// middleware: const end = latency.startTimer({ route }); res.on('finish', () => end({ status: res.statusCode }));
```

Points to remember:

- **Bucket resolution limits accuracy.** `histogram_quantile` interpolates linearly inside a bucket, so a p99 in the `0.5-1` bucket could be reported anywhere in that range. Put bucket boundaries around your SLO threshold.
- **Do not average percentiles**, and do not take the max of per-minute p99s and call it the daily p99. Sum the histograms.
- **Windows matter**: p99 over 1 minute is noisy for low traffic; over 30 days it hides short incidents. SLO windows are long, alert windows short (multi-window burn rates).
- **Measure where users are.** Server-side timings omit queueing in the load balancer, TLS, DNS and network. Record at the edge or from the client (Real User Monitoring) as well.
- **Include failures.** If errors return in 1 ms and you only chart successes, or if timeouts are dropped from the sample, the latency graph looks great during an outage. Track latency by status and count timeouts as slow.
- **Coordinated omission** (Gil Tene): a load generator that waits for each response before sending the next one *stops sending* during a stall, so the stall is under-represented and the percentiles flatter the system. Use open-loop (constant arrival rate) tools and correct for it (see [load testing](/chapters/load-testing)).

```mermaid
flowchart LR
    I1[Instance 1<br/>histogram] --> AGG[Merge buckets<br/>sum by le]
    I2[Instance 2<br/>histogram] --> AGG
    I3[Instance 3<br/>histogram] --> AGG
    AGG --> Q[histogram_quantile 0.99]
    Q --> SLO[Compare with SLO / alert]
    I1 -. "wrong: average of per-instance p99" .-> BAD[Misleading number]
```
*Figure: aggregate the distributions first, then take the percentile.*

## Which percentiles to use

- **p50**: typical experience; capacity planning and spotting broad regressions.
- **p90/p95**: "most users"; often used on dashboards.
- **p99**: common SLO target; catches the tail while still having enough samples. This is what the service owner should watch.
- **p99.9 and above**: matter for large fan-out, payment paths and infrastructure used by many callers, but need lots of traffic to estimate and cost more to improve.
- **max**: useful for debugging single events, not for SLOs.

A latency SLO usually has two thresholds, for example "p50 < 100 ms and p99 < 500 ms", so you can't pass by optimizing only one end. See [SLOs, SLAs and alerting](/chapters/slos-slas-alerting) and [logging, metrics and tracing](/chapters/logging-metrics-tracing) (traces explain *why* a particular slow request was slow; exemplars link histogram buckets to traces).

## Real-world examples

- **Google, "The Tail at Scale"**: hedged and tied requests cut the 99.9th percentile of a BigTable read benchmark from about 1800 ms to 74 ms while adding about 2% extra requests (figures from the paper, order-of-magnitude is what to remember).
- **Amazon** has long reported that every extra 100 ms of latency measurably costs sales, and measures at p99.9 for core services in its Dynamo paper (SLAs "at the 99.9th percentile of the distribution" rather than the mean), for the reason that the heaviest customers experience the slowest requests.
- **Prometheus/Grafana, Datadog, CloudWatch** all expose p50/p95/p99, in different ways: CloudWatch percentile statistics (for example `p99`), Datadog DDSketch (relative-error guarantees), Prometheus histograms with `histogram_quantile`.
- **HdrHistogram** (Gil Tene) records latencies across many orders of magnitude with fixed relative error; used by wrk2, Cassandra tools and JVM tooling.
- **Cloudflare, Fastly, CDNs** report time-to-first-byte percentiles by region, because averages mix cache hits (few ms) with origin fetches (hundreds).

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Fixed-bucket histograms (Prometheus) | Cheap, mergeable across instances | Accuracy limited by bucket edges; need good bucket design |
| Sketches (DDSketch, t-digest, HdrHistogram) | Accurate percentiles, mergeable, bounded error | Extra library and storage format |
| Raw samples | Exact | Memory and storage grow with traffic; fine for load-test runs, not for production at scale |
| Client-side summaries (pre-computed quantiles) | Cheap query | **Not aggregatable** across instances |
| Chasing p99.9 | Better worst-case experience | Expensive (hedging, over-provisioning, isolation) with diminishing returns |
| Hedged requests | Cuts the tail | Extra load; only for idempotent calls |

## Common pitfalls

- **Reporting only the average** or only p50.
- **Averaging percentiles** across instances, regions or time windows.
- **Too few samples** for the percentile asked: a p99.9 over 200 requests is just the max.
- **Poor bucket layout** (one bucket from 1 s to infinity) making the p99 unknowable.
- **Server-only measurements** that miss queueing before the app and network time.
- **Dropping errors and timeouts** from latency data (survivorship bias).
- **Coordinated omission** in benchmarks.
- **Confusing latency with response time or service time.** Service time is time being processed; response time includes waiting; users see response time.
- **High-cardinality labels** (per-user, per-URL with ids) that explode metric storage. Label by route template, not raw path.
- **Optimizing the mean** (a faster average cache) while the p99 stays dominated by something else.

## Interview questions

### Q: Why is p99 more useful than the average for latency?

Latency is skewed and long-tailed, so the mean is dominated by neither the typical nor the worst experience. p99 tells you what 1 in 100 requests suffers, and since users and pages make many requests, that is frequently what they actually experience. Averages also hide regressions that affect only a minority of requests.

### Q: Why can't you average p99s from multiple servers?

A percentile is not a linear statistic; the p99 of a union is not a function of the individual p99s (busy and idle servers would be weighted equally, for instance). Merge the underlying histograms (sum buckets) and compute the quantile from the merged distribution.

### Q: A page calls 40 services in parallel, each with p99 = 200 ms. What is the likely page latency?

The chance that at least one call is in its slowest 1% is `1 - 0.99^40`, about 33%, so a third of page loads are at least as slow as 200 ms, much worse than a single call suggests. Options: hedged requests, deadlines with partial results, caching, reducing fan-out, and improving the per-service tail, since it scales with N.

### Q: What is coordinated omission?

A measurement error where the load generator waits for each response before sending the next request, so during a stall it sends fewer requests and records fewer slow samples. The reported percentiles look better than what an open-loop arrival of real users would see. Fix with constant-rate (open-loop) generators or latency correction (wrk2, k6 arrival-rate executors, HdrHistogram corrected recording).

### Q: How would you set a latency SLO?

Pick user-centred, measured-at-the-edge targets on percentiles, for example 99% of requests under 300 ms over 30 days, plus a median target. Base them on current performance and what users need, set bucket edges at the SLO, and alert on error-budget burn rate rather than on each spike. Exclude nothing silently: count timeouts as bad events.

### Q: What increases p99 but not p50?

GC pauses, cache misses, cold starts, lock contention, retries after timeouts, noisy neighbours, compaction, and queueing at high utilization. They affect a minority of requests. Because they are rare, profiling averages will not find them; use traces for slow requests and per-route histograms.

### Q: How many samples do you need for a stable p99?

Rule of thumb: at least ~100 observations above the percentile you care about, so around 10,000 samples for a p99 and 100,000 for p99.9 in the measurement window; otherwise a handful of requests decide the value.

## Further reading

- Jeffrey Dean and Luiz Barroso, "The Tail at Scale", Communications of the ACM, 2013.
- Gil Tene, "How NOT to Measure Latency" (talk) and HdrHistogram documentation.
- Prometheus docs, "Histograms and summaries".
- DeCandia et al., "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007), on 99.9th percentile SLAs.
- Google SRE Book, chapter "Monitoring Distributed Systems" (the four golden signals; latency distributions).
- Datadog, "DDSketch: a fast and fully-mergeable quantile sketch".

## Hands-on practice

Generate a realistic latency distribution, measure it properly, and show how the mean hides the tail. This is the chapter's core idea: percentiles describe what users feel, and averages and averaged percentiles mislead.

### Setup

```bash
mkdir latency-lab && cd latency-lab && npm init -y
node --version   # 24.x
```

Use `node:http`, `node:perf_hooks` and `npx autocannon`.

### Steps

1. Write `server.js` whose `GET /` sleeps 20 ms 97% of the time, 300 ms 2.5% of the time and 1500 ms 0.5% of the time.
2. Run `npx autocannon -c 20 -d 30 --json http://localhost:3000 > run.json` and read mean, p50, p90, p99, p99.9 from the output.
3. Write `pctl.js` with `function percentile(sorted, p)` using the nearest-rank method, and compute percentiles from raw per-request durations you log in the server with `performance.now()`. Check your numbers agree with autocannon.
4. Fan out: write `GET /page` that calls `/` 10 times in parallel and waits for all. Predict the fraction of pages that hit at least one slow call (`1 - 0.97**10` and so on), then measure it.
5. Split your samples into two halves of unequal size and show that the average of the two p99 values differs from the p99 of the combined samples.
6. Write down in `FINDINGS.md` which percentile you would put in an SLO for `/` and for `/page`, and why.

### Done when

- [ ] Mean is below 60 ms while p99 or p99.9 is more than 10 times higher.
- [ ] Your own percentile function matches autocannon within rounding.
- [ ] The measured fraction of slow `/page` responses is close to your prediction.
- [ ] You have shown, with numbers, why averaging percentiles is wrong.

### Stretch

- Reimplement the recorder as a fixed-bucket histogram so percentiles can be merged across processes.
- Rerun with `-R 100` (fixed rate) and discuss coordinated omission against the default closed loop.
