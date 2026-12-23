---
question: "A customer disputes a booking: 'I never cancelled it'. The row says cancelled, and you have no idea how it got there. How would storing every change as an event answer that? What do you keep, how do you rebuild the current state, what does it cost to read, and when would you not use event sourcing at all?"
---

You will record every change of a booking as an immutable event and prove that replaying the events gives back the booking. This is a stretch task. Read [Event Sourcing](/chapters/event-sourcing) first. You need the event task (the domain events `booking.created`, `booking.confirmed`, `booking.cancelled` and their `data`) and the transactions of the database tasks (`repos.transaction`, migrations, the `sql` helper). No Kafka is needed.

### What to build

**1. The event store.** A migration named `booking_event_store` creates `booking_events(booking_id, seq, type, data jsonb, at, PRIMARY KEY (booking_id, seq))`. `seq` starts at 1 for each booking and grows by 1. `type` is the type of the domain event (`booking.created`, `booking.confirmed`, `booking.cancelled`) and `data` is the `data` of that event (it already holds `status`, `seatIds` and `totalCents`). The database itself refuses `UPDATE` and `DELETE` on the table (a trigger that raises an error on every `UPDATE` and `DELETE`): the log is append-only. Use a trigger and not `REVOKE`: the app connects as the superuser `postgres`, and a superuser bypasses privilege checks, so a `REVOKE UPDATE, DELETE` changes nothing here.

**2. Append in the same transaction.** Creating, confirming and cancelling a booking (including a cancel by the expiry sweeper) append the event in the same transaction as the change of the `bookings` row. Two requests changing the same booking at once must not produce the same `seq` twice; the primary key will refuse one, and that request gets `409`. If the request fails, no event is stored.

**3. `GET /v1/bookings/{id}/history`** (login needed, the owner only; any other user gets `404`, no login `401`) returns `{"items":[{"seq":1,"type":"booking.created","data":{..},"at":".."}]}` in `seq` order.

**4. `node scripts/replay-booking.js <bookingId>`** reads only the events of that booking, folds them into a state `{status, seatIds, totalCents}` (a pure function you can unit-test), and compares it with the current `bookings` row. It prints `match` and exits `0`, or prints `mismatch <field>` for the first field that differs (field names as above) and exits `1`.

In your notes file write what you would do when a booking has 10,000 events (snapshots), and what you would do about an event whose format has to change (versions, upcasting).

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server: `RESET_DB=1 node src/app.js`, then `setup`. Helpers:

```bash
BOB=$(login bob)
bcurl() { curl -H "Authorization: Bearer $BOB" "$@"; }
book() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}" | field id; }
```

- [ ] The history has the two events in order, and only the owner may read it. Expected: `booking.created,booking.confirmed`, `1,2`, `404`, `401`:

  ```bash
  B=$(book $SHOW A1)
  acurl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$B -H 'content-type: application/json' -d '{"status":"confirmed"}'
  acurl -s localhost:3000/v1/bookings/$B/history | node -pe "const i=JSON.parse(require('fs').readFileSync(0,'utf8')).items; i.map(e=>e.type).join()+'\n'+i.map(e=>e.seq).join()"
  bcurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$B/history
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$B/history
  ```
- [ ] Replaying the events gives the booking back. When someone changes the row behind the application's back, the replay notices. Expected: `match`, `mismatch status`, `exit=1`:

  ```bash
  node scripts/replay-booking.js $B
  sql "UPDATE bookings SET status = 'pending' WHERE id = '$B'" >/dev/null
  node scripts/replay-booking.js $B; echo "exit=$?"
  ```
- [ ] The log is append-only: the database refuses an update and a delete. Expected: `1`, `1`:

  ```bash
  sql "UPDATE booking_events SET type = 'x' WHERE booking_id = '$B'" 2>&1 | grep -c ERROR
  sql "DELETE FROM booking_events WHERE booking_id = '$B'" 2>&1 | grep -c ERROR
  ```
- [ ] A failed request stores no event. Booking a taken seat is `409` and the number of events does not change. Expected: `409`, `true`:

  ```bash
  N=$(sql 'SELECT count(*) FROM booking_events')
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  [ "$(sql 'SELECT count(*) FROM booking_events')" = "$N" ] && echo true
  ```
