---
question: "A payment succeeds at the provider but your database write fails. Or the refund is issued twice. How do you make money movements correct, how do you know the books balance, and how do you find the mismatches before the finance team does? Why is a balance column that you UPDATE the wrong design?"
---

You will keep a double-entry ledger next to the payment flow, prove that it always balances, and write a reconciliation script. Read [Design Payment System](/chapters/design-payment-system) first. Needs `saga-pattern` (the payments service and `/pay`). It is a stretch task.

### What to build

**1. The ledger.** A new migration `ledger` with `ledger_entries(id bigserial primary key, tx_id text, account text, amount_cents bigint, at timestamptz)` and a unique constraint on `(tx_id, account)`. Entries are only ever inserted, never updated or deleted by the application. Two accounts: `provider_clearing` (money at the provider, debit positive) and `ticket_revenue`.

- A confirmed payment writes two entries with `tx_id` `charge:<paymentId>`: `provider_clearing` `+amount` and `ticket_revenue` `-amount`. They are written **in the same database transaction** that confirms the booking, so there is never a confirmed booking without its entries, and never one side without the other.
- `POST /v1/bookings/{id}/refund` (owner or admin) asks the payments service for the refund, then in one transaction cancels the booking and writes the two opposite entries with `tx_id` `refund:<paymentId>`. A booking cancelled by an earlier refund answers `200` and writes nothing, so calling it again is safe. `409` is for a booking that is `pending`, or that was cancelled without a refund (no payment to give back).
- `LEDGER_FAIL_AT=second-entry` (default off) throws right after the first of the two inserts of a transaction. This is the failure the transaction must make harmless.
- `GET /internal/ledger/balance` (admin) returns `{"entries": n, "sumCents": 0, "accounts": {"provider_clearing": n, "ticket_revenue": n}}`; `sumCents` is the sum of all entries and must always be `0`.

**2. `scripts/reconcile-payments.js`.** For every booking with a `payment_id`, ask the payments service (`GET /charges/{id}`, with `PAYMENTS_URL` (default `http://localhost:3300`) and `PAYMENTS_API_KEY` from the environment, and the database as the server does) and compare with the ledger. A line `MISMATCH <paymentId> <reason>` for each of: the entries of one `tx_id` do not sum to zero; the net of `provider_clearing` for the payment is not its amount (status `succeeded`) or `0` (status `refunded`). When there is no mismatch it prints `ok <n> payments` and exits `0`, else it exits `1`.

**3. The document** `docs/design/payment-system.md` with the headings of `system-design-interview-framework`. Numbers: 3,000 payments per second at peak, each writing 2 ledger rows of about 100 bytes: rows and GB per year, and does one Postgres take the writes? Cover idempotency keys on the provider call, the states of a payment (`pending`, `succeeded`, `failed`, `refunded`), why you never store money as a float and never update a balance in place, what an unknown outcome (timeout) means and how reconciliation closes it, and the daily settlement file from the provider.

Needs: containers `ticketing-pg`; the payments service. In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. Restart with `PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js`. Restart the payments service every time you reset (its state is in memory). Earlier checks do not change.

### Done when

Run `setup` after the restart. `B1` and `B2` are bookings of alice.

```bash
mkb() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$1\"]}" | field id; }
bal() { xcurl -s localhost:3000/internal/ledger/balance | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); [r.entries, r.sumCents, r.accounts.provider_clearing, r.accounts.ticket_revenue].join(' ')"; }
B1=$(mkb B4); B2=$(mkb B5)
```

- [ ] A payment writes two balancing entries and the books still sum to zero. Seat `B4` costs the show's price (for the seeded shows `10000` cents; use your show's price as `P`). Expected: `200`, then `2 0 P -P`, then `0` (transactions whose entries do not sum to zero):

  ```bash
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B1/pay
  bal
  sql "SELECT count(*) FROM (SELECT tx_id FROM ledger_entries GROUP BY tx_id HAVING sum(amount_cents) <> 0) t"
  ```
- [ ] A refund reverses it and is safe to repeat. Expected: `200 200`, then `4 0 0 0`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/bookings/$B1/refund
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B1/refund
  bal
  ```
- [ ] The two entries are one transaction. Restart with `LEDGER_FAIL_AT=second-entry PAYMENTS_API_KEY=local-only-payments-key RESET_DB= node src/app.js` (no reset) and run `setup`. Paying `B2` must not succeed, must not leave a half entry behind (the number of rows stays `4`) and must not leave the booking `confirmed`. Expected: `true` (not `200`), `4`, `false`:

  ```bash
  S=$(acurl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/bookings/$B2/pay); [ "$S" != 200 ] && echo true
  sql "SELECT count(*) FROM ledger_entries"
  acurl -s localhost:3000/v1/bookings/$B2 | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).status==='confirmed'"
  ```
- [ ] Reconciliation finds what the ledger and the provider disagree about. Restart without the failure setting (`PAYMENTS_API_KEY=local-only-payments-key RESET_DB= node src/app.js`), run `setup`, pay a new booking, and run the script (every booking so far is consistent: the refunded one nets to zero, the failed one left nothing). Then delete one entry by hand and run it again. Expected: `ok <n> payments` and `exit 0` (`<n>` is the number of bookings with a payment id in your run), then one line `MISMATCH <paymentId> ...` and `exit 1`:

  ```bash
  B3=$(mkb C5); acurl -s -o /dev/null -X POST localhost:3000/v1/bookings/$B3/pay
  PAYMENTS_API_KEY=local-only-payments-key node scripts/reconcile-payments.js; echo "exit $?"
  sql "DELETE FROM ledger_entries WHERE account='ticket_revenue' AND tx_id IN (SELECT 'charge:'||payment_id FROM bookings WHERE id='$B3')"
  PAYMENTS_API_KEY=local-only-payments-key node scripts/reconcile-payments.js; echo "exit $?"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/payment-system.md --mention reconcil,idempot,"double-entry",float
  ```
