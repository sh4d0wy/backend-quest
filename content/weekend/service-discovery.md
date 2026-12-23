---
question: "Autoscaling adds and removes app servers all day, one crashes without saying goodbye, and an instance moves to a new address. How does the gateway find healthy instances? Who registers them, how does a dead one disappear, what is cached and for how long, and what happens to callers when the registry itself is down?"
---

You will build a small service registry and make the gateway find the app by name instead of by a fixed address. Read [Service Discovery](/chapters/service-discovery) first. Needs the earlier task `api-gateway`.

### What to build

**1. `registry/server.js`.** A separate process (only `node:http`, no import from `src/`) on `REGISTRY_PORT` (default `8500`), data in memory.

- `PUT /v1/services/{name}/{id}` with `{ "url" }` registers an instance, and doing it again is the heartbeat. Answer `200`. The `url` must be an absolute `http:` or `https:` URL, anything else (`file:`, a missing value, not a string) is `422`, because every caller will connect to what is stored here. `name` and `id` must match `^[a-z0-9][a-z0-9-]{0,62}$`, otherwise `422`.
- `DELETE /v1/services/{name}/{id}` removes it (`204`, also when it is not there).
- `GET /v1/services/{name}` returns `{ "instances": [ { "id", "url", "lastSeenAt" } ] }` (ISO time), only the instances seen within `REGISTRY_TTL_SECONDS` (default `10`), ordered by `id`. An unknown service is an empty list, not `404`.

**2. Registration.** With `REGISTRY_URL` set (for example `http://localhost:8500`), the app registers as the service `app` after it listens. It advertises `SERVICE_URL` (default `http://localhost:<PORT>`) under the id `INSTANCE_ID` (default `app-<PORT>`), and sends a heartbeat every `REGISTRY_TTL_SECONDS` divided by 3 (the same setting, read by both sides). On `SIGTERM` it deregisters first and then exits. If the registry cannot be reached the process still starts and keeps serving, and keeps trying. Unset, nothing changes.

Every app response also gets `X-Instance` with the `INSTANCE_ID`.

**3. Lookup.** With `REGISTRY_URL` set, the gateway looks up `app` instead of using `APP_URL` (used when `REGISTRY_URL` is unset). A lookup result is cached for `DISCOVERY_CACHE_MS` (default `2000`) so the registry is not called for every request. Instances are chosen round robin, and a refresh of the list must keep the position of the rotation instead of starting at the first one again. No instance found is `502` at the gateway.

**4. Earlier checks.** Without `REGISTRY_URL` the checks of the gateway task pass as before. The payments service is not part of this task.

### Done when

Use a short TTL, so that expiry is quick: `REGISTRY_TTL_SECONDS=2`. In another terminal, run `REGISTRY_TTL_SECONDS=2 node registry/server.js`. Two helpers: `waitn <service> <count>` polls the registry until the service has that many instances (it gives up after about 12 seconds), `four` sends four requests through the gateway and prints how often each status came back:

```bash
waitn() { for i in $(seq 60); do [ "$(curl -s localhost:8500/v1/services/$1 | field instances.length)" = "$2" ] && return 0; sleep 0.2; done; return 1; }
four() { for k in 1 2 3 4; do curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/v1/venues; done | sort | uniq -c | awk '{print $2, $1}'; }
```

- [ ] The registry on its own: a good registration is `200`, a `file:` URL is `422`, a listed instance can be removed (`204`), an unknown service is an empty list, and an instance that stops sending heartbeats disappears by itself. Expected: `200`, `200`, `2`, `422`, `204`, `1`, `0`, `0`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:8500/v1/services/demo/d1 -H 'content-type: application/json' -d '{"url":"http://localhost:9001"}'
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:8500/v1/services/demo/d2 -H 'content-type: application/json' -d '{"url":"http://localhost:9002"}'
  curl -s localhost:8500/v1/services/demo | field instances.length
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:8500/v1/services/demo/d3 -H 'content-type: application/json' -d '{"url":"file:///etc/passwd"}'
  curl -s -o /dev/null -w '%{http_code}\n' -X DELETE localhost:8500/v1/services/demo/d1
  curl -s localhost:8500/v1/services/demo | field instances.length
  curl -s localhost:8500/v1/services/nothing | field instances.length
  waitn demo 0; echo $?
  ```
- [ ] The registry is not a single point of failure for starting, and the gateway finds the app by name. First restart the app with `REGISTRY_URL=http://localhost:8599 node src/app.js` (nothing listens there): it starts and serves. Then restart it with `REGISTRY_URL=http://localhost:8500 REGISTRY_TTL_SECONDS=2 INSTANCE_ID=app-a RESET_DB=1 node src/app.js` and run `setup` again. In another terminal, run `REGISTRY_URL=http://localhost:8500 DISCOVERY_CACHE_MS=500 node gateway/server.js` (stop the earlier gateway first). Expected: `200` (after the first restart), then `app-a http://localhost:3000`, `app-a`, `200` (through the gateway):

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/venues
  : 'after the second restart and the gateway:'
  waitn app 1
  curl -s localhost:8500/v1/services/app | field "instances.map((i) => i.id + ' ' + i.url).join(',')"
  curl -s -D - -o /dev/null localhost:3000/v1/venues | tr -d '\r' | grep -i '^x-instance:' | awk '{print $2}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/v1/venues
  ```
- [ ] A second instance of the app joins and the gateway spreads six requests evenly over the two (the first loop waits until the gateway knows both; the app of the previous check keeps running). The second instance runs on port `3001` with the gRPC port `50052` and no database reset. Expected: `app-a 3`, `app-b 3`:

  ```bash
  xi() { curl -s -D - -o /dev/null localhost:8080/v1/venues | tr -d '\r' | grep -i '^x-instance:' | awk '{print $2}'; }
  RESET_DB= PORT=3001 GRPC_PORT=50052 REGISTRY_URL=http://localhost:8500 REGISTRY_TTL_SECONDS=2 INSTANCE_ID=app-b node src/app.js &
  APPB=$!
  waitn app 2
  for i in $(seq 60); do [ "$(for k in 1 2 3 4; do xi; done | sort -u | wc -l | tr -d ' ')" = 2 ] && break; sleep 0.2; done
  for k in 1 2 3 4 5 6; do xi; done | sort | uniq -c | awk '{print $2, $1}'
  ```
- [ ] A clean shutdown (`SIGTERM`) removes the instance at once, before its time to live could run out, and a crash (`kill -9`, no goodbye) is noticed by the time to live, after which the gateway stops using the dead address without a restart. Expected: `1`, then `0`, then `200 4`:

  ```bash
  kill -TERM $APPB; wait $APPB 2>/dev/null
  curl -s localhost:8500/v1/services/app | field instances.length
  RESET_DB= PORT=3001 GRPC_PORT=50052 REGISTRY_URL=http://localhost:8500 REGISTRY_TTL_SECONDS=2 INSTANCE_ID=app-b node src/app.js &
  APPB=$!
  waitn app 2
  kill -9 $APPB; wait $APPB 2>/dev/null
  waitn app 1; echo $?
  for i in $(seq 60); do [ "$(four)" = "200 4" ] && break; sleep 0.2; done
  four
  ```

  Then write in your notes file what the gateway should do when the registry is down for ten minutes (keep the last known list or fail), why, and what a heartbeat interval of TTL/3 buys you compared with TTL/1, and how the payments client would use the same registry (what it would look up, and what it does when the list is empty).
