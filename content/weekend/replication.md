---
question: "Sale day: 95% of the traffic is people browsing events and shows, and one Postgres leader is at its limit. You add a follower for the catalogue reads. What does a customer see right after an organizer creates an event, how do you give read-your-writes, and what do you do when the follower is 30 seconds behind or down? What can never come from a follower?"
---

You will add one Postgres follower and send the catalogue reads (events, venues, shows) to it, without ever showing a user their own write missing. Read [Replication](/chapters/replication) first. This task needs Docker (a second container) and takes the most setup of the database tasks, so the follower is given to you as a fixture. Your work is in the application.

### Run a follower (a fixture, not the task)

The leader is the container from the data modeling task. Replication needs a user and a `pg_hba.conf` line on the leader, once. The follower copies the leader with `pg_basebackup` the first time it starts, and starts normally after that, so `docker start` works after a reboot:

```bash
docker exec ticketing-pg psql -U postgres -c "CREATE ROLE rep REPLICATION LOGIN PASSWORD 'pw'"
docker exec ticketing-pg bash -c "echo 'host replication rep all scram-sha-256' >> \$PGDATA/pg_hba.conf"
docker exec ticketing-pg psql -U postgres -c "SELECT pg_reload_conf()"
docker run -d --name ticketing-pg-r1 --network ticketing-net -p 5441:5432 -e PGPASSWORD=pw --user postgres postgres:17 bash -c "chmod 700 /var/lib/postgresql/data; [ -s /var/lib/postgresql/data/PG_VERSION ] || pg_basebackup -h ticketing-pg -U rep -D /var/lib/postgresql/data -R -X stream; exec postgres"
```

To make the lag visible and the same on every run, the follower waits 2 seconds before it applies each commit. This is a real Postgres setting, so there is no code for it:

```bash
until docker exec ticketing-pg-r1 psql -U postgres -X -A -t -c "SELECT 1" >/dev/null 2>&1; do sleep 1; done
docker exec ticketing-pg-r1 psql -U postgres -c "ALTER SYSTEM SET recovery_min_apply_delay = '2s'" -c "SELECT pg_reload_conf()"
fsql() { docker exec -i ticketing-pg-r1 psql -U postgres -d ticketing -X -A -t -c "$1"; }
```

To throw it away: `docker rm -f -v ticketing-pg-r1`. The leader keeps working without it.

### What to build

**1. Two pools.** The server reads the setting `READ_DATABASE_URL` (for the follower above: `postgres://postgres:pw@localhost:5441/ticketing`). When it is not set there is no follower and everything goes to the leader, exactly as before, so no earlier check changes. Keep it unset for the earlier checks.

**2. Which reads may be stale.** Only `GET` requests for events, venues and shows (`/v1/events`, `/v1/events/{id}`, `/v1/events/{id}/shows`, `/v1/venues`, `/v1/venues/{id}`, `/v1/shows/{id}`) may come from the follower. Seat maps, bookings, all writes and everything a write reads first (creating a show reads its event) always use the leader. In your notes file say why for each of these.

**3. Read-your-writes.** Every response to a write has the header `X-Write-LSN`, the leader's `pg_current_wal_lsn()` read just after the write. A client that sends `X-Read-After: <that value>` on a read gets the answer from the follower only if the follower has replayed at least that far (`pg_last_wal_replay_lsn()`), otherwise from the leader. A value that is not an LSN is ignored. Every response says where it came from in the header `X-Served-By: leader` or `follower`.

**4. A follower that is down or too slow.** A read that cannot use the follower (it is stopped, or the connection fails within 500 ms) is answered by the leader, with `X-Served-By: leader` and a normal status. No error reaches the client.

**5. Lag you can see.** `GET /internal/replication` (the operator login of the earlier tasks) returns `{"followers":[{"state":"streaming","lagBytes":<number>}]}` from the leader's `pg_stat_replication`, where `lagBytes` is the distance between the leader's current position and what the follower has replayed.

### Done when

Start the server with `READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB=1 node src/app.js` (the other settings as before), run `setup`, and then run the follower fixture above, once, before the checks. The helper `get` prints the status and `X-Served-By` of one request:

```bash
until [ "$(sql 'SELECT count(*) FROM pg_stat_replication')" = 1 ]; do sleep 1; done
get() { curl -s -o /dev/null -D - "$@" | tr -d '\r' | awk 'NR==1{c=$2} tolower($1)=="x-served-by:"{s=$2} END{print c, s}'; }
```

- [ ] The follower streams from the leader, it is in recovery, and it has the 2 second delay. Expected: `streaming`, `t`, `2s`:

  ```bash
  sql "SELECT state FROM pg_stat_replication"
  fsql "SELECT pg_is_in_recovery()"
  fsql "SHOW recovery_min_apply_delay"
  ```
- [ ] Read-your-writes. Right after creating an event, a read that carries the write's position gets it from the leader. A plain read is answered by the follower, which has not replayed the write yet, and says `404`. After the delay the plain read finds it. Expected: `200 leader`, `404 follower`, `200 follower`, `200 follower`:

  ```bash
  ocurl -s -D h.txt -o ev.json -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Lag check","category":"movie"}'
  EV=$(field id < ev.json); LSN=$(grep -i '^x-write-lsn' h.txt | awk '{print $2}' | tr -d '\r')
  get -H "X-Read-After: $LSN" localhost:3000/v1/events/$EV
  get localhost:3000/v1/events/$EV
  sleep 4
  get localhost:3000/v1/events/$EV
  get -H "X-Read-After: $LSN" localhost:3000/v1/events/$EV
  ```
- [ ] Seat maps and bookings never come from the follower, and a header that is not an LSN is ignored. Expected: `200 leader`, `200 leader`, `200 follower`:

  ```bash
  get localhost:3000/v1/shows/$SHOW/seats
  get -H "Authorization: Bearer $TOKEN" localhost:3000/v1/bookings
  get -H 'X-Read-After: nonsense' localhost:3000/v1/shows/$SHOW
  ```
- [ ] The lag is visible: right after a write the follower is behind, and after the delay it has caught up. Expected: `streaming`, `true`, `0`:

  ```bash
  ocurl -s -o /dev/null -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Lag 2","category":"movie"}'
  xcurl -s localhost:3000/internal/replication | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).followers[0].state"
  xcurl -s localhost:3000/internal/replication | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).followers[0].lagBytes>0"
  sleep 4
  xcurl -s localhost:3000/internal/replication | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).followers[0].lagBytes"
  ```
- [ ] With the follower stopped, reads still work and come from the leader. When it is back and streaming, they come from the follower again. Expected: `200 leader`, `200 follower`:

  ```bash
  docker stop ticketing-pg-r1 >/dev/null
  get localhost:3000/v1/events/$EV
  docker start ticketing-pg-r1 >/dev/null
  until [ "$(sql 'SELECT count(*) FROM pg_stat_replication')" = 1 ]; do sleep 1; done; sleep 4
  get localhost:3000/v1/events/$EV
  ```
