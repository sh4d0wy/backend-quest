---
question: "When a booking is confirmed the platform must send a notification, update analytics, refresh a search index and tell the organizer, and the booking code should not know any of them. How do you design the events, when exactly are they published, what happens when a subscriber is slow or throws, and what goes wrong if you publish before the commit?"
---

You will publish domain events inside the monolith and add the first subscriber. These events become the contract that later tasks (queues, Kafka, workers) carry unchanged. Read [Event-Driven Architecture](/chapters/event-driven-architecture) first. Your earlier emitter for seat changes stays as it is, this is a second, separate bus for business facts.

### What to build

**1. The envelope.** Every event is one object:

```json
{ "id": "<uuid>", "type": "booking.confirmed", "version": 1, "occurredAt": "<ISO time>", "data": { } }
```

Four types exist. The first three have `data` with exactly `bookingId`, `showId`, `showVersion` (the version of the show after the change), `userId`, `seatIds`, `totalCents` and `status`:

- `booking.created` (after a booking is made, status `pending`),
- `booking.confirmed` (after `PATCH` to `confirmed`, and after a successful pay),
- `booking.cancelled` (after a cancel by `DELETE`; cancelling a booking that is already cancelled publishes nothing).

The fourth, `show.created`, has `data` `{ showId, eventId, venueId, startsAt, ownerId }` and is published by `POST /v1/shows`. Names are past tense facts, not commands. Write the list of the four types and their `data` into your notes file: they are a public contract, and changing one later needs a new `version`.

**2. `src/events.js`.** It exports `publish(type, data)` and `subscribe(fn)`.

- `publish` builds the envelope, keeps it in a ring of the last 100 events, hands it to every subscriber and returns the envelope. It never throws, and it never waits for a subscriber: a subscriber that throws, rejects or is slow must not fail or delay the request, and must not stop the other subscribers. A failing subscriber is logged (its name, never the whole event).
- `subscribe(fn)` returns a function that removes the subscriber again.
- Call `publish` after the transaction has committed, never inside it. A transaction that rolls back, a request that ends in `409`, and a replay of an idempotent request (same `Idempotency-Key`) publish nothing. Think about what a subscriber would see if the event came out before the commit, and write it in your notes file.

**3. The first subscriber.** `src/subscribers/notifications.js` subscribes to `booking.confirmed` and appends the whole envelope as one JSON line to the file named by `NOTIFY_LOG` (default `out/notifications.log`; create the folder if it is missing, and add `out/` to `.gitignore`). It stands in for "send an e-mail". The app imports it once, in `src/app.js` only. Removing that one import must leave every booking route working.

**4. The operator view.** `GET /internal/events?limit=` (admin, `ops:read`) returns a JSON array of the last events, newest first. `limit` is a whole number from 1 (default 20), larger values are cut to 100, and anything else is `422`.

Earlier checks do not change.

### Done when

Run `rm -f out/notifications.log`, then start the server with `RESET_DB=1 node src/app.js` (the log must be gone before the start: a subscriber that keeps its file open would write to a deleted file) and run `setup`. Then add two helpers that make the checks short (`$SHOW`, `$EVENT` and `$VENUE` are from `setup`):

```bash
book() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":$1}"; }
types() { xcurl -s localhost:3000/internal/events | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).map((e) => e.type).join(' ')"; }
```

- [ ] One of every kind, newest first, and the envelope is right. Alice books and confirms, books again and cancels, and olga creates a show. Then: version 1, a UUID, a real time, exactly the agreed fields in `data`, the user and status of the booking, a numeric `showVersion`, and every event id is different. Expected: `show.created booking.cancelled booking.created booking.confirmed booking.created`, then `1 36 true bookingId,seatIds,showId,showVersion,status,totalCents,userId alice confirmed number`, `true`:

  ```bash
  B1=$(book '["A1","A2"]' | field id)
  acurl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$B1 -H 'content-type: application/json' -d '{"status":"confirmed"}'
  B2=$(book '["B1"]' | field id)
  acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B2
  ocurl -s -o /dev/null -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EVENT\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}"
  types
  xcurl -s localhost:3000/internal/events | node -pe "const e=JSON.parse(require('fs').readFileSync(0,'utf8')).find((e) => e.type === 'booking.confirmed'); [e.version, e.id.length, !isNaN(Date.parse(e.occurredAt)), Object.keys(e.data).sort().join(','), e.data.userId, e.data.status, typeof e.data.showVersion].join(' ')"
  xcurl -s localhost:3000/internal/events | node -pe "const l=JSON.parse(require('fs').readFileSync(0,'utf8')); new Set(l.map((e) => e.id)).size === l.length"
  ```
- [ ] Nothing is published for a failed request or a replay. Taking a taken seat is `409` and adds no event, and the same `Idempotency-Key` twice adds exactly one event in total. Expected: `409`, `unchanged`, `201`, `201`, `1`:

  ```bash
  N1=$(xcurl -s 'localhost:3000/internal/events?limit=100' | field length)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  N2=$(xcurl -s 'localhost:3000/internal/events?limit=100' | field length)
  [ "$N1" = "$N2" ] && echo unchanged
  for i in 1 2; do acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H 'Idempotency-Key: ev-1' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C1\"]}"; done
  N3=$(xcurl -s 'localhost:3000/internal/events?limit=100' | field length)
  echo $((N3 - N2))
  ```
- [ ] The subscriber wrote one line, for the confirmation only, and it holds the whole envelope (the loop waits for the file, which is written after the response). Expected: `1`, `booking.confirmed true`:

  ```bash
  for i in $(seq 50); do [ -s out/notifications.log ] && break; sleep 0.2; done
  wc -l < out/notifications.log | tr -d ' '
  tail -n 1 out/notifications.log | node -pe "const e=JSON.parse(require('fs').readFileSync(0,'utf8')); e.type + ' ' + (e.data.bookingId === '$B1')"
  ```
- [ ] The operator view: `limit` works, a customer is refused, a bad `limit` is `422`, and the ring holds at most 100 events even after 110 more are published. Expected: `2`, `403`, `422`, `100`:

  ```bash
  xcurl -s 'localhost:3000/internal/events?limit=2' | field length
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/events
  xcurl -s -o /dev/null -w '%{http_code}\n' 'localhost:3000/internal/events?limit=abc'
  for i in $(seq 55); do ID=$(book '["C2"]' | field id); acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$ID; done
  xcurl -s 'localhost:3000/internal/events?limit=1000' | field length
  ```
- [ ] A subscriber that cannot do its job must not break the booking. Restart with `NOTIFY_LOG=/proc/nope/notifications.log node src/app.js` (that folder can never be created), run `setup` again. The confirmation still works and is recorded, and the server still answers afterwards. The same is proved without HTTP by `test/events.test.js` (a `node --test` file for `src/events.js`: a subscriber that throws does not stop the next one or the publisher, `subscribe` returns a working unsubscribe, and the ring keeps only the newest 100; it needs at least 3 tests). Expected: `200`, `booking.confirmed`, `200`, `# fail 0`, `1`:

  ```bash
  B3=$(book '["A1"]' | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$B3 -H 'content-type: application/json' -d '{"status":"confirmed"}'
  xcurl -s localhost:3000/internal/events | field 'at(0).type'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events
  node --test --test-reporter=tap test/events.test.js 2>&1 | grep -E '^# fail'
  node --test --test-reporter=tap test/events.test.js 2>&1 | grep -E '^# tests' | awk '{print ($3 >= 3)}'
  ```
