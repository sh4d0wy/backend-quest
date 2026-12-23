---
question: "You deploy at noon on a Friday and the new version is broken. How do you go back in seconds with no request lost? Why run two full copies, what happens to requests in flight at the moment of the switch, and why is the database migration the part that can still hurt you?"
---

You will run two versions of the server side by side behind the load balancer, switch traffic between them without losing a request, and make a database change that both versions survive. Read [Blue-Green Deployment](/chapters/blue-green-deployment) first. This task needs the balancer `lb/server.js` on port 8090 and a second instance on 3001 (the load balancing and horizontal scaling tasks), and curl 7.84 or newer.

### What to build

**1. Version.** The setting `APP_VERSION` (default `dev`) is returned as the header `X-App-Version` on every response of the server, including `404` and error responses.

**2. A slow request on demand.** The setting `APP_DELAY_MS` (default `0`) makes `GET /v1/venues` wait that long before it answers, so a request is "in flight" for a while.

**3. Pools in the balancer.** The balancer takes `LB_POOLS` (for example `blue=http://localhost:3000,green=http://localhost:3001`) and `LB_ACTIVE` (the pool that gets traffic, default the first). Only the active pool receives requests. `GET /__lb/backends` still lists every backend, now with its `pool`.

- `PUT /__lb/active` with `{"pool":"green"}` changes the active pool and answers `200 {"active":"green"}`. A pool name that does not exist answers `400`. A pool with no healthy backend answers `409` and nothing changes.
- The switch is graceful: a request the balancer already forwarded finishes on the pool that has it, and only new requests go to the new pool. Nothing in flight may be cut or answered with an error. Switching back is the same call, it is your rollback.

**4. An expand-compatible release.** Version 2 adds a column `subtitle` (text, nullable, no default needed) to `events` with a new migration file `NNN_event_subtitle.sql` (the next free number). The migration is the expand step: run `node src/migrate.js` while blue still serves (a start without `RESET_DB` refuses to run with a pending migration), then start green. Old code must keep working on the new schema. In your notes write the three steps for a change that is not that easy, renaming a column: expand, migrate and dual write, contract, and why each is a separate release.

Earlier checks do not change.

### Done when

Run these steps in order. Start blue: `APP_VERSION=v1 APP_DELAY_MS=300 JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB=1 node src/app.js` and run `setup`. Only now add the migration file of step 4 and run `node src/migrate.js` (expected `1 applied`) while blue serves. Start green: `APP_VERSION=v2 APP_DELAY_MS=300 JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js` (both with the key file of the scaling task, so a token works on both versions). In another terminal, run `LB_POOLS='blue=http://localhost:3000,green=http://localhost:3001' LB_ACTIVE=blue node lb/server.js`. Define the helpers:

```bash
ver() { curl -s -o /dev/null -w '%header{x-app-version}\n' "$@"; }
pools() { curl -s localhost:8090/__lb/backends | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).map(b => b.pool + ':' + b.up).sort().join(' ')"; }
```

- [ ] Every response says which version answered, and the balancer sends traffic to blue only. Expected: `v1 v2 v1`, then `blue:true green:true`, then `v1`:

  ```bash
  echo $(ver localhost:3000/v1/venues) $(ver localhost:3001/v1/venues) $(ver localhost:3000/nope)
  for i in $(seq 30); do [ "$(pools)" = "blue:true green:true" ] && break; sleep 0.5; done; pools
  ver localhost:8090/v1/venues
  ```
- [ ] Switching to green with 50 requests in flight loses none of them, and the next request is answered by v2. Expected: `50 200`, then `v2`:

  ```bash
  rm -f out/bg.txt; mkdir -p out
  for i in $(seq 50); do (curl -s -o /dev/null -w '%{http_code}\n' localhost:8090/v1/venues >> out/bg.txt &); done
  curl -s -X PUT localhost:8090/__lb/active -H 'content-type: application/json' -d '{"pool":"green"}' >/dev/null
  for i in $(seq 60); do [ "$(wc -l < out/bg.txt)" -ge 50 ] && break; sleep 0.5; done
  sort out/bg.txt | uniq -c | tr -s ' '
  ver localhost:8090/v1/venues
  ```
- [ ] Rolling back is the same call and loses nothing either. Expected: `50 200`, then `v1`:

  ```bash
  rm -f out/bg.txt
  for i in $(seq 50); do (curl -s -o /dev/null -w '%{http_code}\n' localhost:8090/v1/venues >> out/bg.txt &); done
  curl -s -X PUT localhost:8090/__lb/active -H 'content-type: application/json' -d '{"pool":"blue"}' >/dev/null
  for i in $(seq 60); do [ "$(wc -l < out/bg.txt)" -ge 50 ] && break; sleep 0.5; done
  sort out/bg.txt | uniq -c | tr -s ' '
  ver localhost:8090/v1/venues
  ```
- [ ] The balancer refuses a switch to a pool that is down or does not exist, and stays where it was. Stop green (Ctrl+C in its terminal) first. Expected: `409 400 v1`:

  ```bash
  for i in $(seq 30); do [ "$(pools)" = "blue:true green:false" ] && break; sleep 0.5; done
  echo $(curl -s -o /dev/null -w '%{http_code}' -X PUT localhost:8090/__lb/active -H 'content-type: application/json' -d '{"pool":"green"}') $(curl -s -o /dev/null -w '%{http_code}' -X PUT localhost:8090/__lb/active -H 'content-type: application/json' -d '{"pool":"purple"}') $(ver localhost:8090/v1/venues)
  ```
  Then start green again (same line as above), you need it in the next task.
- [ ] The old code (blue, v1) runs on the new schema: the column exists, is nullable, and v1 still creates events through the balancer. Expected: `YES`, then `201`:

  ```bash
  sql "SELECT is_nullable FROM information_schema.columns WHERE table_name='events' AND column_name='subtitle'"
  ocurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8090/v1/events -H 'content-type: application/json' -d '{"title":"Created through blue","category":"concert"}'
  ```
