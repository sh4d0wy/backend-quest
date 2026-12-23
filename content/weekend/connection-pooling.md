---
question: "On sale day 20 app servers each open up to 10 connections to a Postgres that allows 100. What happens, how do you size the pool of one server, and what does a request see when the pool is empty? Why is a connection that was not returned worse than a slow query, and where would a pooler like PgBouncer fit?"
---

You will bound the database connections of the server, say what happens when they run out, and prove that every path gives its connection back. Read [Connection Pooling](/chapters/connection-pooling) first.

### What to build

**1. One bounded pool.** The server uses one `pg.Pool` for everything (as the data modeling task asked), sized by the settings `PG_POOL_MAX` (default `10`) and `PG_POOL_TIMEOUT_MS` (default `2000`, how long a request waits for a free connection). Every connection has `application_name` `ticketing-app`, so you can find it in `pg_stat_activity`. A connection that fails while idle must not crash the process.

**2. When the pool is empty.** A request that waits longer than `PG_POOL_TIMEOUT_MS` answers `503` with `Retry-After: 1`, not `500` and not a hang.

**3. See the pool.** `GET /internal/pool` (the operator login) returns `{"max":..,"total":..,"idle":..,"waiting":..}`.

**4. A slow query on demand.** The setting `DB_DELAY_MS` (default `0`) makes the seat map (`GET /v1/shows/{id}/seats`) hold its connection that many milliseconds longer, as a slow query would. Do it on the same connection that reads the seats.

**5. Give it back on every path.** Every place that takes a connection (a transaction, a loop that needs several statements on one connection) gives it back when it succeeds, when it throws and when it returns early. In your notes file write the budget: how many connections `max_connections` allows, how many your instances may open together, and what is left for you to connect with.

Earlier checks do not change.

### Done when

Run the checks in order, after `setup`, on a freshly started server: `PG_POOL_MAX=3 DB_DELAY_MS=300 RESET_DB=1 node src/app.js`. The helper `peak` samples the number of connections of the server for about 4 seconds and prints the highest one it saw:

```bash
peak() { M=0; for i in $(seq 40); do N=$(sql "SELECT count(*) FROM pg_stat_activity WHERE application_name='ticketing-app'"); [ "$N" -gt "$M" ] && M=$N; sleep 0.05; done; echo $M; }
```

- [ ] Twelve seat maps at the same moment, with a pool of 3: the server never opens more than 3 connections, and it does use all 3. Expected: `3`:

  ```bash
  for i in $(seq 12); do (curl -s -o /dev/null localhost:3000/v1/shows/$SHOW/seats &); done
  peak
  ```
- [ ] Afterwards the pool is back to rest: the maximum is what you set, nobody waits, and every connection is idle. Expected: `3 0 true`:

  ```bash
  xcurl -s localhost:3000/internal/pool | node -pe "const p=JSON.parse(require('fs').readFileSync(0,'utf8')); [p.max, p.waiting, p.idle === p.total].join(' ')"
  ```
- [ ] When the pool is too small and too slow, requests are refused with `503`, and one succeeds. Restart with `PG_POOL_MAX=1 PG_POOL_TIMEOUT_MS=200 DB_DELAY_MS=600 RESET_DB=1 node src/app.js`, run `setup` again, then send 4 seat maps at the same moment. Expected: `200 503 503 503`:

  ```bash
  for i in $(seq 4); do (curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/shows/$SHOW/seats &); done | sort | tr '\n' ' '; echo
  ```
- [ ] Nothing leaks. Restart with `PG_POOL_MAX=2 PG_POOL_TIMEOUT_MS=500 RESET_DB=1 node src/app.js`, run `setup` again. Take a seat, then try the same seat 20 times (each fails with `409` through the code path that is most likely to leak), and then read a seat map: it still works, and no connection is stuck. Expected: `20 409`, `200`, `true`:

  ```bash
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"D5\"]}"
  for i in $(seq 20); do acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"D5\"]}"; done | sort | uniq -c | tr -s ' '
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/shows/$SHOW/seats
  xcurl -s localhost:3000/internal/pool | node -pe "const p=JSON.parse(require('fs').readFileSync(0,'utf8')); p.idle === p.total && p.waiting === 0"
  ```
