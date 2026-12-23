---
question: "You are not sure the new version is good, so you send it 5% of the traffic. What do you watch, how long, and what number makes a machine (not a human at 3 a.m.) pull it back? Why is the canary's error rate compared per version and not across all traffic, and what must be true about your database and your API for two versions to run at the same time?"
---

You will split traffic between two versions by weight, inject faults into the new version on purpose, and write the script that ramps a canary up and rolls it back on its own. This task needs the pools and `X-App-Version` of the blue-green task (blue on 3000 as `v1`, green on 3001 as `v2`, the balancer on 8090). Read [Canary Releases](/chapters/canary-releases) first.

### What to build

**1. Weights in the balancer.**

- `PUT /__lb/weights` with `{"blue":95,"green":5}` sets how traffic is shared between pools and answers `200` with the weights. Both must be integers from 0 to 100 and sum to 100, and the names must be pools, else `400`. `GET /__lb/weights` returns the current ones. A pool with weight 0 gets nothing. `PUT /__lb/active` from the blue-green task now means weights 100 for that pool and 0 for the others.
- The split is deterministic, not random: use smooth weighted round robin, and start the rotation again on every `PUT`. Then the first 100 requests after a `PUT` are shared exactly as the weights say (95 and 5), which is what makes a check possible. Inside a pool with several backends use round robin.
- The balancer never retries or hides a `5xx` of a backend, the canary must see it.

**2. Chaos.** The setting `CHAOS_ERROR_RATE` (default `0`, a number from 0 to 1) makes an instance answer `500` for that share of requests. Make it deterministic: the request number `n` fails when `floor(n * rate)` is larger than `floor((n - 1) * rate)`, counting every request except those with the header `X-Client-Id: lb-probe` (the balancer's health checks, otherwise it would take the instance out of the pool). A `500` still carries `X-App-Version`.

**3. `scripts/canary.js`**, a command that ramps green through the steps 5, 25, 50 and 100 (percent of traffic). For each step it sets the weights, sends `CANARY_REQUESTS` requests (default `100`) to `GET /v1/venues` through the balancer, counts the answers whose `X-App-Version` is the green version and how many of them are `5xx`, and prints `step=<percent> green=<count> errors=<count> rate=<errors/green, 4 decimals>`. If the rate is above `CANARY_MAX_ERROR_RATE` (default `0.02`) it sets the weights back to `100/0` (blue gets everything), prints `ROLLED BACK at <percent>` and exits with `1`. After the last step it prints `PROMOTED` and exits `0` (green holds 100). Settings: `CANARY_URL` (default `http://localhost:8090`), `CANARY_GREEN_VERSION` (default `v2`), `CANARY_REQUESTS`.

Write in your notes what else a real canary should watch (latency, saturation, business metrics) and what the minimum traffic is for the error rate to mean anything.

Earlier checks do not change.

### Done when

Keep blue (`APP_VERSION=v1 RESET_DB=1 node src/app.js`) and the balancer (In another terminal, run `LB_POOLS='blue=http://localhost:3000,green=http://localhost:3001' LB_ACTIVE=blue node lb/server.js`) running. Start green for the first checks with `APP_VERSION=v2 CHAOS_ERROR_RATE=0.5 RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`. Wait until `curl -s localhost:8090/__lb/backends` shows green as up. Run the checks in order:

- [ ] The split is exact, an invalid set of weights is refused, and weight 0 sends nothing. Expected: `75 v1` and `25 v2` for the first command, then `400`, then `20 v1`:

  ```bash
  W() { curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:8090/__lb/weights -H 'content-type: application/json' -d "$1"; }
  cnt() { for i in $(seq $1); do curl -s -o /dev/null -w '%header{x-app-version}\n' localhost:8090/v1/venues; done | sort | uniq -c | tr -s ' '; }
  W '{"blue":75,"green":25}' >/dev/null; cnt 100
  W '{"blue":60,"green":60}'
  W '{"blue":100,"green":0}' >/dev/null; cnt 20
  ```
- [ ] The fault injection is exact and the balancer's probes are not hit by it. Expected: `5 200` and `5 500`, then `10 200`:

  ```bash
  for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code}\n' localhost:3001/v1/venues; done | sort | uniq -c | tr -s ' '
  for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Client-Id: lb-probe' localhost:3001/v1/venues; done | sort | uniq -c | tr -s ' '
  ```
- [ ] A bad canary is rolled back by the script, and traffic is back on blue. Expected: `exit=1`, `ROLLED BACK at 5`, then `100 0`, then `v1`:

  ```bash
  node scripts/canary.js > out/canary.log; echo exit=$?; tail -n 1 out/canary.log
  curl -s localhost:8090/__lb/weights | node -pe "const w = JSON.parse(require('fs').readFileSync(0,'utf8')); w.blue + ' ' + w.green"
  curl -s -o /dev/null -w '%header{x-app-version}\n' localhost:8090/v1/venues
  ```
- [ ] The threshold is a setting. Restart green with `APP_VERSION=v2 CHAOS_ERROR_RATE=0.1 RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js` (about 10% errors) and wait until it is up. With the default threshold the script rolls back. With `CANARY_MAX_ERROR_RATE=0.5` it goes all the way and green holds all traffic. Expected: `ROLLED BACK`, then `PROMOTED`, then `0 100`:

  ```bash
  node scripts/canary.js | grep -o 'ROLLED BACK'
  CANARY_MAX_ERROR_RATE=0.5 node scripts/canary.js | tail -n 1
  curl -s localhost:8090/__lb/weights | node -pe "const w = JSON.parse(require('fs').readFileSync(0,'utf8')); w.blue + ' ' + w.green"
  ```
