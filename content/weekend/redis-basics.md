---
question: "Why would you move the cache out of the app process into Redis, and what do you gain and lose? What data structure would you use for a live top-10 of trending events, and why not a SQL query on every page view? What happens to the cache when Redis restarts, and who owns the keys?"
---

You will run Redis in Docker, move the cache into it, and use one Redis structure that a plain cache could not do: a sorted set. Read [Redis Basics](/chapters/redis-basics) first. This task needs the cache with TTL of the earlier caching tasks.

### Run Redis (a fixture, not the task)

```bash
docker run -d --name ticketing-redis --network ticketing-net -p 6380:6379 redis:7-alpine
rcli() { docker exec -i ticketing-redis redis-cli "$@"; }
```

To throw it away: `docker rm -f -v ticketing-redis`. The server works without it (with `CACHE_STORE` other than `redis`).

### What to build

**1. The client.** Install `ioredis`. `src/redis.js` exports `getRedis()`: one shared client, or `null` when the setting `REDIS_URL` is not set (for the container above: `redis://localhost:6380`). A Redis error must never crash the process.

**2. A Redis store.** `CACHE_STORE=redis` selects a store with the same interface as the memory store, over `getRedis()`. Values are JSON text and the expiry is a Redis expiry (`PX`), so the TTL of the earlier task keeps working. Every key is stored as `<CACHE_PREFIX><key>`; the setting `CACHE_PREFIX` defaults to `tk:`, so `event:<id>` lives at `tk:event:<id>`. The prefix is how two apps or two environments share one Redis without touching each other.

**3. `RESET_DB` flushes Redis.** A start with `RESET_DB=1` and `REDIS_URL` set also runs `FLUSHDB`, as it already resets Postgres. A start without `RESET_DB=1` keeps whatever is in Redis, which is the point: a restarted server finds a warm cache.

**4. One real structure.** Every `GET /v1/events/{id}` (a cache hit too, and only when it finds the event) adds 1 to the score of the event id in the sorted set `tk:trending:events` (`ZINCRBY`). `GET /v1/trending/events?limit=5` (public) returns `{"items":[{"id","title","views"}]}`, highest score first, 5 by default and at most 20. Without Redis (`REDIS_URL` not set) it answers `501` with a problem+json body.

Write in your notes file what you give up compared with the in-process map (a network hop on every read, a new thing that can be down) and what you gain (one cache for all instances, a cache that survives a restart).

### Done when

Start the server with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis CACHE_TTL_SECONDS=600 RESET_DB=1 node src/app.js` (after the fixture above) and run `setup`. The TTL is set to 600 seconds so that no check depends on how fast you type.

- [ ] The cache lives in Redis, under the prefix, with the TTL you configured (600 seconds). Expected: `PONG`, `miss hit`, `1`, `true`:

  ```bash
  rcli ping
  xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
  for i in 1 2; do xc localhost:3000/v1/events/$EVENT; done | tr '\n' ' '; echo
  rcli EXISTS tk:event:$EVENT
  T=$(rcli TTL tk:event:$EVENT); [ "$T" -gt 0 ] && [ "$T" -le 600 ] && echo true
  ```
- [ ] The trending list is a sorted set. An event viewed 4 times has score 4 and comes first. Expected: `4`, `true`:

  ```bash
  E3=$(curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.at(-1).id")
  for i in 1 2 3 4; do curl -s -o /dev/null localhost:3000/v1/events/$E3; done
  rcli ZSCORE tk:trending:events $E3
  [ "$(curl -s 'localhost:3000/v1/trending/events?limit=5' | first)" = "$E3" ] && echo true
  ```
- [ ] A restarted server finds the cache warm. Restart with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis CACHE_TTL_SECONDS=600 RESET_DB= node src/app.js` (empty `RESET_DB`: data and Redis are kept), run `setup`. The very first read is a hit. Expected: `hit`:

  ```bash
  xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
  xc localhost:3000/v1/events/$EVENT
  ```
- [ ] `RESET_DB=1` flushes Redis. Put a key of your own in, restart with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis RESET_DB=1 node src/app.js` (no request in between). Expected: `1` before the restart and `0` after it:

  ```bash
  rcli SET sentinel 1 >/dev/null; rcli EXISTS sentinel
  ```

  Then, after the restart:

  ```bash
  rcli EXISTS sentinel
  ```
- [ ] Without Redis the trending route says so. Restart with `RESET_DB=1 node src/app.js` (no `REDIS_URL`, no `CACHE_STORE`) and run `setup`. Expected: `501 application/problem+json` (a `; charset=utf-8` after it is cut off), and event pages still work, `200`:

  ```bash
  curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:3000/v1/trending/events | cut -d';' -f1
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$EVENT
  ```
