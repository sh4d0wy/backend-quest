---
question: "Mobile apps, the web site and partners all call your platform, and next quarter payments, catalog and booking become separate services. Where do TLS, request ids, timeouts, rate limits and auth live? What must the gateway never do, how do you keep operator endpoints off the internet, and what does a client see when a service behind it is slow or down?"
---

You will put a small API gateway in front of the app. It is a reverse proxy and nothing else: no business rules. Read [API Gateway](/chapters/api-gateway) first. Needs the earlier task `monolith-vs-microservices`.

### What to build

**1. `gateway/server.js`.** A separate process (use only `node:http`, no import from `src/`) on `GATEWAY_PORT` (default `8080`). It forwards every request to the upstream `APP_URL` (default `http://localhost:3000`). Method, path with query, headers and body pass through and so does the answer (status, headers, body). Stream the bodies, do not buffer them: an SSE stream or a long poll must still work through the gateway. Remove the hop-by-hop headers (`Connection`, `Keep-Alive`, `Transfer-Encoding`, `Upgrade`, `Proxy-*`, `TE`, `Trailer`). WebSockets are not proxied: clients connect to the app directly. If the client goes away, cancel the upstream request.

**2. Request id.** Every request gets an `X-Request-Id`. Keep the value of the client's header only if it matches `^[A-Za-z0-9._-]{1,64}$` (anything else could forge or break log lines), otherwise make a new UUID. The same id goes to the app and comes back on the response. The app now also echoes `X-Request-Id` on every response (the value it received if that matches the same pattern `^[A-Za-z0-9._-]{1,64}$`, otherwise a new UUID, so a direct call to port 3000 cannot put a forged value into logs or the `500` body either), and the request id in the body of your `500` answer is this value.

**3. Forwarding headers.** The gateway sets `X-Forwarded-For` to the address of the socket it was called from, and replaces any value the client sent (a client must not be able to choose its own address), and sets `X-Forwarded-Proto` to `http`. The app gets the setting `TRUST_PROXY` (default off). Only with `TRUST_PROXY=1` the first value of `X-Forwarded-For` is used as the client address for the `ip:<addr>` key of your rate limiter. Off, the header is ignored. The app must never trust it by default.

**4. Operator paths stay inside.** `/internal` and everything below it, and `/metrics`, answer `403` with an `application/problem+json` body, whatever the caller sends. Decide on the normalised path: resolve `..` and `//`, and decode percent-escapes and compare without regard to letter case (Express routes are case-insensitive, so `/INTERNAL/config` reaches the operator routes), or `/%69nternal/x` and `/INTERNAL/x` walk past the rule.

**5. Failures.** The gateway waits at most `GATEWAY_TIMEOUT_MS` (default `5000`) for the upstream to start answering and then answers `504`. If the upstream cannot be reached it answers `502`. Both are `application/problem+json` and carry the request id.

Keep earlier checks on `localhost:3000`. The gateway is one more way in, and it must not change an answer.

### Done when

Start the app with `RESET_DB=1 node src/app.js` and run `setup`. In another terminal, run `node gateway/server.js`. Run the checks in order.

- [ ] Through the gateway the answers are the same as direct (including a query string), a login-only call works with the token, and an unknown path is a plain `404`. Expected: `same`, `same`, `201`, `404`:

  ```bash
  [ "$(curl -s localhost:8080/v1/events/$EVENT)" = "$(curl -s localhost:3000/v1/events/$EVENT)" ] && echo same
  [ "$(curl -s 'localhost:8080/v1/events?limit=1')" = "$(curl -s 'localhost:3000/v1/events?limit=1')" ] && echo same
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/v1/nope
  ```
- [ ] A request without an id gets a UUID (length 36), a good client id is kept, an id with a space or a symbol is replaced, and the app echoes an id too. Expected: `36`, `abc-123`, `36`, `abc-123`:

  ```bash
  rid() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | grep -i '^x-request-id:' | awk '{sub(/^[^ ]+ /,""); print}'; }
  rid localhost:8080/v1/venues | awk '{print length($0)}'
  rid -H 'X-Request-Id: abc-123' localhost:8080/v1/venues
  rid -H 'X-Request-Id: bad value!' localhost:8080/v1/venues | awk '{print length($0)}'
  rid -H 'X-Request-Id: abc-123' localhost:3000/v1/venues
  ```
- [ ] The operator paths are closed at the gateway, also through tricks (the `--path-as-is` call keeps the `..`), and the answer is a problem document. Expected: `403 403 403 403 403 403 403`, `403`, `1`:

  ```bash
  for P in /internal/anything /internal /metrics /metrics/x /%69nternal/anything //internal/anything /INTERNAL/config; do curl -s -o /dev/null -w '%{http_code} ' "localhost:8080$P"; done; echo
  curl -s -o /dev/null -w '%{http_code}\n' --path-as-is 'localhost:8080/v1/../internal/anything'
  curl -s -D - -o /dev/null localhost:8080/internal/anything | grep -ci 'content-type: application/problem+json'
  ```
- [ ] A silent upstream gives `504` and a closed one gives `502`, both as problem documents. This starts a second gateway on port `8083` and an upstream on port `3998` that accepts and never answers, and stops them at the end. Expected: `504`, `502`, `1`:

  ```bash
  node -e "require('http').createServer(()=>{}).listen(3998)" &
  SILENT=$!
  GATEWAY_PORT=8083 APP_URL=http://localhost:3998 GATEWAY_TIMEOUT_MS=300 node gateway/server.js &
  GW=$!
  for i in $(seq 50); do curl -s -o /dev/null localhost:8083/ && break; sleep 0.2; done
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8083/v1/venues
  kill $SILENT
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8083/v1/venues
  curl -s -D - -o /dev/null localhost:8083/v1/venues | grep -ci 'application/problem+json'
  kill $GW
  ```
- [ ] The client address cannot be forged. Restart the app with `RATE_BURST=3 RATE_REFILL=0.001 node src/app.js` (the loop sends five anonymous requests, each with another forwarded address; send no other request to the app between the restart and the loop, every anonymous request uses the same bucket). By default the header is ignored, so all five share one bucket. Then restart with `TRUST_PROXY=1 RATE_BURST=3 RATE_REFILL=0.001 node src/app.js`, again sending nothing else first: now the app trusts the header, so calling it directly with made-up addresses escapes the limit (the reason it is off by default), but through the gateway the made-up values are replaced and the bucket is shared. Run the same direct loop after each restart, and the gateway loop after the second one. Expected: `200 200 200 429 429`, then `200 200 200 200 200`, then `200 200 200 429 429`:

  ```bash
  for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 10.0.0.$i" localhost:3000/v1/venues; done; echo
  : 'after the second restart (TRUST_PROXY=1):'
  for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 10.0.0.$i" localhost:3000/v1/venues; done; echo
  for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 10.0.1.$i" localhost:8080/v1/venues; done; echo
  ```

  Then write in your notes file which of the gateway's jobs you would never put into the app, and which one you refuse to put into the gateway.
