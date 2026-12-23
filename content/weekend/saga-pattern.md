---
question: "A customer pays: you charge the payment service and then confirm the booking in your database. What if the charge succeeds and the confirm fails, or your server dies between the two? There is no transaction across the two systems. How do you make sure nobody is charged for a booking that does not exist, how do you remember where you were, and what must each step be so it can be retried?"
---

You will turn the pay flow into a saga: a charge, a confirmation, an undo when the second step fails, and a log that lets a restarted server finish what a dead one started. Read [Saga Pattern](/chapters/saga-pattern) first. This task needs the payments service and `POST /v1/bookings/{id}/pay` of the microservices task, and the transaction boundary of the earlier database tasks.

### What to build

**1. The saga, `src/sagas/checkout.js`.** `POST /v1/bookings/{id}/pay` now runs it. Steps:

1. `charge`: call the payments service with the same fixed key as the microservices task, `pay-<bookingId>` (one charging saga per booking, so a retry or a double click cannot charge twice). Keep the charge id in `bookings.payment_id`, written together with the `charge` row, before the crash point of section 5.

While a saga of that booking is `running`, `POST /v1/bookings/{id}/pay` answers `409` and starts nothing. Once the saga has ended as `failed` (declined) the booking can be paid again with a new saga.
2. `confirm`: set the booking `confirmed` in one local transaction.

A declined charge keeps today's behaviour: `402`, the booking stays `pending`, nothing to undo. If `confirm` fails after the charge succeeded, run the compensations: `refund` the charge (`POST /charges/{id}/refund`, safe to repeat) and `cancel` the booking (seats free again), then answer `500`. `payment_id` stays on the booking, so you can see which charge was refunded.

**2. The log.** A new migration, `saga_log`, with a table of that name: `saga_id`, `booking_id`, `step`, `status`, `at` (a timestamp). Every change is a new row, written before the next step starts (never updated). The rows: a row with step `saga` and status `running` when it starts, the steps `charge`, `confirm`, `refund` and `cancel` each with `done` or `failed`, and at the end a `saga` row with status `completed` (confirmed), `compensated` (refunded and cancelled) or `failed` (declined). The state of a saga is its latest `saga` row.

**3. Recovery.** When the server starts, it looks for sagas whose latest `saga` row is `running`. One whose `charge` is `done` is finished forward (do `confirm`, the money is already taken). One without a done charge is compensated: re-send `POST /charges` with the same key `pay-<bookingId>` (payments remembers succeeded charges by key, so it returns the existing charge and never charges twice; if the charge never happened it may be created now, which is why the next step undoes it). If the answer is `succeeded`, refund it; then cancel the booking. Recovery must not run a step twice that is already `done`.

**4. See it.** `GET /internal/sagas/{bookingId}` (admin) returns `{"bookingId","status":<latest saga status>,"steps":[{"step","status","at"}]}` of the latest saga of that booking.

**Refund status.** Task 41's service only answers `{ "status": "refunded" }` from the refund route. In this task add to `payments/server.js` that the stored charge becomes `refunded`: after `POST /charges/{id}/refund`, `GET /charges/{id}` returns `status: "refunded"` (a repeated refund changes nothing, and a re-sent `POST /charges` with that key still returns the same charge, now `refunded`).

**5. Failure on demand (default off).** `SAGA_FAIL_AT=confirm` makes the `confirm` step throw after the charge succeeded. `SAGA_CRASH_AT=charged` ends the process with `process.exit(1)` right after the `charge` row is written, before `confirm` starts.

Write in your notes file why a charge cannot simply be rolled back, which of your steps are compensable, and what a customer would see in the minutes between the charge and the confirmation.

### Done when

In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. `pcurl` is the helper of the payments task (it sends the key `local-only-payments-key`). The key is given inline to every app start, as in the payments task, and is never exported. Start the server with `PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js`, run `setup`. The helper `pay` pays a booking of one seat of the show and prints the HTTP status of the pay call; `bkid` creates the booking and prints its id (the seat is the argument):

```bash
bkid() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$1\"]}" | field id; }
pay() { acurl -s --max-time 5 -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$1/pay; }
sagastatus() { xcurl -s localhost:3000/internal/sagas/$1 | field status; }
bstatus() { acurl -s localhost:3000/v1/bookings/$1 | field status; }
```

- [ ] The happy path: both steps done, saga completed. Expected: `200`, `confirmed`, `completed`, `charge,confirm`:

  ```bash
  B=$(bkid A1); pay $B; bstatus $B; sagastatus $B
  sql "SELECT string_agg(step, ',' ORDER BY step) FROM saga_log WHERE booking_id='$B' AND status='done'"
  ```
- [ ] A decline is as it was: `402`, the booking stays `pending`, the saga is `failed` and nothing is left to recover. Then the provider recovers and the same booking can be paid. Expected: `402`, `pending`, `failed`, `200`, `confirmed`:

  ```bash
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"decline"}'
  B=$(bkid A2); pay $B; bstatus $B; sagastatus $B
  pcurl -s -o /dev/null -X PUT localhost:3300/admin/mode -H 'content-type: application/json' -d '{"mode":"ok"}'
  pay $B; bstatus $B
  ```
- [ ] The confirm step fails after the money was taken. Restart with `PAYMENTS_API_KEY=local-only-payments-key RESET_DB= SAGA_FAIL_AT=confirm node src/app.js` (the empty `RESET_DB=` keeps the data), run `setup`. The customer gets `500`, the booking is cancelled, the charge is refunded, the seat is free and the saga says it compensated. Expected: `500`, `cancelled`, `refunded`, `compensated`, `available`:

  ```bash
  B=$(bkid A3); pay $B; bstatus $B
  CID=$(sql "SELECT payment_id FROM bookings WHERE id='$B'")
  pcurl -s localhost:3300/charges/$CID | field status
  sagastatus $B
  curl -s localhost:3000/v1/shows/$SHOW/seats | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(s=>s.id==='A3').status"
  ```
- [ ] The process dies right after the charge. Restart with `PAYMENTS_API_KEY=local-only-payments-key RESET_DB= SAGA_CRASH_AT=charged node src/app.js`, run `setup`. The pay call gets no answer (status `000`), the server has exited, and the log shows a saga left `running` with a done charge and no confirm. `payment_id` is already set (read now, before recovery can touch it). Expected: `000`, `running`, `charge`, `has-payment-id`:

  ```bash
  B=$(bkid A4); pay $B
  sql "SELECT status FROM saga_log WHERE booking_id='$B' AND step='saga' ORDER BY at DESC LIMIT 1"
  sql "SELECT string_agg(step, ',' ORDER BY step) FROM saga_log WHERE booking_id='$B' AND status='done'"
  P1=$(sql "SELECT payment_id FROM bookings WHERE id='$B'"); [ -n "$P1" ] && echo has-payment-id
  ```
- [ ] Start the server again normally, `PAYMENTS_API_KEY=local-only-payments-key RESET_DB= node src/app.js`, run `setup`. Recovery finishes the saga by itself: the booking becomes `confirmed` and the saga `completed`, with a single charge (the `payment_id` is the `P1` read in the previous check, so recovery did not charge again). Use the same shell. Wait for it (at most 10 seconds). Expected: `confirmed`, `completed`, `true`:

  ```bash
  for i in $(seq 50); do [ "$(bstatus $B)" = confirmed ] && break; sleep 0.2; done
  bstatus $B; sagastatus $B
  [ "$(sql "SELECT payment_id FROM bookings WHERE id='$B'")" = "$P1" ] && echo true
  ```
