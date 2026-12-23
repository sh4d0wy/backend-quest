---
question: "Show the ten events that sold the most seats today and this week, updated live, for a million viewers. What do you store and in which structure, how do you get a weekly ranking without recounting every booking, and what do you answer when the store is down: an old list, an empty list or an error?"
---

You will build a sales leaderboard on Redis sorted sets and write the design behind it. Read [Design Leaderboard / Top-K](/chapters/design-leaderboard) first. Needs `redis-basics` and `event-driven-architecture`. It is a stretch task.

### What to build

**1. Counting.** A subscriber `src/subscribers/leaderboard.js` (like the notification subscriber of `event-driven-architecture`; removing its import leaves bookings working) handles `booking.confirmed`: it looks up the event of the show and runs `ZINCRBY tk:lb:sales:<yyyy-mm-dd> <seats> <eventId>`, where `seats` is the number of seats of the booking and the date is the **UTC day of the envelope's `occurredAt`**. A day key gets an expiry of 8 days. A cancelled booking is not counted. The envelope `id` is remembered (`SET tk:lb:seen:<id> 1 NX EX 86400`), so an envelope that is delivered twice counts once.

**2. Reading.** `GET /v1/leaderboard?window=day|week&limit=` (public) returns `{"window", "items": [{"rank", "eventId", "title", "seats"}]}`, best first, ties broken by `eventId` ascending (Redis breaks ties by reverse member order, so decide it yourself). `window` defaults to `day`, `limit` to `10`, at most `100`; anything else is `400`. `day` is today's key (UTC). "Now" comes from one function, `src/clock.js` `now()`, which also stamps the `occurredAt` of the events; the setting `FIXED_NOW` (an ISO instant, default unset: the real clock) makes it return that instant, so a check does not depend on the date it runs on or on midnight. `week` is today and the six days before: one `ZUNIONSTORE` of those seven keys into a temporary key (give it a short expiry), recomputed for each request, not seven reads added up in Node.

**3. Failure.** When Redis does not answer within `LEADERBOARD_TIMEOUT_MS` (default `500`) or is down, the route answers `503` problem+json with `Retry-After`, never `200` with an empty or an old list: a wrong ranking is worse than none. Booking is not affected by a Redis outage (the subscriber logs and goes on); say in the document what that costs and how you would repair the counts.

**4. The document** `docs/design/leaderboard.md` with the headings of `system-design-interview-framework`. Numbers: 3,000 confirmed bookings per second at peak is how many `ZINCRBY` per second, how much memory do 1 million members take in a sorted set (about 100 bytes each), and how long does a `ZUNIONSTORE` of 7 keys with 1 million members take compared with 100 days of them? Cover why a sorted set (skip list) and not `ORDER BY ... LIMIT` over bookings, rolling windows against fixed ones, exact against approximate top-k (count-min sketch and heavy hitters when there are billions of keys), sharding one hot leaderboard, and how a counter is rebuilt from the booking table after data loss.

Needs: container `ticketing-redis`. Restart with `FIXED_NOW=2027-01-15T12:00:00.000Z REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js` (the clock stands still at that instant, so every day key below is the same whenever you run the checks). RESET_DB flushes Redis as before. Earlier checks do not change.

### Done when

Run `setup` after the restart (`$EVENT` and `$SHOW` are the first event and its show). Make a second event with a show, then confirm 3 seats of the first event (alice), 1 seat of the second (bob), and cancel one more booking:

```bash
day() { node -pe "new Date(Date.parse('2027-01-15T12:00:00.000Z')-$1*864e5).toISOString().slice(0,10)"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
board() { curl -s "localhost:3000/v1/leaderboard?$1" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); r.items.map(i=>i.rank+':'+(i.eventId==='$EVENT'?'E1':'E2')+':'+i.seats).join(' ')"; }
E2=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Second","category":"movie"}' | field id)
S2=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$E2\",\"venueId\":\"$VENUE\",\"startsAt\":\"2027-01-02T10:00:00.000Z\",\"priceCents\":10000}" | field id)
B1=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\",\"A3\"]}" | field id)
acurl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$B1 -H 'content-type: application/json' -d '{"status":"confirmed"}'
B2=$(curl -s -H "Authorization: Bearer $(login bob)" -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S2\",\"seatIds\":[\"A1\"]}" | field id)
curl -s -o /dev/null -H "Authorization: Bearer $(login bob)" -X PATCH localhost:3000/v1/bookings/$B2 -H 'content-type: application/json' -d '{"status":"confirmed"}'
B3=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A4\"]}" | field id)
acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B3
```

- [ ] The day board counts confirmed seats only, and ranks by them. Expected: `1:E1:3 2:E2:1`, then `zset` (the key is a sorted set):

  ```bash
  waitfor "[ \"\$(rcli ZCARD tk:lb:sales:$(day 0))\" = 2 ]"; board 'window=day'
  rcli TYPE tk:lb:sales:$(day 0)
  ```
- [ ] The week is the union of the last seven days, today included and the eighth day not. Put 4 seats for the second event two days ago, 6 five days ago, and 100 for the first event on the day seven days ago (outside the window). Expected: `1:E2:11 2:E1:3`:

  ```bash
  rcli ZINCRBY tk:lb:sales:$(day 2) 4 $E2 >/dev/null; rcli ZINCRBY tk:lb:sales:$(day 5) 6 $E2 >/dev/null; rcli ZINCRBY tk:lb:sales:$(day 7) 100 $EVENT >/dev/null
  board 'window=week'
  ```
- [ ] Parameters are checked. Expected: `1:E1:3`, then `400 400 400`:

  ```bash
  board 'window=day&limit=1'
  for Q in 'window=month' 'limit=0' 'limit=101'; do curl -s -o /dev/null -w '%{http_code} ' "localhost:3000/v1/leaderboard?$Q"; done; echo
  ```
- [ ] A Redis outage is an error, not a wrong ranking. Pause the container, ask, unpause. Expected: `503 true`, then `200`:

  ```bash
  docker pause ticketing-redis
  curl -s -m 5 -o /dev/null -D out/h.txt -w '%{http_code} ' 'localhost:3000/v1/leaderboard?window=day'; tr -d '\r' < out/h.txt | awk 'tolower($1)=="retry-after:"{f=1} END{print (f?"true":"false")}'
  docker unpause ticketing-redis
  curl -s -o /dev/null -w '%{http_code}\n' 'localhost:3000/v1/leaderboard?window=day'
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/leaderboard.md --mention "sorted set",zunionstore,"count-min",window
  ```
