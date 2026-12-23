---
question: "A customer may hold at most 4 seats of one show. Two requests from the same customer arrive at the same moment, each for 3 different seats. Under which isolation levels do both succeed, why does the seat lock not stop it, and what do you change? What does the client see when the database aborts a transaction, and what do you set as the retry limit?"
---

You will add a rule that checks first and writes after, which is exactly the shape that two concurrent requests break, and make it hold with the right isolation level. Read [Isolation Levels](/chapters/isolation-levels) first.

### What to build

**1. The rule.** A customer can hold at most `MAX_SEATS_PER_SHOW` seats of one show (default `4`): the seats of their bookings that are not `cancelled`. A booking that would go over the limit answers `422`, and nothing changes. The count comes from the database (the rows of `booking_seats`), in the same transaction as the hold, never from a variable in the server.

**2. Make it hold under concurrency.** Two requests that each pass the check and each hold different seats do not conflict on any seat row, so the seat locks do not help. Run the create of a booking at the isolation level that detects this (not by locking a row that exists only for this). The database aborts one of the two transactions with a serialization failure (SQLSTATE `40001`). Retry it up to `SERIALIZABLE_RETRIES` times (default `3`), from the beginning, so that the check sees what the winner wrote. When the retries are used up, answer `503` with `Retry-After: 1`, never `500`. The other operations keep the default level of the database. Do not change the database default.

**3. A way to make the race certain.** The setting `HOLD_DELAY_MS` (default `0`) makes the create wait that long inside its transaction, after the check and before its first write. Two requests that start together are then both past the check when the first one writes.

Earlier checks need a higher limit, because some of them book many seats of one show as one customer. Add `MAX_SEATS_PER_SHOW=1000` to your `export` line from the data modeling task. The checks below start the server with the real limit.

### Done when

Run the checks in order, after `setup`, on a freshly started server: `MAX_SEATS_PER_SHOW=4 HOLD_DELAY_MS=300 RESET_DB=1 node src/app.js`. The helper `race` sends two bookings of 3 seats at the same moment for the same customer, on a new show, and prints the two status codes in order:

```bash
race() { S=$(newshow); for SEATS in '"A1","A2","A3"' '"B1","B2","B3"'; do (acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[$SEATS]}" &) ; done | sort | tr '\n' ' '; echo; }
```

- [ ] The rule works without any concurrency. One customer holds 3 seats, then asks for 3 more (over the limit), then for 1 more (exactly the limit). Expected: `201`, `422`, `201`:

  ```bash
  S=$(newshow)
  for SEATS in '"A1","A2","A3"' '"B1","B2","B3"' '"B1"'; do acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[$SEATS]}"; done
  ```
- [ ] Two simultaneous bookings of 3 seats: one wins and the other is refused by the rule, never both. The database log shows that it really aborted a transaction (this fails if you only count in the code or use the default level). Expected: `201 422`, `true`:

  ```bash
  T0=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  race
  [ "$(docker logs ticketing-pg --since $T0 2>&1 | grep -c 'could not serialize access')" -ge 1 ] && echo true
  ```
- [ ] The default level of the database is unchanged. Expected: `read committed`:

  ```bash
  sql "SHOW default_transaction_isolation"
  ```
- [ ] With no retries left the loser gets `503`, not `500`. Restart with `MAX_SEATS_PER_SHOW=4 HOLD_DELAY_MS=300 SERIALIZABLE_RETRIES=0 RESET_DB=1 node src/app.js`, run `setup` again and `race`. Expected: `201 503`:

  ```bash
  race
  ```
