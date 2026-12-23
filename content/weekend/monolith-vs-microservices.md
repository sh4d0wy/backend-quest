---
question: "Payments must be PCI-scoped, deployed twice a day by another team and scaled on its own, while the rest of the booking platform stays one deployable. What do you extract, what stays in the monolith and why? What happens to a booking when the payments service is slow, down or answers twice, and what does the network now cost you that a function call did not?"
---

You will extract one capability, payments, into its own service and call it from the monolith over HTTP. Read [Monolith vs Microservices](/chapters/monolith-vs-microservices) first. The rest of the platform stays exactly as it is, and that is the point: you pay the price of a network boundary once, for one reason you can name.

### What to build

**1. The payments service.** A separate process `payments/server.js`, its own folder, no import from `src/` (it could live in another repository). It listens on `PAYMENTS_PORT` (default `3300`), keeps its charges in memory and has four routes:

- `POST /charges` with `{ "bookingId", "amountCents" }` creates a charge and returns `201 { "id", "bookingId", "amountCents", "status" }`, where `status` is `succeeded` or `declined`. The header `Idempotency-Key` is required (`400` without it). The same key returns the stored charge again (same `id`) and never charges twice. One deliberate exception to the rule of the api-design idempotency task (which replays the first result, whatever it was): a `declined` charge is not remembered, so the same key may try again. A decline moves no money, and the app uses one fixed key per booking (`pay-<bookingId>`), so remembering the decline would block a retry with a new card for good. The alternative, which Stripe uses, is to remember every result and send a new key for each payment attempt (`pay-<bookingId>-<attempt>`). Write in your notes file which of the two you would choose in production and why.
- `GET /charges/{id}` returns the charge (`404` for an unknown id).
- `POST /charges/{id}/refund` returns `{ "status": "refunded" }`. Calling it twice is fine.
- `PUT /admin/mode` with `{ "mode": "ok" | "decline" | "error" | "slow", "delayMs"? }` switches the behaviour at run time: `decline` makes new charges `declined`, `error` answers every request with `500`, `slow` waits `delayMs` before answering. The default is `ok`.

Every route needs the header `Authorization: Bearer <PAYMENTS_API_KEY>` and answers `401` without it (compare the key in constant time). The service reads the key from `PAYMENTS_API_KEY`, or from the file named by `PAYMENTS_API_KEY_FILE` (the way Docker and Kubernetes mount secrets; the file's trailing newline is removed, and the plain variable wins when both are set, as in the secrets task). In checks it is `local-only-payments-key`. With `NODE_ENV=production` the service refuses to start without it, prints one line that names `PAYMENTS_API_KEY` (never a value) and exits `1`.

**2. The client.** `src/clients/payments.js` exports `createPaymentsClient({ url, apiKey })` with `charge`, `refund` and `get`. The app reads `PAYMENTS_URL` (default `http://localhost:3300`) and the secret `PAYMENTS_API_KEY`, never logged. Like the payments service, it takes the key from `PAYMENTS_API_KEY_FILE` when that is set (the secrets task is a stretch task: if your `config.js` does not read this yet, add it for this one setting; file content without its trailing newline, and a plain `PAYMENTS_API_KEY` in the environment wins). The app does not require the key at start, only the payments service does. Give the client a fixed timeout of 5 seconds so a hung service cannot hang a request forever. A later task makes this a setting.

**3. The pay route.** `POST /v1/bookings/{id}/pay` needs a login and works only on your own booking (`404` for anyone else's, and for an unknown id). It charges the booking's `totalCents` with the idempotency key `pay-<bookingId>` and then:

- `succeeded`: the booking becomes `confirmed` and stores the charge id in the new column `bookings.payment_id`. Answer `200` with the booking.
- `declined`: answer `402`, the booking stays `pending` and keeps its seats.
- payments unreachable, timed out or answering `5xx`: answer `502`, the booking stays `pending`.
- a booking that is already `confirmed`: answer `200` with the same booking and do not charge again. A `cancelled` booking answers `409`.

Do not hold a database transaction open during the HTTP call. Charge first, then change the booking in one `repos.transaction`. If the process dies between the two, a retry finds the same charge through the idempotency key. Write that sentence in your notes file.

**4. The migration.** `bookings.payment_id text` (nullable), as a new migration file named `booking_payment` (take the next free number, never edit an applied file).

**5. `docs/architecture.md`.** Half a page: what you extracted (payments), what stayed in the monolith (catalog, booking, identity) and the reasons, what the network boundary now costs (latency, partial failure, no shared transaction, a second thing to deploy and monitor) and the one sign that would make you extract a second service.

Add this helper next to `acurl`. It calls the payments service with its key:

```bash
pcurl() { curl -H "Authorization: Bearer local-only-payments-key" "$@"; }
```

Earlier checks do not change, including the production start of the secrets task: the app itself does not require `PAYMENTS_API_KEY`, and its list of required secrets stays as it is. Extra processes run in their own terminal and are left running for the whole task.

### Done when

Restart the app with `PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js`, run `setup` again and add `pcurl`. In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. Run the checks in order, they share variables.

- [ ] The service on its own: no key is `401`, no idempotency key is `400`, the same key twice returns the same charge, and the charge can be read. Expected: `401`, `400`, `same`, `succeeded`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3300/charges -H 'content-type: application/json' -H 'Idempotency-Key: k1' -d '{"bookingId":"b1","amountCents":5000}'
  pcurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3300/charges -H 'content-type: application/json' -d '{"bookingId":"b1","amountCents":5000}'
  C1=$(pcurl -s -X POST localhost:3300/charges -H 'content-type: application/json' -H 'Idempotency-Key: k1' -d '{"bookingId":"b1","amountCents":5000}' | field id)
  C2=$(pcurl -s -X POST localhost:3300/charges -H 'content-type: application/json' -H 'Idempotency-Key: k1' -d '{"bookingId":"b1","amountCents":5000}' | field id)
  [ -n "$C1" ] && [ "$C1" = "$C2" ] && echo same
  pcurl -s localhost:3300/charges/$C1 | field status
  ```
- [ ] Paying your own booking confirms it, stores the charge id, and charges exactly the booking total. Paying again answers `200` and does not make a second charge, someone else gets `404`. Expected: `confirmed`, `t`, `match`, `200`, `same`, `404`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  acurl -s -X POST localhost:3000/v1/bookings/$B/pay | field status
  sql "SELECT payment_id IS NOT NULL FROM bookings WHERE id='$B'"
  P1=$(sql "SELECT payment_id FROM bookings WHERE id='$B'")
  [ "$(pcurl -s localhost:3300/charges/$P1 | field amountCents)" = "$(acurl -s localhost:3000/v1/bookings/$B | field totalCents)" ] && echo match
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  [ "$P1" = "$(sql "SELECT payment_id FROM bookings WHERE id='$B'")" ] && echo same
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "Authorization: Bearer $(login bob)" localhost:3000/v1/bookings/$B/pay
  ```
- [ ] A declined payment is `402` and the booking stays `pending` with its seats. Switching the service back to `ok` lets the same booking be paid. Expected: `402`, `pending`, `200`:

  ```bash
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"decline"}'
  B2=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B1\",\"B2\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B2/pay
  acurl -s localhost:3000/v1/bookings/$B2 | field status
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"ok"}'
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B2/pay
  ```
- [ ] When payments is down, paying is `502`, the booking stays `pending`, and the rest of the platform keeps working. Restart with `PAYMENTS_URL=http://localhost:3399 PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js` (nothing listens on 3399), run `setup` again. Expected: `502`, `pending`, `200`:

  ```bash
  B3=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B3/pay
  acurl -s localhost:3000/v1/bookings/$B3 | field status
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events
  ```
- [ ] The key is a secret: in production the payments service refuses to start without it and names the setting once (the port is not the real one, so a running service cannot get in the way). The architecture document exists and is not empty. Expected: `1`, `docs`:

  ```bash
  env -u PAYMENTS_API_KEY NODE_ENV=production PAYMENTS_PORT=3399 node payments/server.js 2>&1 | grep -c PAYMENTS_API_KEY
  [ -s docs/architecture.md ] && echo docs
  ```

  Then read `docs/architecture.md` as if an interviewer asked "why only payments?": what stayed in the monolith and why, and what the network boundary costs.
