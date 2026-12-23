---
question: "Your API runs on 20 servers and a client may make 100 calls a minute. Where does the counter live so the limit holds across all servers? What happens when two calls hit two servers at the same instant, and when the counter store is down: do you let everyone in or keep everyone out?"
---

You will make the token bucket of `rate-limiting` shared between servers and write the design behind it. Read [Design Rate Limiter](/chapters/design-rate-limiter) first. Needs `rate-limiting`, `redis-basics` and `horizontal-vs-vertical-scaling`. It is a stretch task.

### What to build

**1. `RATE_STORE=memory|redis`** (default `memory`, which is exactly today's per-process buckets). With `redis` (and `REDIS_URL` set, container `ticketing-redis` on 6380) the limiter keeps each bucket in Redis under two keys per client, as in `rate-limiting`: `tk:rate:<clientKey>` for the default bucket and `tk:rate:booking:<clientKey>` for the tighter `POST /bookings` bucket, each with its own burst and refill passed to the same script. The client keys are the ones you already have (`user:<id>`, `header:<v>`, `ip:<addr>`, `key:<id>`). Never put both buckets on one key. It still goes through the existing `take(key)`; callers do not change.

- The whole decision (refill by elapsed time, take one token, store the new state) happens in one Lua script, run with `EVAL`/`EVALSHA`. Two servers racing on one key must not both take the last token. Use the Redis clock (`TIME`) inside the script, not the clocks of the servers.
- Every bucket key gets an expiry (`PEXPIRE`) of the time it needs to refill completely, so idle clients leave no keys behind.
- `RATE_REFILL` may now be fractional (for example `0.001` tokens per second, practically no refill) so a check can count calls exactly.
- A Redis command that does not answer within `RATE_REDIS_TIMEOUT_MS` (default `200`) counts as down. When Redis is down the limiter **fails open**: the request is allowed, the response gets `X-RateLimit-Degraded: true`, and one line is logged for each outage (not one per request).

**2. The document** `docs/design/rate-limiter.md` with the headings of `system-design-interview-framework`. It must show numbers: 50,000 requests per second across the fleet is how many Redis operations per second, and does one Redis take it? Compare token bucket, sliding window log and fixed window counter by memory per client and by what each lets through at the window edge, and explain why you chose to fail open for the booking API but would fail closed for a login endpoint.

Needs: container `ticketing-redis` (`docker start ticketing-redis` if it is stopped). Restart lines are in the checks. RESET_DB flushes Redis as before. Earlier checks do not change.

### Done when

The checks use the key `header:<v>`: send `X-Client-Id: <v>` on a public GET, so setup traffic does not eat the budget. Start instance one with `RATE_STORE=redis REDIS_URL=redis://localhost:6380 RATE_BURST=20 RATE_REFILL=0.001 RESET_DB=1 node src/app.js`. In another terminal, run `RATE_STORE=redis REDIS_URL=redis://localhost:6380 RATE_BURST=20 RATE_REFILL=0.001 RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`.

```bash
: 'new keys for every run: a drained bucket lives for hours with this refill'
export RUN=$(date +%s)
burst() { for i in $(seq $2); do curl -s -o /dev/null -w '%{http_code}\n' -H "X-Client-Id: $1" localhost:$((3000 + i % 2))/v1/venues; done | sort | uniq -c | awk '{printf "%s %s ", $2, $1}'; echo; }
```

- [ ] The limit is shared, and the bucket lives in Redis with an expiry. Thirty calls alternating between the two instances: exactly 20 pass, 10 are refused; then the key exists and has a time to live. Expected: `200 20 429 10`, then `true true`:

  ```bash
  burst shared-$RUN 30
  rcli EXISTS tk:rate:header:shared-$RUN | node -pe "require('fs').readFileSync(0,'utf8').trim()==='1'"
  rcli PTTL tk:rate:header:shared-$RUN | node -pe "Number(require('fs').readFileSync(0,'utf8'))>0"
  ```
- [ ] Concurrency does not leak tokens. Forty calls from twenty parallel processes against both instances, on a fresh key, still let exactly 20 through. Expected: `20 20` (the count of `200`, then of `429`):

  ```bash
  seq 40 | xargs -P 20 -I{} sh -c 'curl -s -o /dev/null -w "%{http_code}\n" -H "X-Client-Id: race-$RUN" localhost:$((3000 + {} % 2))/v1/venues' | sort | uniq -c | awk '{print $1}' | tr '\n' ' '; echo
  ```
- [ ] Redis down means fail open, loudly. While the container is paused a call is allowed and carries `X-RateLimit-Degraded: true`; after `docker unpause ticketing-redis` the header is gone. Expected: `200 1`, then `0` (without the feature the first call times out and prints ` 0`; 1 means the header was there):

  ```bash
  docker pause ticketing-redis
  curl -s -m 5 -o /dev/null -D - -H 'X-Client-Id: down-1' localhost:3000/v1/venues | tr -d '\r' | awk 'NR==1{s=$2} tolower($1)=="x-ratelimit-degraded:"{d=$2} END{print s, (d=="true")}'
  docker unpause ticketing-redis
  curl -s -o /dev/null -D - -H 'X-Client-Id: down-2' localhost:3000/v1/venues | tr -d '\r' | awk 'tolower($1)=="x-ratelimit-degraded:"{d=$2} END{print (d=="true")}'
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/rate-limiter.md --mention "token bucket",lua,"fail open",window
  ```
