---
question: "Your pay flow calls an HTTP payments service today, tomorrow a different provider, and in tests nothing at all. How do you shape the code so the booking rules do not know what payments is made of? What is a port, what is an adapter, who decides which one is used, and how do you test the flow in milliseconds without a network?"
---

You will put a port (an interface owned by the booking code) between the pay flow and the payments service, with two adapters behind it. This is a stretch task and needs the earlier task `monolith-vs-microservices`. Read [Clean / Hexagonal Architecture](/chapters/clean-hexagonal-architecture) first.

### What to build

**1. The port, `src/ports/payment-gateway.js`.** It describes what the booking code needs from "payments", in the language of the booking code, not of one provider:

- `charge({ bookingId, amountCents, idempotencyKey })` resolves to `{ id, status }` with `status` `succeeded` or `declined`.
- `refund(chargeId)` resolves to `{ status: 'refunded' }`.
- The port file also exports one error class, `PaymentsUnavailableError`, which an adapter throws when the provider cannot be reached, times out or answers `5xx`. A decline is a normal result, not an error. HTTP status codes and provider names do not appear in the port.

Put a small `assertPaymentGateway(obj)` in the file that throws when `charge` or `refund` is not a function. The composition root calls it once.

**2. Two adapters.**

- `src/adapters/payments-http.js` wraps the client from the earlier task (`src/clients/payments.js`), maps its answers to the port's shape and turns every network failure and `5xx` into `PaymentsUnavailableError`.
- `src/adapters/payments-memory.js` is a fake: `createMemoryPayments({ decline = false, fail = false } = {})` returns an object that follows the port, remembers its charges in an array `charges`, returns the same charge for the same `idempotencyKey`, answers `declined` when `decline` is set and throws `PaymentsUnavailableError` when `fail` is set. It imports nothing from the client and uses no network.

**3. The pay flow depends only on the port.** The service behind `POST /v1/bookings/{id}/pay` receives a gateway that follows the port as an argument and imports no adapter and no client. The route turns `PaymentsUnavailableError` into `502`. Every answer of the pay route stays as in the earlier task.

**4. Choosing the adapter.** The setting `PAYMENTS_ADAPTER` is `http` (default) or `memory`, read in `src/app.js` (the composition root) and nowhere else. `src/app.js` is the only file that imports an adapter. Any other value stops the server at start, before it touches the database, with exit code `1` and one line that names `PAYMENTS_ADAPTER` and the two allowed values. With `memory` the server needs no payments service and every charge succeeds.

**5. A test without a network.** `test/pay-flow.test.js` runs the pay flow with the memory adapter and at least three cases: a successful pay confirms the booking and the fake received one charge with the key `pay-<bookingId>`, a decline leaves the booking `pending`, and `fail` gives the unavailable outcome with the booking still `pending`. It does not start a server or touch the network. Use the in-memory repositories (if they lack something the booking service needs since the database tasks, such as a `transaction` that only calls the function it is given, add it there).

Earlier checks do not change.

### Done when

Run the checks in order. The first ones need no server.

- [ ] Without a server. Only the composition root imports an adapter and only the http adapter imports the client. The test runs the pay flow with the fake, has at least three cases, uses the memory adapter and no network. An unknown adapter stops the server at start and names the setting once. Expected: `src/adapters/payments-http.js`, `src/app.js`, `# fail 0`, `1`, `1`, `0`, `1`, `1`:

  ```bash
  grep -rlE "adapters/|clients/payments" src --include='*.js' | sort
  node --test --test-reporter=tap test/pay-flow.test.js 2>&1 | grep -E '^# fail'
  node --test --test-reporter=tap test/pay-flow.test.js 2>&1 | grep -E '^# tests' | awk '{print ($3 >= 3)}'
  grep -c payments-memory test/pay-flow.test.js | awk '{print ($1 >= 1)}'
  grep -cE "fetch|node:http|localhost|PAYMENTS_URL" test/pay-flow.test.js
  PAYMENTS_ADAPTER=foo RESET_DB= node src/app.js >/tmp/adapter.txt 2>&1; echo $?
  grep -c PAYMENTS_ADAPTER /tmp/adapter.txt
  ```
- [ ] The memory adapter pays with no payments service at all: the configured address is dead, and still the booking is confirmed. Restart with `PAYMENTS_ADAPTER=memory PAYMENTS_URL=http://localhost:3399 PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js` and run `setup` again. Expected: `200`, `confirmed`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  acurl -s localhost:3000/v1/bookings/$B | field status
  ```
- [ ] The default is the http adapter: with the same dead address and `PAYMENTS_ADAPTER` unset, paying is `502` and the booking stays `pending`. Restart with `PAYMENTS_URL=http://localhost:3399 PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js` and run `setup` again. Expected: `502`, `pending`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  acurl -s localhost:3000/v1/bookings/$B | field status
  ```

- [ ] The http adapter still maps a decline through the port: with the real payments service, a decline is `402` and then a retry after switching it back is `200`. In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. Restart with `PAYMENTS_ADAPTER=http PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js` and run `setup` again. Then write in your notes file what the port deliberately does not contain, and what a third adapter (a real card provider with webhooks) would force you to add to the port. Expected: `402`, `200`:

  ```bash
  pcurl() { curl -H "Authorization: Bearer local-only-payments-key" "$@"; }
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"decline"}'
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"ok"}'
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  ```
