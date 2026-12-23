---
question: "On sale day the payments provider becomes slow, not down: every charge takes 8 seconds. What happens to your servers, your users and your database, and what do you put around the call so that one slow dependency cannot take the platform down? Why is a retry safe here and when would it double-charge, and how does the breaker decide to close again?"
---

You will put three guards around the call to the payments service: a timeout, a bounded retry and a circuit breaker. Read [Timeouts, Retries and Circuit Breakers](/chapters/timeouts-retries-circuit-breakers) first. It needs the payments service and the `/pay` route (monolith vs microservices task) and the saga task.

### What to build

**1. `src/resilience.js`.** Three small functions, each with its own unit test in `test/`:

- `withTimeout(fn, ms)`: runs `fn`, rejects with a timeout error after `ms`, and aborts the request underneath (an `AbortController` on `fetch`), so the socket is not left open.
- `retry(fn, { retries, baseMs })`: runs `fn` again after a failure, waiting a random time between zero and `baseMs * 2^attempt` (full jitter). It retries only errors that a second try can fix: a timeout, a connection error and a `5xx`. It never retries a `4xx` and never retries a decline.
- `createBreaker({ failures, resetMs })`: `closed` until `failures` calls in a row have failed, then `open`: every call fails at once, without touching the network. After `resetMs` it is `half-open` and lets one probe through: success closes it, failure opens it again. One success resets the count.

**2. Wrap the payments client.** The order matters: the breaker is outside, the retry in the middle, the timeout inside. One call of the breaker is one failure or one success, however many tries the retry made. These are settings, with these defaults: `PAYMENTS_TIMEOUT_MS` (`2000`, per try), `PAYMENTS_RETRIES` (`2`, extra tries after the first), `BREAKER_FAILURES` (`5`) and `BREAKER_RESET_MS` (`10000`). Retrying a charge is safe only because every charge carries an `Idempotency-Key` (use `pay-<bookingId>`). A decline (`402`) is a business answer: it is not retried and it is not a failure for the breaker.

**3. What `/pay` answers.** `504` when the payments service timed out (after all tries), `502` when it answered with errors or cannot be reached (after all tries), and `503` with a `Retry-After` header while the breaker is open (no call is made). The booking stays `pending` and payable in all three cases. In all three the saga ends at once: the `charge` row is `failed`, the `saga` row is `failed` (never left `running`, or the saga task's `409` would block the next pay), and `/pay` makes no further call, so no refund is sent here. The next pay of the same booking uses the same key `pay-<bookingId>`: if the earlier charge did go through at the provider, the provider replays it and no second charge is made. A refund by key goes only with a cancel (start-up recovery, or a customer who gives up), never with a retry. A timeout after the charge was sent means you do not know if the money moved. Write in your notes file what your code does then and why keeping the key, and refunding only on cancel, is the safe answer.

**4. See it.** `GET /internal/breakers` (the operator login) returns `{"payments":{"state":"closed|open|half-open","consecutiveFailures":0,"attempts":0}}`. `attempts` counts every try sent to the payments service since the server started.

Earlier checks do not change. With the defaults, `/pay` behaves as before while payments is healthy.

### Done when

Run the checks in order, on a freshly started server. In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. Then start the server with `PAYMENTS_API_KEY=local-only-payments-key PAYMENTS_TIMEOUT_MS=300 PAYMENTS_RETRIES=2 BREAKER_FAILURES=3 BREAKER_RESET_MS=5000 RESET_DB=1 node src/app.js`, and run `setup` and these helpers (`mode` switches the payments service at run time, `hold` holds one seat and prints the booking id, `pay` prints the status of `/pay`, `bk` reads one field of the breaker):

```bash
mkdir -p out
pcurl() { curl -H "Authorization: Bearer local-only-payments-key" "$@"; }
mode() { pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d "$1"; }
hold() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$1\"]}" | field id; }
pay() { acurl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/bookings/$1/pay; }
bk() { xcurl -s localhost:3000/internal/breakers | field "payments.$1"; }
```

- [ ] A payments service that is slow is cut off by the timeout. All three tries time out, so there are exactly 3 attempts, the answer is `504` and the booking is still `pending`. Expected: `504 pending 3`:

  ```bash
  mode '{"mode":"slow","delayMs":1500}'
  A0=$(bk attempts); B=$(hold A1)
  echo "$(pay $B) $(acurl -s localhost:3000/v1/bookings/$B | field status) $(( $(bk attempts) - A0 ))"
  ```
- [ ] A payments service that answers with errors is retried (3 attempts) and then `502` is returned. When it recovers, the same booking can be paid, and one success resets the failure count. Expected: `502 3`, then `200 0`:

  ```bash
  mode '{"mode":"error"}'
  A0=$(bk attempts); B=$(hold A2)
  echo "$(pay $B) $(( $(bk attempts) - A0 ))"
  mode '{"mode":"ok"}'
  echo "$(pay $B) $(bk consecutiveFailures)"
  ```
- [ ] A decline is an answer, not a failure: it is not retried (one attempt each) and it never opens the breaker, even after more declines than `BREAKER_FAILURES`. Expected: `402 402 402 402 4 closed`:

  ```bash
  mode '{"mode":"decline"}'
  A0=$(bk attempts); B=$(hold A3)
  for i in 1 2 3 4; do printf '%s ' $(pay $B); done; echo "$(( $(bk attempts) - A0 )) $(bk state)"
  ```
- [ ] Three failed calls in a row open the breaker. The next call fails at once with `503` and a `Retry-After` header, and no attempt reaches payments. The block is pasted whole, so the `503` comes well inside the 5 seconds of `BREAKER_RESET_MS`. After that time a probe goes through and, once payments is healthy again, the breaker closes. Expected: `502 502 502 open`, then `503 1 0`, then `200 closed`:

  ```bash
  mode '{"mode":"error"}'
  for S in B1 B2 B3; do printf '%s ' $(pay $(hold $S)); done; echo $(bk state)
  A0=$(bk attempts); B=$(hold B4)
  C=$(acurl -s -D out/h.txt -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/bookings/$B/pay)
  echo "$C $(grep -ci '^retry-after:' out/h.txt) $(( $(bk attempts) - A0 ))"
  mode '{"mode":"ok"}'
  for i in $(seq 100); do C=$(pay $B); [ "$C" != 503 ] && break; sleep 0.2; done; echo "$C $(bk state)"
  ```
