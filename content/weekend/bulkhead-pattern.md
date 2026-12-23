---
question: "The payments provider is slow and every checkout call waits 8 seconds. Within a minute your server has thousands of requests stuck on payments and event browsing is down too, though it never touches payments. How does a bulkhead stop that, how do you pick the limit and the queue size, and why is rejecting at once better than waiting, and how is it different from a timeout?"
---

You will cap how many calls to the payments service can be in flight at the same time, so a slow payments service cannot use up the whole server. Read [Bulkhead Pattern](/chapters/bulkhead-pattern) first. It needs the timeouts, retries and circuit breaker task (this task puts the bulkhead inside the breaker's reach and must not break it).

### What to build

**1. A concurrency limit for payments.** At most `PAYMENTS_MAX_CONCURRENT` calls (default `10`) to the payments service run at the same time. A call that arrives while all slots are taken waits in a queue of at most `BULKHEAD_QUEUE` calls (default `0`, no queue). When the queue is full too, the call is rejected at once: `/pay` answers `503` with `Retry-After: 1` and the booking stays `pending`. A slot is given back when its call ends, on success, error, timeout and decline.

**2. Rejections are not failures of payments.** A rejected call never reaches the network, so it must not count for the circuit breaker, and it is never retried.

**3. See it.** `GET /internal/bulkheads` (the operator login) returns `{"payments":{"max":10,"queue":0,"inFlight":0,"rejected":0}}`. `rejected` counts rejections since the server started.

**4. The rest of the server must not notice.** Browsing (`GET /v1/events`, seat maps) never uses the payments service and must keep answering `200` while payments is slow.

Earlier checks do not change. With the defaults and a healthy payments service nothing is rejected.

### Done when

In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. Run the checks in order, on a freshly started server: `PAYMENTS_API_KEY=local-only-payments-key PAYMENTS_TIMEOUT_MS=5000 PAYMENTS_RETRIES=0 PAYMENTS_MAX_CONCURRENT=2 BULKHEAD_QUEUE=0 BREAKER_FAILURES=2 RESET_DB=1 node src/app.js`, then `setup` and the helpers (`paid` prints every status written so far, `payall` starts one `/pay` for each booking id given, in the background, and writes each status to `out/pay/<id>`; `waitfor` polls a condition for at most 20 seconds):

```bash
mkdir -p out
pcurl() { curl -H "Authorization: Bearer local-only-payments-key" "$@"; }
mode() { pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d "$1"; }
hold() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$1\"]}" | field id; }
bh() { xcurl -s localhost:3000/internal/bulkheads | field "payments.$1"; }
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
paid() { find out/pay -type f -exec cat {} +; }
payall() { rm -rf out/pay; mkdir -p out/pay; for B in "$@"; do (acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay > out/pay/$B &); done; }
```

- [ ] With payments slow (2 seconds), 5 payments at the same moment and 2 slots: two succeed, three are rejected, and while the two are running, browsing still answers `200`. Expected: `200 200`, then `200 200 503 503 503`:

  ```bash
  mode '{"mode":"slow","delayMs":2000}'
  payall $(hold A1) $(hold A2) $(hold A3) $(hold A4) $(hold A5)
  waitfor '[ "$(bh inFlight)" = 2 ]'
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/events) $(curl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/shows/$SHOW/seats)"
  waitfor '[ "$(paid | wc -l)" -ge 5 ]'
  paid | sort | tr '\n' ' '; echo
  ```
- [ ] The rejections are counted, they did not open the breaker, and every slot came back. Expected: `3 0 closed`, then a new payment succeeds: `200`:

  ```bash
  waitfor '[ "$(bh inFlight)" = 0 ]'
  echo "$(bh rejected) $(bh inFlight) $(xcurl -s localhost:3000/internal/breakers | field payments.state)"
  mode '{"mode":"ok"}'
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$(hold B1)/pay
  ```
- [ ] A queue changes the numbers: restart with `PAYMENTS_API_KEY=local-only-payments-key PAYMENTS_TIMEOUT_MS=5000 PAYMENTS_RETRIES=0 PAYMENTS_MAX_CONCURRENT=2 BULKHEAD_QUEUE=1 BREAKER_FAILURES=2 RESET_DB=1 node src/app.js`, run `setup` again, and send the same 5 payments. Two run, one waits and then runs, two are rejected. Expected: `200 200 200 503 503`:

  ```bash
  mode '{"mode":"slow","delayMs":2000}'
  payall $(hold A1) $(hold A2) $(hold A3) $(hold A4) $(hold A5)
  waitfor '[ "$(paid | wc -l)" -ge 5 ]'
  paid | sort | tr '\n' ' '; echo
  mode '{"mode":"ok"}'
  ```
