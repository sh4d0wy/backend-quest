---
question: "Two organizers edit the same event in two browser tabs, and two customers book overlapping seats in opposite order. Which one gets a version check and which one a row lock, and why? What does each client see on a conflict, what happens to a customer who waits for a lock that never opens, and how do you rule out deadlocks?"
---

You will use both kinds of locking where each one fits: a version check for slow human edits, and row locks (with an order and a timeout) for the short, hot seat holds. Read [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking) first.

### What to build

**1. Optimistic: editing an event.** Add `version` to `events` (integer, starts at 0, in `db/schema.sql`). `GET /v1/events/{id}` returns it as the `ETag` header, in quotes (`"0"`). Add `PATCH /v1/events/{id}`, for the organizer who owns the event (or an admin), with the fields `title`, `description` and `category`, all optional. It needs the header `If-Match` with the `ETag` the client read:

- no `If-Match`: `428`;
- `If-Match` that is not the current version: `412` (and nothing changes);
- otherwise `200` with the event, the version is one higher, and the response has the new `ETag`.

The check and the write are one statement (`UPDATE ... WHERE id = $1 AND version = $2`), not a read in the code followed by a write. The version is not part of the JSON body. The setting `EDIT_DELAY_MS` (default `0`) makes the PATCH wait that long after it has read the event and before it writes, which stands for a slow editor.

**2. Pessimistic: the seats.** Taking a hold locks the seat rows. Two bookings of the same seats in opposite order (`A1,A2` and `A2,A1`) at the same moment must not deadlock: one wins (`201`) and the other gets `409`. The setting `LOCK_DELAY_MS` (default `0`) makes the code wait that long after each single seat lock is taken, which makes the bad interleaving certain. Put the wait where one seat is locked. The setting `LOCK_TIMEOUT_MS` (no default, no limit when it is not set) is the longest a booking waits for a seat lock held by somebody else (a Postgres `lock_timeout` for that transaction). When it runs out the booking answers `503` with `Retry-After: 1`, not `500`, and not after the other transaction has finished.

Write in your notes file why the event edit is optimistic and the seat hold is not, and what you would do if the seat hold were slow (a payment inside the lock).

Earlier checks do not change. The `PATCH` is new, and a failed lock changes nothing.

### Done when

Run the checks in order, after `setup`, on a freshly started server: `EDIT_DELAY_MS=300 LOCK_DELAY_MS=300 LOCK_TIMEOUT_MS=1500 RESET_DB=1 node src/app.js`. The checks use the organizer login `ocurl` (from the RBAC task).

- [ ] The version is the `ETag`, a missing `If-Match` is refused, and a stale one is refused. Expected: `"0"`, `200`, `412`, `428`:

  ```bash
  EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Locks","category":"movie"}' | field id)
  curl -s -D - -o /dev/null localhost:3000/v1/events/$EV | grep -i '^etag' | awk '{print $2}' | tr -d '\r'
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/events/$EV -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Locks 2"}'
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/events/$EV -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Locks 3"}'
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/events/$EV -H 'content-type: application/json' -d '{"title":"Locks 4"}'
  ```
- [ ] Two edits that start together with the same `ETag`: one wins and one is refused, never both, and the version went up once. Expected: `200 412`, `1`:

  ```bash
  EV2=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Race","category":"movie"}' | field id)
  for T in One Two; do (ocurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/events/$EV2 -H 'content-type: application/json' -H 'If-Match: "0"' -d "{\"title\":\"$T\"}" &); done | sort | tr '\n' ' '; echo
  sql "SELECT version FROM events WHERE id='$EV2'"
  ```
- [ ] Two bookings of the same two seats in opposite order, started together: one wins, the other is refused, and the database log has no deadlock. Expected: `201 409`, `0`:

  ```bash
  S=$(newshow); T0=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  for SEATS in '"A1","A2"' '"A2","A1"'; do (acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[$SEATS]}" &); done | sort | tr '\n' ' '; echo
  docker logs ticketing-pg --since $T0 2>&1 | grep -c 'deadlock detected'
  ```
- [ ] A booking does not wait for ever for a seat that another transaction holds. A second session locks seat `C1` for 4 seconds, the booking of `C1` answers `503` after the timeout, and once the lock is gone the same booking works. Expected: `503`, `201`:

  ```bash
  (sql "BEGIN; SELECT 1 FROM seats WHERE show_id='$S' AND id='C1' FOR UPDATE; SELECT pg_sleep(4); COMMIT" >/dev/null &); sleep 1
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"C1\"]}"
  sleep 5
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"C1\"]}"
  ```
