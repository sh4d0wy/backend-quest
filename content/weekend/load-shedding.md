---
question: "Sale day: traffic is five times what the servers can handle, and every request is slower, so more requests pile up. If you accept everything, everything fails. Which requests do you refuse first, how does the server know it is overloaded without measuring time, what does the client get and what should it do, and why can refusing some traffic keep the booking path alive?"
---

You will make the server refuse low-value work when too many requests are in flight, so that bookings keep working. Read [Load Shedding](/chapters/load-shedding) first. It needs the timeouts and circuit breaker task (for the `Retry-After` convention), the slow booking setting `SLOW_BOOKING_MS` from the idempotency task, and the `newshow` helper.

### What to build

**1. Count what is in flight.** The server counts the requests it has started and not yet answered. `/internal/*`, `/healthz`, `/readyz`, `/auth/*` and `/webhooks/*` are neither counted nor ever refused.

**2. Shed in two tiers.** The setting `SHED_MAX_IN_FLIGHT` (default `0`, off, the earlier behaviour) is the limit `N`. A new request counts itself. When the count including itself is above `N`, a request for the catalogue (every `GET` under `/v1/events`, `/v1/venues` and `/v1/shows`) is answered `503` with `Retry-After: 1` and is not processed. `/v1/bookings` (and `/v2/bookings`) is refused only when the count is above `2 * N`: bookings are shed last because they are the money. Say in your notes file where else you would draw the line (a logged-in customer before an anonymous one, a hold before a browse) and why you did not.

**3. Count the refusals.** `GET /internal/shed` (the operator login) returns `{"limit":4,"inFlight":0,"shed":{"catalogue":0,"bookings":0}}`. With the setting off it still answers, with `"limit":0`, and `inFlight` is still counted.

Earlier checks do not change while `SHED_MAX_IN_FLIGHT` is off.

### Done when

Run the checks in order, on a freshly started server: `SHED_MAX_IN_FLIGHT=4 SLOW_BOOKING_MS=4000 RESET_DB=1 node src/app.js`, then `setup` and the helpers (`book` makes one booking request and prints its status, `inflight` reads the server's count, `waitfor` polls a condition for at most 20 seconds). A booking is held open for 4 seconds by `SLOW_BOOKING_MS`. In these checks the sleep must delay every `POST /v1/bookings`, with or without an `Idempotency-Key` (the checks send none); if your sleep sits only in the keyed path, move it. This is how the checks keep requests in flight without timing:

```bash
mkdir -p out
book() { acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}"; }
inflight() { xcurl -s localhost:3000/internal/shed | field inFlight; }
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
```

- [ ] With 4 bookings in flight the catalogue is refused (`503` with a `Retry-After` header) while a fifth booking is still accepted. When they are done the catalogue answers again. Expected: `503 1 201`, then `200`:

  ```bash
  for X in A1 A2 A3 A4; do (book $SHOW $X > /dev/null &); done
  waitfor '[ "$(inflight)" = 4 ]'
  C=$(curl -s -D out/h.txt -o /dev/null -w '%{http_code}' localhost:3000/v1/events)
  echo "$C $(grep -ci '^retry-after:' out/h.txt) $(book $SHOW A5)"
  waitfor '[ "$(inflight)" = 0 ]'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events
  ```
- [ ] Bookings are shed last: with 9 bookings at the same moment (on a new show, so every seat is free) exactly 8 are accepted (the limit is `2 * 4`) and 1 is refused. Expected: `8 201 1 503`:

  ```bash
  S=$(newshow)
  for X in A1 A2 A3 A4 B1 B2 B3 B4 C1; do (book $S $X &); done | sort | uniq -c | sed 's/^ *//' | tr '\n' ' '; echo
  ```
- [ ] Both refusals were counted. Expected: `1 1`:

  ```bash
  echo "$(xcurl -s localhost:3000/internal/shed | field shed.catalogue) $(xcurl -s localhost:3000/internal/shed | field shed.bookings)"
  ```
- [ ] It is off by default. Restart with `SLOW_BOOKING_MS=4000 RESET_DB=1 node src/app.js` (no `SHED_MAX_IN_FLIGHT`), run `setup` again, and repeat the situation of the first check: 4 bookings in flight and then the catalogue. Nothing is refused. Expected: `200 0`:

  ```bash
  for X in A1 A2 A3 A4; do (book $SHOW $X > /dev/null &); done
  waitfor '[ "$(inflight)" = 4 ]'
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/events) $(xcurl -s localhost:3000/internal/shed | field limit)"
  ```
