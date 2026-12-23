---
question: "A superstar show goes on sale and 500,000 people hit Book at the same second for 8,000 seats. How do you keep the booking path alive, who gets in first and how do you prove it, and what does a person see while they wait? What stops someone from skipping the queue?"
---

You will put a waiting room in front of booking for the hottest shows and write the design behind it. Read [Design Ticket Booking](/chapters/design-ticket-booking) first. Needs `distributed-locking` and `redis-basics`. It is a stretch task.

### What to build

**1. The waiting room.** Two settings: `WAITING_ROOM_SHOWS` (a comma separated list of show ids, default empty: no show has a waiting room and nothing changes) and `ADMIT_PER_SECOND` (default `10`; `0` stops admission).

- `POST /v1/shows/{id}/queue` (login needed; `404` for a show not in the list) puts the caller in a Redis sorted set `tk:wr:<showId>:queue`, scored by join time, and returns `{"position": 3, "token": "...", "admitted": false}`. Joining again returns the same position and token (the sorted set `NX` flag keeps the first score). `position` is the rank among the people still waiting, starting at 1.
- A loop in every instance, every second, admits the `ADMIT_PER_SECOND` people at the head of the queue. Admitting is one atomic step in Redis (a Lua script or `ZPOPMIN`), so two instances never admit the same person, and each tick admits at most `ADMIT_PER_SECOND` people in total. An admitted person's token is stored as `tk:wr:<showId>:token:<token>` bound to their user id, with an expiry of `ADMISSION_TTL_SECONDS` (default `600`). Asking again then returns `{"position": 0, "token": "...", "admitted": true}`.
- `POST /v1/bookings` for a show in `WAITING_ROOM_SHOWS` needs the header `X-Admission-Token`; a missing, unknown, expired or someone else's token is `403` (problem+json). Other shows are untouched.
- `GET /internal/waiting-room` (admin) returns `{"waiting": n, "admitted": n, "maxAdmittedPerTick": n, "order": ["alice", ...]}` for this instance, where `maxAdmittedPerTick` is the most people it admitted in one tick and `order` lists the user ids in the order it admitted them.

**2. The document** `docs/design/ticket-booking.md` with the headings of `system-design-interview-framework`. Numbers: 500,000 people for 8,000 seats is how many failed attempts, what rate must the booking path take with the room at 200 admissions per second, and how long does the last person wait? Cover the hold (seat locked for 10 minutes, then released), what to do about bots and scalpers (the token is not enough), fairness against a random lottery, and what the page shows while waiting (position, estimated time, and why it must be an estimate).

Needs: container `ticketing-redis`. Run `setup` after the first start (`REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js`), then restart without `RESET_DB` using the lines in the checks: the data and the ids survive a normal restart. Earlier checks do not change.

### Done when

First start `REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js`, run `setup`. Restart with `REDIS_URL=redis://localhost:6380 WAITING_ROOM_SHOWS=$SHOW ADMIT_PER_SECOND=0 RESET_DB= node src/app.js` (put the actual id in the line), run `setup` again, and prepare:

```bash
as() { curl -s -H "Authorization: Bearer $(login $1)" "${@:2}"; }
join() { as $1 -X POST localhost:3000/v1/shows/$SHOW/queue; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
```

- [ ] With admission stopped, people queue in order of arrival, and nobody can book without a token. Five users join in the order alice, bob, olga, oscar, admin; joining twice keeps the place. Expected: `1 2 3 4 5`, then `3 false`, then `403`:

  ```bash
  for U in alice bob olga oscar admin; do join $U | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).position"; done | tr '\n' ' '; echo
  join olga | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); r.position+' '+r.admitted"
  as alice -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  ```
- [ ] A show without a waiting room is untouched. Expected: `201` (a booking on a new show, without any token):

  ```bash
  OSHOW=$(newshow)
  as alice -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$OSHOW\",\"seatIds\":[\"A1\"]}"
  ```
- [ ] Restart with `REDIS_URL=redis://localhost:6380 WAITING_ROOM_SHOWS=$SHOW ADMIT_PER_SECOND=2 ADMISSION_TTL_SECONDS=3600 RESET_DB= node src/app.js` (the real id of `$SHOW` in the line; the long admission time means a slow reader does not lose the tokens before the last check). Do not run `setup` again: check 2 made a newer show, and `setup` would pick it instead of the waiting-room show; `$SHOW` in your shell still holds the right one. The queue survived the restart, because it lives in Redis. Wait until all five are admitted. The loop never admitted more than 2 in one tick, and the people were admitted in the order they joined. Expected: `5 2`, then `alice bob olga oscar admin`:

  ```bash
  W() { xcurl -s localhost:3000/internal/waiting-room | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
  waitfor "[ \"\$(W 'r.admitted')\" = 5 ]"
  W "r.admitted+' '+r.maxAdmittedPerTick"
  W "r.order.join(' ')"
  ```
- [ ] A token works for its owner only, on its show. Alice books with her own token, bob tries to use alice's, a made-up token fails. Expected: `201 403 403`:

  ```bash
  TA=$(join alice | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).token")
  as alice -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H "X-Admission-Token: $TA" -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A2\"]}"
  as bob -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H "X-Admission-Token: $TA" -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A3\"]}"
  as bob -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H 'X-Admission-Token: made-up' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A3\"]}"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/ticket-booking.md --mention fairness,bot,hold,"waiting room"
  ```
