---
question: "The link between your database leader and its follower breaks in the middle of a sale. The seat map can still be read from the follower, but it may be seconds old. Do you show it, or return an error? Which parts of the platform are allowed to be wrong for a few seconds and which are not, and why is booking a seat a CP operation while browsing events is AP?"
---

You will make the seat map choose between consistency and availability when the leader cannot be reached, make the choice a setting, and prove what each side gives up. Read [CAP Theorem](/chapters/cap-theorem) first. This task needs the follower of the replication task (container `ticketing-pg-r1` on port 5441 with its 2 second apply delay; if it is stopped, `docker start ticketing-pg-r1`).

### What to build

Two settings, both read at start-up: `PARTITION_MODE` is `cp` (the default) or `ap`, and `LEADER_TIMEOUT_MS` (default `1000`) is how long any request may wait for the leader before it counts as unreachable (reads and writes alike; a paused database does not refuse, it just never answers). The server runs with `READ_DATABASE_URL` pointing at the follower.

When the leader cannot be reached (the connection is refused or the read takes longer than `LEADER_TIMEOUT_MS`):

- Every answer from the database carries `X-Served-By` (replication task: `leader` or `follower`). A `503` carries no `X-Served-By`, so `503 retry-after` is the only right answer in `cp` mode.
- `GET /v1/shows/{id}/seats` in `ap` mode is answered from the follower with `200`, the header `X-Served-By: follower` and the header `X-Stale: true`.
- The same request in `cp` mode answers `503` with a `Retry-After` header and never serves old data.
- Every write (booking a seat, cancelling) answers `503` with `Retry-After` in both modes. Nothing is written to the follower, which would not accept it anyway. In your notes file say why seats are a CP resource and the event list is not.

When the leader answers, nothing changes: the response is as before and has no `X-Stale` header. The server must go back to normal by itself when the leader returns, without a restart.

To cut the leader off without breaking anything, pause its container: `docker pause ticketing-pg` freezes the process, so connections hang instead of being refused, which is the harder case. Undo it with `docker unpause ticketing-pg`.

### Done when

Start the server with `PARTITION_MODE=ap LEADER_TIMEOUT_MS=500 READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB=1 node src/app.js`, run `setup`. The helpers: `caught-up` waits until the follower has replayed everything the leader has written, and `seats` prints the status of a seat map request followed by whichever of the headers `X-Served-By`, `X-Stale` and `Retry-After` it has (the value of the first two, the word `retry-after` for the last). The `--max-time` makes a hanging server show up as `000` instead of hanging the check:

```bash
caught-up() { L=$(sql "SELECT pg_current_wal_lsn()"); for i in $(seq 50); do [ "$(fsql "SELECT pg_last_wal_replay_lsn() >= '$L'::pg_lsn")" = t ] && return; sleep 0.2; done; echo not-caught-up; }
seats() { H=$(curl -s --max-time 5 -D - -o /dev/null localhost:3000/v1/shows/${1:-$SHOW}/seats | tr -d '\r'); echo "$(echo "$H" | awk 'NR==1{print $2}') $(echo "$H" | awk -F': ' 'tolower($1)=="x-served-by"{print $2}') $(echo "$H" | awk -F': ' 'tolower($1)=="x-stale"{print $2}') $(echo "$H" | awk -F': ' 'tolower($1)=="retry-after"{print "retry-after"}')" | xargs; }
```

- [ ] With the leader up, the seat map is answered and is not marked stale (the first request goes to the leader). Expected: `200 leader`:

  ```bash
  caught-up
  seats
  ```
- [ ] Prepare a seat that the follower does not know about yet, then cut the leader off. A new show is created and the follower catches up with it, then the follower's replay is paused (`pg_wal_replay_pause()`, so the result does not depend on how fast you type, unlike the 2 second apply delay), seat `A1` is booked on the leader, and the leader is paused too. In `ap` mode the seat map comes from the follower, says so, and still shows `A1` as free, which is the price of availability. Expected: `200 follower true`, `available`:

  ```bash
  S=$(newshow); caught-up
  fsql "SELECT pg_wal_replay_pause()" >/dev/null
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\"]}"
  docker pause ticketing-pg
  seats $S
  curl -s --max-time 5 localhost:3000/v1/shows/$S/seats | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(s=>s.id==='A1').status"
  ```
- [ ] Writes are refused while the leader is gone, with `Retry-After`, and nothing hangs. Expected: `503`, `true`:

  ```bash
  acurl -s --max-time 5 -D h.txt -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"B1\"]}"
  grep -qi '^retry-after:' h.txt && echo true
  ```
- [ ] The server heals by itself. Run `docker unpause ticketing-pg` (and resume the follower's replay) and wait until the seat map comes from the leader again (no `X-Stale`). Expected: `200 leader`:

  ```bash
  docker unpause ticketing-pg; fsql "SELECT pg_wal_replay_resume()" >/dev/null
  for i in $(seq 50); do R=$(seats $S); [ "$R" = "200 leader" ] && break; sleep 0.2; done; echo "$R"
  ```
- [ ] The same partition in `cp` mode. Restart with `RESET_DB= PARTITION_MODE=cp LEADER_TIMEOUT_MS=500 READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing node src/app.js` (the empty `RESET_DB=` keeps the data), run `setup` again, pause the leader. The seat map is refused, not stale. Then unpause it, and the `cp` server serves again without a restart. Expected: `503 retry-after`, then `200 leader`:

  ```bash
  docker pause ticketing-pg
  seats
  docker unpause ticketing-pg
  for i in $(seq 50); do R=$(seats); [ "$R" = "200 leader" ] && break; sleep 0.2; done; echo "$R"
  ```
