---
question: "At 3 a.m. a customer says their payment failed. You have one request id and ten services. How do you go from that id to the log lines, the latency graph and the one slow hop? What do you log, what must never be in a log, and why can a label like the raw URL take down your metrics system?"
---

You will make the server observable with structured logs, Prometheus metrics and a trace id that follows a request into the payments service. Read [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing) first. This task needs the gateway (`node gateway/server.js` on 8080) and the payments service (`node payments/server.js` on 3300) from the architecture tasks. Install `prom-client` (`npm install prom-client`).

### What to build

**1. One JSON line per request** in `src/log.js`. Every finished request writes one line with exactly these fields, and may add more:

`time` (ISO), `level`, `msg` (always `request` for this line), `requestId`, `traceId`, `spanId`, `parentSpanId` (`null` when the request starts a trace), `method`, `route`, `status`, `ms`.

- `route` is the route pattern with `:id` for every path parameter (`/v1/events/:id`), never the raw path. A path that matches no route is logged as `unmatched`.
- Never log headers, cookies, bodies or the query string. Passwords and tokens must not reach a log.
- `level` is `info` below 400, `warn` for 4xx and `error` for 5xx. `LOG_LEVEL` (`debug`, `info`, `warn`, `error`; default `info`) drops lines below it.
- `LOG_FILE` (default: stdout) is a path the lines are appended to instead. Both the app and the payments service honour it. The old `console.log` lines may stay, but they are not JSON lines.

**2. Metrics** with `prom-client`, served on `GET /metrics` (text format) on the app port. Count every request in `http_requests_total` with the labels `method`, `route` and `status` (same `route` rule as the log), and time it in the histogram `http_request_duration_seconds` (add a bucket at `0.3`, you will need it in a later task). The gateway and the balancer answer `403` for `/metrics`, so the public cannot read it.

**3. Trace context.** Accept the W3C header `traceparent: 00-<traceId 32 hex>-<parentId 16 hex>-<flags>`. If it is missing or malformed, start a new trace. Each request makes a new `spanId` (16 hex). Send `traceparent` with the same `traceId` and your own `spanId` as the parent when you call the payments service. The payments service writes the same JSON line (its `route` is its own pattern, such as `/charges`). Return `X-Request-Id` as before.

Earlier checks do not change.

### Done when

Remove the logs of earlier runs first (`mkdir -p out && rm -f out/app.log out/payments.log out/warn.log`, the log files are appended to). In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key LOG_FILE=out/payments.log node payments/server.js`. In another terminal, run `node gateway/server.js`. Restart the app with `PAYMENTS_API_KEY=local-only-payments-key LOG_FILE=out/app.log RESET_DB=1 node src/app.js`, then run `setup`. Run the checks in order:

- [ ] A request leaves one structured line, with the trace id it came with and without any secret. Expected: `request 0af7651916cd43dd8448eb211c80319c /v1/events/:id 200 b7ad6b7169203331`, then `0`:

  ```bash
  curl -s -o /dev/null -H 'traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' -H 'Cookie: sid=SECRETCOOKIE' -H 'Authorization: Bearer SECRETBEARER' "localhost:3000/v1/events/$EVENT?cursor=SECRETQUERY"
  for i in $(seq 50); do grep -q 0af7651916cd43dd8448eb211c80319c out/app.log && break; sleep 0.2; done
  grep '^{' out/app.log | tail -n 1 | node -pe "const l=JSON.parse(require('fs').readFileSync(0,'utf8')); [l.msg,l.traceId,l.route,l.status,l.parentSpanId].join(' ')"
  grep -c -E 'SECRETCOOKIE|SECRETBEARER|SECRETQUERY' out/app.log
  ```
- [ ] The counter and the histogram exist, labels are the route pattern, and 25 unknown paths do not create 25 label values. Expected: `true true true`:

  ```bash
  for i in $(seq 3); do curl -s -o /dev/null localhost:3000/v1/events/$EVENT; done
  for i in $(seq 25); do curl -s -o /dev/null localhost:3000/v1/nope-$i; done
  curl -s localhost:3000/metrics | node -e '
  const L = require("fs").readFileSync(0, "utf8").split("\n").filter(l => l && l[0] !== "#").map(l => { const m = l.match(/^(\w+)\{(.*)\}\s+(\S+)$/); return m && { n: m[1], v: +m[3], l: Object.fromEntries([...m[2].matchAll(/(\w+)="([^"]*)"/g)].map(x => [x[1], x[2]])) }; }).filter(Boolean);
  const ev = L.find(x => x.n === "http_requests_total" && x.l.method === "GET" && x.l.route === "/v1/events/:id" && x.l.status === "200");
  console.log([ev && ev.v >= 3, L.some(x => x.n === "http_request_duration_seconds_bucket"), !L.some(x => (x.l.route || "").includes("nope"))].join(" "));'
  ```
- [ ] The public side cannot read the metrics, and one trace id reaches payments with a new span. Expected: `403 200`, then `200`, then `true true true true`:

  ```bash
  echo $(curl -s -o /dev/null -w '%{http_code}' localhost:8080/metrics) $(curl -s -o /dev/null -w '%{http_code}' localhost:3000/metrics)
  S=$(newshow); B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/v1/bookings/$B/pay -H 'traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
  for i in $(seq 50); do grep -q '"route":"/v1/bookings/:id/pay"' out/app.log && break; sleep 0.2; done
  node -e '
  const rd = f => require("fs").readFileSync(f, "utf8").split("\n").filter(l => l[0] === "{").map(l => JSON.parse(l)).filter(l => l.traceId === "4bf92f3577b34da6a3ce929d0e0e4736");
  const a = rd("out/app.log").find(l => l.route === "/v1/bookings/:id/pay"), p = rd("out/payments.log")[0];
  console.log([!!a && !!p, a.parentSpanId === "00f067aa0ba902b7", p.parentSpanId === a.spanId, p.spanId !== a.spanId].join(" "));'
  ```
- [ ] The level filter works, and a request without `traceparent` starts a trace. Restart with `LOG_LEVEL=warn LOG_FILE=out/warn.log RESET_DB= node src/app.js` (no reset). Expected: `warn 404 true`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/venues; curl -s -o /dev/null localhost:3000/v1/nope
  for i in $(seq 50); do [ -s out/warn.log ] && break; sleep 0.2; done
  grep '^{' out/warn.log | node -e 'const L = require("fs").readFileSync(0, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(l => l.msg === "request"); console.log(L.map(l => l.level + " " + l.status).join(), /^[0-9a-f]{32}$/.test(L[0].traceId))'
  ```
