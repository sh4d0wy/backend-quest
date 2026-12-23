---
question: "Ten services each need retries, request ids and metrics for every call to every other service, written once in each language and library. What does a sidecar proxy take over, what does it cost (an extra hop, a control plane to run, retry storms), which calls may it retry safely, and when is a service mesh worth it compared with a shared library?"
---

You will build a tiny sidecar proxy that sits in front of the payments service and does three things the app should not have to know about: retry safely, forward the request id and count calls. Read [Service Mesh](/chapters/service-mesh) first. This is a stretch task and needs the earlier task `monolith-vs-microservices`.

### What to build

**Before you write any code:** commit your work (`git add -A && git commit -m "before the sidecar"`). The last check compares `src/` with this commit, so it can only fail if you commit first.

**`sidecar/proxy.js`.** A separate process (only `node:http`, no import from `src/`) on `SIDECAR_PORT` (default `15001`). It forwards every request to `SIDECAR_TARGET` (default `http://localhost:3300`, the payments service) and passes the answer back. The app needs no code change: it only gets `PAYMENTS_URL=http://localhost:15001`. Method, path, query, headers (including `Authorization`) and body pass through unchanged.

- **Retry once.** If the first attempt ends in a connection error or a `5xx` answer, and the request is idempotent, try exactly once more and return the second result. Idempotent means: the method is `GET`, `HEAD`, `PUT` or `DELETE`, or the request has an `Idempotency-Key` header. A plain `POST` is never retried: the sidecar cannot know whether the first attempt took effect. A `4xx` is never retried.
- **Request id.** Forward `X-Request-Id` to the target if the caller sent one that matches `^[A-Za-z0-9._-]{1,64}$`, otherwise make a UUID. Put the same value on the response.
- **Stats.** `GET /stats` (answered by the sidecar itself, never forwarded, never counted) returns `{ "routes": { "<METHOD> <route>": { "<status>": <count> } }, "retries": <number> }`. A call is counted once, with the status the caller finally got. `retries` counts every second attempt. The route label has a small, fixed set of values, never the raw path (a path with ids would create a new label for every charge): `/charges` is `/charges`, `/charges/<anything>` is `/charges/:id`, `/charges/<anything>/refund` is `/charges/:id/refund`, `/admin/mode` is itself, and every other path is `other`. For example `POST /charges` and `GET /charges/:id`.

Earlier checks do not change.

### Done when

Start the app with `PAYMENTS_URL=http://localhost:15001 PAYMENTS_API_KEY=local-only-payments-key RESET_DB=1 node src/app.js` and run `setup` and add `pcurl` (from the earlier task). In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js` (leave it running if it still runs from the earlier task). In a third terminal, run `node sidecar/proxy.js`. Run the checks in order.

- [ ] Paying goes through the sidecar with no change in the app, and the sidecar counted the charge. The route labels stay few, whatever the ids are: reading the charge twice and calling an unknown path add exactly two labels, and the raw id is nowhere in the stats. Expected: `200`, `1`, `GET /charges/:id | GET other | POST /charges`, `0`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings/$B/pay
  curl -s localhost:15001/stats | field 'routes["POST /charges"]["201"]'
  P=$(sql "SELECT payment_id FROM bookings WHERE id='$B'")
  pcurl -s -o /dev/null localhost:15001/charges/$P
  pcurl -s -o /dev/null localhost:15001/charges/$P
  pcurl -s -o /dev/null localhost:15001/whatever/123
  curl -s localhost:15001/stats | node -pe "Object.keys(JSON.parse(require('fs').readFileSync(0,'utf8')).routes).sort().join(' | ')"
  curl -s localhost:15001/stats | grep -c "$P"
  ```
- [ ] The retry rules, against a target that fails the first attempt of every request and answers the second one, and echoes the request id it got. The block starts that target on port `3996` and a second sidecar on port `15002`, and stops both at the end. A `GET` is retried and gets the id, a plain `POST` is not retried, a `POST` with an idempotency key is, and two retries were counted. Expected: `ok mesh-1`, `500`, `200`, `2`:

  ```bash
  node -e '
  const seen = {};
  require("http").createServer((q, r) => {
    const k = q.method + " " + q.url + " " + (q.headers["idempotency-key"] || "");
    seen[k] = (seen[k] || 0) + 1;
    if (seen[k] === 1) { r.statusCode = 500; return r.end("boom"); }
    r.end("ok " + (q.headers["x-request-id"] || "none"));
  }).listen(3996);
  ' &
  FIX=$!
  SIDECAR_PORT=15002 SIDECAR_TARGET=http://localhost:3996 node sidecar/proxy.js &
  SC=$!
  for i in $(seq 50); do curl -s -o /dev/null localhost:15002/stats && break; sleep 0.2; done
  curl -s -H 'X-Request-Id: mesh-1' localhost:15002/a; echo
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:15002/b
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Idempotency-Key: k' localhost:15002/c
  curl -s localhost:15002/stats | field retries
  kill $FIX $SC
  ```
- [ ] Without a request id the sidecar makes one and returns it on the response (a UUID has 36 characters), and an id with a space is replaced. Expected: `36`, `36`:

  ```bash
  pcurl -s -D - -o /dev/null localhost:15001/charges/$P | tr -d '\r' | grep -i '^x-request-id:' | awk '{print length($2)}'
  pcurl -s -D - -o /dev/null -H 'X-Request-Id: bad value' localhost:15001/charges/$P | tr -d '\r' | grep -i '^x-request-id:' | awk '{print length($2)}'
  ```
- [ ] The app did not change for this task (compared with the commit you made before you started). Expected: `0`. Then write in your notes file what a sidecar can never know about a request that a library inside the app can:

  ```bash
  git diff --stat -- src | wc -l | tr -d ' '
  ```
