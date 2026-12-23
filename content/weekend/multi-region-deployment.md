---
question: "Customers in Europe see 300 ms of latency to a server in India. You add a second region. Which requests can be answered there, which must travel home, and what does a user who just booked a seat see when they reload from the nearest region? What happens to them when their region is down?"
---

You will run a second region, answer catalogue reads next to the user, send everything else home, and make a user see their own write. This is a stretch task. It needs the Postgres follower `ticketing-pg-r1` on 5441 with its 2 second apply delay and `READ_DATABASE_URL` (the replication task), and the balancer `lb/server.js` on 8090 (the load balancing and blue-green tasks, for the pools). Read [Multi-Region Deployment](/chapters/multi-region-deployment) first.

### What to build

**1. Region name.** The setting `REGION` (default `us`) is returned as the header `X-Region` on every response.

**2. A secondary region.** The setting `HOME_REGION_URL` (default unset). Unset, the instance is the home region and behaves exactly as before. When it is set the instance is a secondary region:

- These requests are answered locally, from `READ_DATABASE_URL` (the follower): `GET /v1/events`, `GET /v1/events/{id}`, `GET /v1/events/{id}/shows`, `GET /v1/venues`, `GET /v1/venues/{id}`.
- Every other request (any write, the seat map, bookings, login) is answered with `307 Temporary Redirect` and `Location` set to `HOME_REGION_URL` plus the same path and query. A `307` keeps the method and the body, a `302` would not. Say in your notes why seat maps are not served from the follower.

**3. Read after write.** After a successful write (`POST`, `PUT`, `PATCH`, `DELETE` with a `2xx` answer) the home region adds the header `X-Read-After` with the current WAL position of the leader (`pg_current_wal_lsn()`, like `0/16B3748`). A client that sends that header on a read to a secondary region is served locally only if its follower has already replayed up to that position (`pg_last_wal_replay_lsn() >= <lsn>`, compare in SQL with `::pg_lsn`). If not, the answer is `307` to the home region.

**4. Routing and failover in the balancer.** A request with the header `X-Prefer-Region: eu` goes to the pool `eu` if it has a healthy backend, else to the active pool. Without the header, the active pool.

Earlier checks do not change. `RESET_DB=1` is only given to the home instance, as always.

### Done when

Start the home region: `REGION=us RESET_DB=1 node src/app.js`, run `setup`, and wait until the follower has the seed: `for i in $(seq 240); do [ "$(fsql 'SELECT count(*) FROM events')" -ge 3 ] && break; sleep 0.5; done` (about a minute at the most; if you removed the follower in the failover task, run the follower fixture of the replication task again first). Start the secondary: `REGION=eu HOME_REGION_URL=http://localhost:3000 READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`. Run the checks in order:

- [ ] Each region names itself, the catalogue is read locally, and writes and seat maps are sent home. Expected: `us eu`, then `200 eu`, then `307 http://localhost:3000/v1/events`, then `307`:

  ```bash
  for i in $(seq 100); do [ "$(fsql "SELECT count(*) FROM events WHERE id='$EVENT'")" = 1 ] && break; sleep 0.2; done
  echo $(curl -s -o /dev/null -w '%header{x-region}' localhost:3000/v1/events) $(curl -s -o /dev/null -w '%header{x-region}' localhost:3001/v1/events)
  curl -s -o /dev/null -w '%{http_code} %header{x-region}\n' localhost:3001/v1/events/$EVENT
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -X POST localhost:3001/v1/events -H 'content-type: application/json' -d '{"title":"x","category":"concert"}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3001/v1/shows/$SHOW/seats
  ```
- [ ] The follower's replay is paused (`pg_wal_replay_pause()`, so the result does not depend on how fast you paste, unlike the 2 second delay), then a write on the home region is not visible in the secondary, the header turns the stale read into a redirect, and once the replay is resumed the same read is served locally. Expected: `404 307`, then `200 eu`:

  ```bash
  fsql "SELECT pg_wal_replay_pause()" >/dev/null
  ocurl -s -D out/h.txt -o out/ev.json -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Written in us","category":"concert"}'
  LSN=$(grep -i '^x-read-after:' out/h.txt | cut -d' ' -f2 | tr -d '\r'); ID=$(node -pe "JSON.parse(require('fs').readFileSync('out/ev.json','utf8')).id")
  echo $(curl -s -o /dev/null -w '%{http_code}' localhost:3001/v1/events/$ID) $(curl -s -o /dev/null -w '%{http_code}' -H "X-Read-After: $LSN" localhost:3001/v1/events/$ID)
  fsql "SELECT pg_wal_replay_resume()" >/dev/null
  for i in $(seq 40); do C=$(curl -s -o /dev/null -w '%{http_code} %header{x-region}' -H "X-Read-After: $LSN" localhost:3001/v1/events/$ID); [ "$C" = "200 eu" ] && break; sleep 0.5; done; echo $C
  ```
- [ ] The balancer sends a client to its preferred region, and fails over when that region is down. In another terminal, run `LB_POOLS='us=http://localhost:3000,eu=http://localhost:3001' LB_ACTIVE=us node lb/server.js`. Expected: `eu us`, then, after stopping the secondary (Ctrl+C in its terminal), `us`:

  ```bash
  echo $(curl -s -o /dev/null -w '%header{x-region}' -H 'X-Prefer-Region: eu' localhost:8090/v1/events) $(curl -s -o /dev/null -w '%header{x-region}' localhost:8090/v1/events)
  : 'now stop the secondary, then:'
  for i in $(seq 30); do curl -s localhost:8090/__lb/backends | grep -q '"up":false' && break; sleep 0.5; done
  curl -s -o /dev/null -w '%header{x-region}\n' -H 'X-Prefer-Region: eu' localhost:8090/v1/events
  ```
