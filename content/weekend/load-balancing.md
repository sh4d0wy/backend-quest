---
question: "Ten thousand people open the app the minute a sale starts. Your balancer sits in front of several app servers. Which algorithm do you pick for requests that are fast and which for requests that take seconds? How does it learn that a server died, how fast, and what does a client see in between? What does the app need to know about the balancer to log the right client address?"
---

You will write a small HTTP load balancer, run two instances of the app behind it, and make it survive the death of one of them. Read [Load Balancing](/chapters/load-balancing) first. This task needs the second instance of the scaling task.

### What to build

A new process, `lb/server.js`, listening on 8090 (the setting `LB_PORT`). HTTP only, no TLS. It forwards every request to one of the backends and streams the response back (status, headers and body unchanged).

- `LB_BACKENDS` is a comma separated list of base URLs, for example `http://localhost:3000,http://localhost:3001`.
- `LB_ALGO` is `roundrobin` (the default) or `leastconn`. Round robin takes the healthy backends in turn. Least connections picks the healthy backend with the fewest requests in flight at this moment, and breaks a tie in the order of the list. (`hash` is added by a later task.)
- Start state: every backend counts as up from the moment the balancer starts, and the first probe is sent at once (then every interval); a backend is only marked down by failed probes or failed forwards (the fault tolerance task), never because no probe has run yet. Active health check: every `LB_HEALTH_INTERVAL_MS` (default `1000`) the balancer sends `GET` to `LB_HEALTH_PATH` (default `/v1/venues`) on every backend. `2xx` is up. After `LB_FAIL_THRESHOLD` (default `2`) failures in a row the backend is down and gets no traffic. One success brings it back. The probes send the header `X-Client-Id: lb-probe`, so they do not use up the rate limit of a real client.
- A backend that is down is skipped. When all are down the balancer answers `503`. When the connection to the chosen backend fails, answer `502`.
- It sets `X-Forwarded-For` to the address of the client socket, replacing any value the client sent (a client must not choose its own address), and passes `X-Request-Id` through. The app already trusts the first `X-Forwarded-For` value only when `TRUST_PROXY=1`.
- `GET /__lb/backends` is answered by the balancer itself: `[{"url","pool":"default","up","inFlight","requests"}]`, one entry per backend.

Earlier checks keep using port 3000. In your notes file write what a balancer that does not know the real client address does to the rate limiter.

### Done when

Run the checks in order. Start two instances of the app (as in the scaling task) with the extra setting `DB_DELAY_MS=3000` on both (it only slows the seat map, which one check uses). In another terminal, run `LB_PORT=8090 LB_BACKENDS=http://localhost:3000,http://localhost:3001 LB_HEALTH_INTERVAL_MS=200 node lb/server.js`. Run `setup`. The helpers: `via` prints the `X-Instance` of an answer, `ups` prints how many backends the balancer thinks are up, `waitups` waits (at most 10 seconds) until it is the number you give:

```bash
via() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-instance"{print $2}'; }
ups() { curl -s localhost:8090/__lb/backends | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).filter(b=>b.up).length"; }
waitups() { for i in $(seq 50); do [ "$(ups)" = "$1" ] && break; sleep 0.2; done; ups; }
```

- [ ] Round robin: six requests are split evenly. Expected: `3 3`:

  ```bash
  for i in $(seq 6); do via localhost:8090/v1/venues; done | sort | uniq -c | awk '{print $1}' | paste -sd' ' -
  ```
- [ ] A backend that stops answering is taken out, and no request fails meanwhile or after. Stop the instance on 3001 (Ctrl-C). Expected: `1`, then `6`, with no `502` in the six answers:

  ```bash
  waitups 1
  for i in $(seq 6); do via localhost:8090/v1/venues; done | grep -c '^app-3000$'
  ```
- [ ] It comes back by itself. In another terminal, run `DB_DELAY_MS=3000 RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`. Expected: `2`:

  ```bash
  waitups 2
  ```
- [ ] Least connections: stop the balancer. In another terminal, run `LB_ALGO=leastconn LB_PORT=8090 LB_BACKENDS=http://localhost:3000,http://localhost:3001 LB_HEALTH_INTERVAL_MS=200 node lb/server.js`. Start one slow request (the seat map, 3 seconds) in the background. While it is in flight, four quick requests all go to the other backend. Expected: `1` (and with round robin it would be `2`):

  ```bash
  (curl -s -o /dev/null localhost:8090/v1/shows/$SHOW/seats &)
  for i in $(seq 50); do [ "$(curl -s localhost:8090/__lb/backends | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).reduce((s,b)=>s+b.inFlight,0)")" = 1 ] && break; sleep 0.1; done
  for i in $(seq 4); do via localhost:8090/v1/venues; done | sort -u | wc -l | tr -d ' '
  ```
- [ ] The balancer replaces `X-Forwarded-For`, and with every backend down it says so. Stop the balancer. In another terminal, run `ECHO_PORT=4101 node -e "require('http').createServer((q,s)=>s.end(JSON.stringify({xff:q.headers['x-forwarded-for']||null}))).listen(process.env.ECHO_PORT||4101)"` (a backend that only echoes the header, its port is the setting `ECHO_PORT`, default `4101`). In another terminal, run `LB_PORT=8090 LB_BACKENDS=http://localhost:4101 LB_HEALTH_INTERVAL_MS=200 node lb/server.js`. Send a request that claims to be someone else: the echoed value is the real socket address, not `1.2.3.4`. Then stop the echo backend (Ctrl-C) and wait for the balancer to notice. Expected: `true`, `0` (printed by `waitups`), then `503`:

  ```bash
  curl -s -H 'X-Forwarded-For: 1.2.3.4' localhost:8090/ | node -pe "const x=JSON.parse(require('fs').readFileSync(0,'utf8')).xff; Boolean(x) && x.indexOf('1.2.3.4') < 0"
  : 'now stop the echo backend, then:'
  waitups 0
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8090/v1/venues
  ```
