---
question: "One app server is killed during a sale, and later the database leader dies. What does a customer see in each case? How does the balancer avoid sending them to a dead server, when is it safe to retry a request, and why is retrying a payment dangerous? How do you promote a follower without ending up with two leaders, and which writes can you lose?"
---

You will make the balancer retry around a dead backend, and then promote the Postgres follower to leader and point the app at it. Read [Fault Tolerance & Failover](/chapters/fault-tolerance-failover) first. This task needs the balancer (the load balancing task) and the follower of the replication task (container `ticketing-pg-r1` on port 5441, 2 second apply delay). It changes your databases for good, so the last check puts them back.

### What to build

**1. Retry around a dead backend.** The balancer retries a request on another healthy backend when the connection to the chosen backend fails (refused or reset before any response byte), at most `LB_RETRIES` times (default `1`), and marks that backend down at once, without waiting for the health check. Only `GET`, `HEAD` and `OPTIONS` are retried; a `POST` that fails is answered `502` and is not retried. This is a deliberate simplification. A refused connection means nothing reached the backend, so retrying would be safe for any method; a reset after the request was sent is the ambiguous case (the backend may have done the work). A simple balancer cannot always tell the two apart, so it takes the safe rule. In your notes file write what nginx (`proxy_next_upstream`, which does not retry non-idempotent requests once sent) or Envoy do instead.

**2. Promote the follower, `scripts/failover.sh`.** It runs, in order: remove the apply delay of the follower (`ALTER SYSTEM RESET recovery_min_apply_delay`, then reload, so the last commits are applied now), then promote it with `pg_ctl promote` inside the container, and wait until `pg_is_in_recovery()` on it is `f`. It exits non-zero when something fails. After it, point the app at the new leader: `DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing` (and no `READ_DATABASE_URL`).

In your notes file write what makes split brain possible here (two databases that both accept writes) and what you would do to prevent it, and which commits can be lost when the leader dies without the follower having applied them.

### Done when

Start two instances (ports 3000 and 3001, as in the scaling task) and run `setup`. In another terminal, run `LB_PORT=8090 LB_BACKENDS=http://localhost:3000,http://localhost:3001 LB_RETRIES=1 LB_HEALTH_INTERVAL_MS=60000 node lb/server.js` (the health check is made too slow to help on purpose: only the retry can save the requests; by the start state of the load balancing task both backends count as up from the start, whatever the interval). The helper `kill3001` kills the instance on 3001 the hard way (it needs `lsof`):

```bash
kill3001() { command -v lsof >/dev/null || { echo "install lsof first"; return 1; }; kill -9 $(lsof -ti tcp:3001 -sTCP:LISTEN); }
```

- [ ] A backend dies without warning, and 20 reads through the balancer all succeed, because every request that picked the dead one was retried on the other. The balancer then knows it is down. Expected: `20 200`, `false`:

  ```bash
  kill3001
  for i in $(seq 20); do curl -s -o /dev/null -w '%{http_code}\n' localhost:8090/v1/venues; done | sort | uniq -c | awk '{print $1, $2}'
  curl -s localhost:8090/__lb/backends | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(b=>b.url.endsWith(':3001')).up"
  ```
- [ ] A write is not retried. In another terminal, run `RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`. Stop the balancer. In another terminal, run `LB_PORT=8090 LB_BACKENDS=http://localhost:3000,http://localhost:3001 LB_RETRIES=1 LB_HEALTH_INTERVAL_MS=60000 node lb/server.js` (by the start state of the load balancing task it counts both backends as up again, whatever the interval). Kill 3001 again, and send two bookings: the one that reached the dead backend gets `502`, the other `201`. Expected: `201 502`:

  ```bash
  kill3001
  for S in A1 A2; do acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8090/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$S\"]}"; done | sort | paste -sd' ' -
  ```
- [ ] Failover of the database: the leader dies, the script promotes the follower, and it accepts writes. Stop the instances, start one app on 3000 with `READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB=1 node src/app.js`, run `setup`, make a booking, and wait until the follower has everything. Then stop the app, `docker stop ticketing-pg`, and run the script. Expected: `true`, then `0`, `f`, `t`:

  ```bash
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C1\"]}"
  BEFORE=$(acurl -s localhost:3000/v1/bookings | grep -o '"id":"[^"]*"' | sort)
  L=$(sql "SELECT pg_current_wal_lsn()"); for i in $(seq 50); do [ "$(fsql "SELECT pg_last_wal_replay_lsn() >= '$L'::pg_lsn")" = t ] && break; sleep 0.2; done
  [ -n "$BEFORE" ] && echo true
  : 'now stop the app, then:'
  docker stop ticketing-pg
  bash scripts/failover.sh >/dev/null 2>&1; echo $?
  fsql "SELECT pg_is_in_recovery()"
  fsql "CREATE TEMP TABLE failover_probe(x int)" >/dev/null && echo t
  ```
- [ ] The app on the new leader shows the same bookings and takes new ones. Restart with `DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB= node src/app.js`, run `setup`. Expected: `true`, `201`:

  ```bash
  [ "$(acurl -s localhost:3000/v1/bookings | grep -o '"id":"[^"]*"' | sort)" = "$BEFORE" ] && echo true
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C2\"]}"
  ```
- [ ] Split brain, on purpose, and the way back. Stop the app and start the old leader again with `docker start ticketing-pg`: both databases now say they are not in recovery, both would accept writes. Then throw the promoted copy away, so the usual setup is back (`ticketing-pg` on 5440 as leader). The follower is recreated by the fixture of the replication task when a later task needs it. Expected: `f f`:

  ```bash
  docker start ticketing-pg
  for i in $(seq 40); do docker exec ticketing-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 0.5; done
  echo "$(sql 'SELECT pg_is_in_recovery()') $(fsql 'SELECT pg_is_in_recovery()')"
  docker rm -f -v ticketing-pg-r1
  ```
