---
question: "The organizer dashboard (bookings by status, seats sold, revenue) runs heavy aggregate queries against the same tables that take the booking writes on sale day. How do you split the write model from a read model, how does the read model stay up to date, what does the organizer see in the moment between a booking and the dashboard, and how do you rebuild the read model after a bug?"
---

You will give the organizer dashboard its own read model, fed by events. Read [CQRS](/chapters/cqrs) first. You need the Kafka task (`message-queues-kafka-basics`: container `ticketing-kafka`, `KAFKA_BROKERS`, key `showId`), the idempotent consumer task (`delivery-guarantees-idempotent-consumers`: `processed_messages`, the offset commit after the effect) and the RBAC task (`sales:read`, event ownership).

### What to build

**1. The read model.** A migration named `booking_projection` creates `booking_projection(booking_id PRIMARY KEY, event_id, show_id, status, seat_count, total_cents, show_version)`.

**2. `workers/projector.js`** (its own process, broker `localhost:9094` when `KAFKA_BROKERS` is unset; Kafka group `projector`; `WORKER_ID` default `main`; pid file `out/projector-<WORKER_ID>.pid`, SIGTERM commits and leaves the group). For every `booking.created`, `booking.confirmed` and `booking.cancelled` it does, in one transaction, the `processed_messages` insert of the previous task (group `projector`) and, if it was new, an upsert of the booking's row: `status`, `seat_count` (the number of `seatIds`), `total_cents`, `show_version` from the event, `event_id` looked up from the show (the events carry only `showId`; write the cost of that lookup in your notes file). The upsert applies only when the event's `data.showVersion` is greater than the stored `show_version`, so an old event arriving late changes nothing.

**3. `--rebuild`.** `node workers/projector.js --rebuild` empties `booking_projection`, deletes the `projector` rows of `processed_messages`, moves the committed offsets of the group `projector` to the beginning (the group must have no running member: stop the projector first), and then runs as usual, reading every event again. Rebuilding gives exactly the numbers it had before.

**4. The query side.** `GET /v1/events/{id}/dashboard` (login needed, `sales:read`, and the caller must own the event, admin may read any) returns `{"bookings":{"pending":N,"confirmed":N,"cancelled":N},"seatsSold":N,"revenueCents":N}` computed from `booking_projection` only (never from the write tables). `seatsSold` and `revenueCents` count confirmed bookings. A cancelled booking is no longer pending or confirmed.

In your notes file write what an organizer sees if they open the dashboard right after confirming a booking, and how you would tell the UI.

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/projector' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. In another terminal, run `node workers/projector.js`. Helpers (`mk` books the seats `$2` (a JSON array) of show `$1` as alice or bob, `dash` prints pending, confirmed, cancelled, seats sold and revenue):

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
BOB=$(login bob)
mk() { curl -s -X POST localhost:3000/v1/bookings -H "Authorization: Bearer $3" -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":$2}" | field id; }
dash() { ocurl -s localhost:3000/v1/events/$EV/dashboard | node -pe "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); [d.bookings.pending,d.bookings.confirmed,d.bookings.cancelled,d.seatsSold,d.revenueCents].join(' ')"; }
has() { [ "$(sql "SELECT count(*) FROM booking_projection WHERE booking_id='$1'")" = 1 ]; }
EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Dashboard","category":"concert"}' | field id)
S=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id)
```

- [ ] The dashboard counts what happened: alice confirms a booking of 2 seats (20000 cents), bob leaves one pending and cancels another. Expected: `1 1 1 2 20000`:

  ```bash
  A=$(mk $S '["A1","A2"]' $TOKEN); curl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$A -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"status":"confirmed"}'
  B1=$(mk $S '["B1"]' $BOB)
  B2=$(mk $S '["B2"]' $BOB); curl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B2 -H "Authorization: Bearer $BOB"
  waitfor '[ "$(dash)" = "1 1 1 2 20000" ]'; dash
  ```
- [ ] The dashboard reads the read model and nothing else: change a number in `booking_projection` and the dashboard shows it. Expected: `1 1 1 2 99900`:

  ```bash
  sql "UPDATE booking_projection SET total_cents = 99900 WHERE booking_id = '$A'" >/dev/null
  dash
  ```
- [ ] A rebuild from the log gives back the real numbers. Stop the projector (`kill $(cat out/projector-main.pid)`). In another terminal, run `node workers/projector.js --rebuild`. Expected: `1 1 1 2 20000`:

  ```bash
  waitfor '[ "$(dash)" = "1 1 1 2 20000" ]'; dash
  ```
- [ ] An old event arriving late changes nothing. Send an event for alice's confirmed booking with `showVersion` `0` and status `pending`, then a newer probe event for another booking, and wait until the probe is projected (same show, so same partition and same order). Expected: `confirmed`:

  ```bash
  OLD="{\"id\":\"old-1\",\"type\":\"booking.created\",\"version\":1,\"occurredAt\":\"2026-12-30T10:00:00.000Z\",\"data\":{\"bookingId\":\"$A\",\"showId\":\"$S\",\"showVersion\":0,\"userId\":\"alice\",\"seatIds\":[\"A1\",\"A2\"],\"totalCents\":20000,\"status\":\"pending\"}}"
  PROBE="{\"id\":\"probe-1\",\"type\":\"booking.created\",\"version\":1,\"occurredAt\":\"2026-12-30T10:00:01.000Z\",\"data\":{\"bookingId\":\"zz\",\"showId\":\"$S\",\"showVersion\":1000000,\"userId\":\"alice\",\"seatIds\":[\"Z1\"],\"totalCents\":10000,\"status\":\"pending\"}}"
  printf '%s|%s\n%s|%s\n' "$S" "$OLD" "$S" "$PROBE" | kx kafka-console-producer.sh --bootstrap-server localhost:9092 --topic ticketing-events --reader-property parse.key=true --reader-property 'key.separator=|' 2>/dev/null
  waitfor 'has zz'; sql "SELECT status FROM booking_projection WHERE booking_id = '$A'"
  ```
- [ ] The dashboard belongs to the owner. Expected: `401`, `403`, `403`, `200` (no login, alice, oscar, olga):

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$EV/dashboard
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$EV/dashboard
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $(login oscar)" localhost:3000/v1/events/$EV/dashboard
  ocurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$EV/dashboard
  ```
