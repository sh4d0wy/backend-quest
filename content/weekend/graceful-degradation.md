---
question: "The primary database is down for ten minutes on sale day. Which pages should still work, which must fail, and why those? How do you serve old data without lying to the user, how old may it be, and what stops the failure from spreading through timeouts and retries once the database comes back?"
---

You will decide what the platform still does when the database is unreachable, and make that behaviour explicit. Read [Graceful Degradation](/chapters/graceful-degradation) first. It needs the cache-aside task (`CACHE_STORE=memory`, `X-Cache`, `CACHE_TTL_SECONDS`) and the CAP task (`PARTITION_MODE`, left at its default `cp`).

### What to build

**1. Fail fast.** A database call that takes longer than `DEGRADE_DB_TIMEOUT_MS` (default `0` = no limit, the earlier behaviour) fails with a database-unavailable error. A paused database never answers, so without a limit a request would hang.

**2. Serve the last good copy of reference data.** With the cache on, a cached event or venue is kept for `CACHE_STALE_IF_ERROR_SECONDS` (default `300`) after its normal time to live ends. When the entry has expired and the loader fails because the database is unavailable, `GET /v1/events/{id}` and `GET /v1/venues/{id}` answer `200` with that old copy and two headers: `X-Cache: stale` and `X-Degraded: 1`. A copy older than the time to live plus the stale window is not served. An id that was never cached has no copy, so it is `503`. Nothing is served stale while the database works: a normal expired entry is reloaded as before.

**3. Fail honestly where stale is wrong.** Seat maps and everything under `/v1/bookings` are `503` with `Retry-After: 1` while the database is unavailable. Say in your notes file why showing an old seat map is worse than showing an error (a customer would pick a seat that is already taken), and which of your routes are safe to serve stale.

**4. Recover by itself.** When the database is back, answers are fresh again with no restart and no `X-Degraded` header.

Earlier checks do not change. With `CACHE_STORE` off, nothing is served stale.

### Done when

Run the checks in order, on a freshly started server: `CACHE_STORE=memory CACHE_TTL_SECONDS=1 CACHE_STALE_IF_ERROR_SECONDS=3600 DEGRADE_DB_TIMEOUT_MS=500 RESET_DB=1 node src/app.js` (the long stale window means a slow reader never loses the copy), then `setup` and these helpers (`waitfor` polls a condition for at most 20 seconds; `hdr` reads one header of the last answer saved in `out/h.txt`). The database is stopped with `docker pause ticketing-pg` and must be started again with `docker unpause ticketing-pg` after the checks that pause it:

```bash
mkdir -p out
hdr() { grep -i "^$1:" out/h.txt | tr -d '\r' | cut -d' ' -f2; }
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
EVENT2=$(curl -s localhost:3000/v1/events | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); (j.items||j)[1].id")
curl -s -o out/e1.json localhost:3000/v1/events/$EVENT; curl -s -o out/v1.json localhost:3000/v1/venues/$VENUE
: 'wait twice CACHE_TTL_SECONDS'
sleep 2
docker pause ticketing-pg
```

The two copies are cached and now expired (`CACHE_TTL_SECONDS=1`), and the database is paused.

- [ ] Event and venue detail answer from the old copy, flagged as stale, and the body is the same as before. Expected: `200 stale 1 same`, then `200 stale 1 same`:

  ```bash
  chk() { C=$(curl -s -D out/h.txt -o out/now.json -w '%{http_code}' localhost:3000/v1/$1); cmp -s out/now.json out/$2.json && R=same || R=different; echo "$C $(hdr X-Cache) $(hdr X-Degraded) $R"; }
  chk events/$EVENT e1; chk venues/$VENUE v1
  ```
- [ ] What has no safe copy fails with `503`: a seat map, a new booking, and an event that was never cached. Expected: `503 503 503`:

  ```bash
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/shows/$SHOW/seats) $(acurl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}") $(curl -s -o /dev/null -w '%{http_code}' localhost:3000/v1/events/$EVENT2)"
  ```
- [ ] After `docker unpause ticketing-pg` the server recovers by itself: the first fresh answer is a cache `miss` and carries no `X-Degraded` header. Expected: `miss 0`:

  ```bash
  docker unpause ticketing-pg
  waitfor 'curl -s -D out/h.txt -o /dev/null localhost:3000/v1/events/$EVENT; [ "$(hdr X-Cache)" != stale ] && [ -n "$(hdr X-Cache)" ]'
  echo "$(hdr X-Cache) $(grep -ci '^x-degraded:' out/h.txt)"
  ```
- [ ] An old copy has a limit. Restart with `CACHE_STORE=memory CACHE_TTL_SECONDS=1 CACHE_STALE_IF_ERROR_SECONDS=1 DEGRADE_DB_TIMEOUT_MS=500 RESET_DB=1 node src/app.js`, run `setup` again, read the event once, wait 4 seconds (longer than both times), pause the database: the event is now `503`. Unpause it afterwards. Expected: `503`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT; sleep 4
  docker pause ticketing-pg
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$EVENT
  docker unpause ticketing-pg
  ```
