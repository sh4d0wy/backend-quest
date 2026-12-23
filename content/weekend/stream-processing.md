---
question: "Ops wants 'bookings per minute per event' on a live board, from the event stream, not from a nightly batch. How do you cut an endless stream into minutes, which clock decides the minute (the event's or the server's), when is a minute finished if events can arrive late, and what do you do with an event that arrives after its minute was closed?"
---

You will count bookings per minute with tumbling windows over event time. This is a stretch task. Read [Stream Processing](/chapters/stream-processing) first. You need the Kafka task (`message-queues-kafka-basics`) and the idempotent consumer task (`delivery-guarantees-idempotent-consumers`: `processed_messages`, offset commit after the effect).

### What to build

**1. A pure window function** in `src/windows.js`: `createWindows({ windowSeconds, latenessSeconds })` with `add(eventId, occurredAtMs)` that returns the list of windows that this event closed, as `[{ eventId, windowStart, bookings }]` (`windowStart` as an ISO time on a multiple of the window size), and a second return value or property telling that the event was dropped as late. It never reads the clock: time is only the `occurredAt` of the events. Rules:

- An event belongs to the window `[start, start + windowSeconds)` that contains its `occurredAt`.
- The watermark is the largest `occurredAt` seen so far minus `latenessSeconds` (one watermark for the whole worker).
- A window is closed (and reported once) when the watermark reaches its end.
- An event whose window is already closed is dropped as late and never changes a reported window; an out-of-order event whose window is still open is counted.

In `test/windows.test.js` write exactly three `node:test` tests: counting inside one window; an out-of-order event inside the lateness is counted; an event after its window closed is dropped.

**2. `workers/analytics.js`** (own process, broker `localhost:9094` when `KAFKA_BROKERS` is unset, Kafka group `analytics`, `WORKER_ID` default `main`, pid file `out/analytics-<WORKER_ID>.pid`, log `out/analytics-<WORKER_ID>.log`). It counts `booking.created` events, grouped by the event of their show (looked up from the show, the events carry only `showId`), with `WINDOW_SECONDS` (default `60`) and `LATENESS_SECONDS` (default `30`), using the function above. Duplicates are ignored through `processed_messages` (group `analytics`). When a window closes it upserts one row into `booking_rate_1m(event_id, window_start, bookings, PRIMARY KEY (event_id, window_start))` (a migration named `booking_rate`). For every late drop it logs `late-dropped id=<envelope id>`.

**3. `GET /internal/stream/rates?eventId=`** (operator login) returns `{"eventId":..,"windows":[{"windowStart":"..","bookings":N}]}` from the table, oldest first. No `eventId` is `422`.

In your notes file write what the worker loses when it restarts (the open windows are only in memory) and two ways to fix it.

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/analytics' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. Remove an old log first (`rm -f out/analytics-main.log`, the check counts lines in it). In another terminal, run `node workers/analytics.js`. Helpers (`ev` prints one message for the show `$S`: id `$1`, event time `$2`):

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Stream","category":"concert"}' | field id)
S=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id)
ev() { printf '%s|{"id":"%s","type":"booking.created","version":1,"occurredAt":"%s","data":{"bookingId":"w-%s","showId":"%s","showVersion":1,"userId":"alice","seatIds":["Z1"],"totalCents":100,"status":"pending"}}\n' "$S" "$1" "$2" "$1" "$S"; }
send() { kx kafka-console-producer.sh --bootstrap-server localhost:9092 --topic ticketing-events --reader-property parse.key=true --reader-property 'key.separator=|' 2>/dev/null; }
rates() { xcurl -s "localhost:3000/internal/stream/rates?eventId=$EV" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).windows.map(w=>w.windowStart+' '+w.bookings).join('\n')"; }
```

- [ ] The window function has its three tests. Expected: `# pass 3`, `# fail 0`:

  ```bash
  node --test test/windows.test.js 2>&1 | grep -E '^# (pass|fail)'
  ```
- [ ] Window 10:00 (events at 10:00:05, 10:00:20 and an out-of-order one at 10:00:58 that comes after 10:01:05, plus a repeat of the first) closes when an event at 10:01:40 moves the watermark to 10:01:10. It holds 3 bookings (the repeat is not counted twice). A late event at 10:00:30 after that is dropped and logged once. Expected: `2026-12-30T10:00:00.000Z 3`, then `1`:

  ```bash
  { ev e1 2026-12-30T10:00:05.000Z; ev e2 2026-12-30T10:00:20.000Z; ev e3 2026-12-30T10:01:05.000Z; ev e4 2026-12-30T10:00:58.000Z; ev e1 2026-12-30T10:00:05.000Z; ev e5 2026-12-30T10:01:40.000Z; ev e6 2026-12-30T10:00:30.000Z; } | send
  waitfor '[ "$(rates | wc -l)" -ge 1 ]'; waitfor '[ "$(grep -c late-dropped out/analytics-main.log)" -ge 1 ]'
  rates; grep -c late-dropped out/analytics-main.log
  ```
- [ ] An event at 10:03:00 moves the watermark past the end of window 10:01 (events at 10:01:05 and 10:01:40), which then closes with 2 bookings, and window 10:00 is unchanged. Expected: `2026-12-30T10:00:00.000Z 3`, `2026-12-30T10:01:00.000Z 2`:

  ```bash
  ev e7 2026-12-30T10:03:00.000Z | send
  waitfor '[ "$(rates | wc -l)" -ge 2 ]'; rates
  ```
- [ ] The endpoint is protected and validated. Expected: `401`, `403`, `422`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/internal/stream/rates?eventId=$EV"
  acurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/internal/stream/rates?eventId=$EV"
  xcurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/stream/rates
  ```
