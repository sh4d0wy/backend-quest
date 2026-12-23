---
question: "Your booking API answers 99.95% of requests correctly. Is that good? Who decides, and what do you do when the budget for the month is gone? Why is an alert on 'error rate above 1% for 5 minutes' both too noisy and too slow, and what do two burn-rate windows fix?"
---

You will write down the reliability promise of the platform as numbers, and turn it into alert rules that you test without running any server. Read [SLOs, SLAs & Alerting](/chapters/slos-slas-alerting) first. This task needs the metric `http_requests_total{method,route,status}` from the logging task. It builds nothing in the server and needs no running stack, only Docker. This is a stretch task.

### What to build

**1. `docs/slo.md`.** One page with these headings: `## SLIs`, `## SLOs`, `## Error budget`, `## Alerts`. It states:

- Booking success: of the `POST /v1/bookings` requests, 99.9% must not answer `5xx`, over 30 days. A `4xx` is a correct answer and does not count against you. Say why.
- Seat map: 95% of `GET /v1/shows/{id}/seats` requests are answered in under 300 ms over 30 days. Write the PromQL of the SLI, with the histogram bucket `le="0.3"` from the logging task.
- The error budget of the booking SLO in minutes of full outage per 30 days, and in requests for a day with 100000 bookings. Show the arithmetic.
- What the team does when the budget is spent (for example freeze risky releases) and who decides. Say how this differs from an SLA, which is a contract with a penalty and is always looser than the SLO.

**2. `monitoring/alerts.yml`**, a Prometheus rules file with multi-window burn-rate alerts for the booking SLO. The error ratio is `5xx` requests divided by all requests on the route `/v1/bookings` with method `POST`, summed over all series so no extra labels remain:

- `BookingFastBurn`, label `severity: page`: the ratio is above 14.4 times the allowed ratio (0.001) over 1 hour and also over 5 minutes.
- `BookingSlowBurn`, label `severity: ticket`: the ratio is above 6 times the allowed ratio over 6 hours and also over 30 minutes.

Use recording rules for the ratios if you like. The alerts carry no other labels than `severity`.

**3. A test with recorded data.** Save the file below as `monitoring/alerts.test.yml` without changing it. It feeds fake counters into your rules and says which alert must fire when. Read it: each case teaches what the second window is for.

```yaml
rule_files:
  - alerts.yml
evaluation_interval: 1m
tests:
  - name: sustained 2 percent errors pages
    interval: 1m
    input_series:
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="201"}'
        values: '0+98x400'
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="500"}'
        values: '0+2x400'
    alert_rule_test:
      - eval_time: 120m
        alertname: BookingFastBurn
        exp_alerts:
          - exp_labels:
              severity: page
  - name: sustained 1 percent errors only opens a ticket
    interval: 1m
    input_series:
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="201"}'
        values: '0+99x500'
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="500"}'
        values: '0+1x500'
    alert_rule_test:
      - eval_time: 120m
        alertname: BookingFastBurn
        exp_alerts: []
      - eval_time: 420m
        alertname: BookingSlowBurn
        exp_alerts:
          - exp_labels:
              severity: ticket
  - name: an outage that is over stops the alerts
    interval: 1m
    input_series:
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="201"}'
        values: '0+100x300 30000+0x10 30000+100x100'
      - series: 'http_requests_total{method="POST",route="/v1/bookings",status="500"}'
        values: '0+0x300 0+100x10 1000+0x100'
    alert_rule_test:
      - eval_time: 306m
        alertname: BookingFastBurn
        exp_alerts:
          - exp_labels:
              severity: page
      - eval_time: 345m
        alertname: BookingFastBurn
        exp_alerts: []
      - eval_time: 345m
        alertname: BookingSlowBurn
        exp_alerts: []
```

Earlier checks do not change.

### Done when

The checks use the image `prom/prometheus:v3.5.0` (it contains `promtool`) and run from the project folder. No server is needed:

- [ ] The rules file is valid. Expected: a line `SUCCESS: <n> rules found` and exit code `0`:

  ```bash
  docker run --rm --entrypoint promtool -v "$PWD/monitoring":/m:ro prom/prometheus:v3.5.0 check rules /m/alerts.yml; echo exit=$?
  ```
- [ ] The three recorded cases pass. Expected: `SUCCESS` and `exit=0`:

  ```bash
  docker run --rm --entrypoint promtool -v "$PWD/monitoring":/m:ro prom/prometheus:v3.5.0 test rules /m/alerts.test.yml; echo exit=$?
  ```
- [ ] The second window matters. Make a copy of your rules without the 5 minute condition of `BookingFastBurn` (keep the copy as `monitoring/mut.yml`, with a copy of the test that lists `mut.yml`). The test must fail, and say which case. Expected: `FAILED` and `an outage that is over stops the alerts`. Delete the two copies afterwards:

  ```bash
  sed 's/alerts.yml/mut.yml/' monitoring/alerts.test.yml > monitoring/mut.test.yml
  docker run --rm --entrypoint promtool -v "$PWD/monitoring":/m:ro prom/prometheus:v3.5.0 test rules /m/mut.test.yml | grep -E 'FAILED|outage'
  ```
- [ ] The document has its four headings, and the budget numbers are right (99.9% of 30 days is 43.2 minutes). Expected: `4`, then `yes`:

  ```bash
  grep -c -E '^## (SLIs|SLOs|Error budget|Alerts)$' docs/slo.md
  grep -q '43.2' docs/slo.md && echo yes
  ```
