---
question: "On sale day 95% of the traffic is people opening event and venue pages, and the database is the bottleneck. Where would you put a cache, which pattern (cache-aside, write-through, write-behind) for which data, and what must never be cached? What does a user see right after an organizer edits an event, and how do you know the cache is working?"
---

You will put a cache in front of the catalogue reads and make it observable. Read [Caching Strategies](/chapters/caching-strategies) first. Everything is off until you turn it on, so earlier checks do not change.

### What to build

**1. A cache with one small interface.** `src/cache/index.js` exports `createCache({store, ttlMs})`. It has these async methods: `get(key)` (the stored value, or `null`), `set(key, value, {ttlMs})`, `del(key)`, `getOrLoad(key, loader, opts)` (return the cached value, or call `loader`, store its result and return it) and `stats()`. The first store is `src/cache/memory.js`, a `Map` with expiry times. Values are stored as JSON text, so a caller can never change a cached object by accident.

**2. The setting.** `CACHE_STORE` is `off`, `memory` or `redis` (default `off`; `redis` only exists after the Redis task). With `off` the server behaves exactly as before and sends no `X-Cache` header.

**3. Cache-aside for public reads.** `GET /v1/events/{id}` and `GET /v1/venues/{id}` go through `getOrLoad` with the keys `event:<id>` and `venue:<id>`. The response has the header `X-Cache: miss` when the value was loaded and `hit` when it came from the cache. Only public JSON is ever cached: never a response that depends on who is asking (bookings, anything with a token), and never an error. A cached event keeps its `ETag` header.

**4. Write-through for edits.** `PATCH /v1/events/{id}` writes the database first and then stores the new event under `event:<id>`, so the next read is a `hit` with the new data. If the database write fails, the cache is not touched.

**5. Reads that must not be stale.** A request with an `X-Read-After` or `X-Write-LSN` header (the read-your-writes rules of the replication task) skips the cache completely: it does not read it, does not fill it, does not count as a hit or a miss and has no `X-Cache` header.

**6. Look inside.** `GET /internal/cache` (admin only) returns `{"store","hits","misses","evictions","loads","size"}`. `loads` counts calls of a loader. The numbers are per process and restart from zero.

In your notes file say, for events and for venues, how long a stale value would be acceptable, and why a booking or a seat map is not cached at all.

### Done when

Start the server with the default settings, `RESET_DB=1 node src/app.js`, and run `setup`. The helper `xc` prints the `X-Cache` value of one request (nothing when the header is missing):

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
```

- [ ] With the cache off there is no `X-Cache` header at all. Expected: `[]`:

  ```bash
  echo "[$(xc localhost:3000/v1/events/$EVENT)]"
  ```

Restart with `CACHE_STORE=memory RESET_DB=1 node src/app.js` and run `setup` again. The next checks go in order on this server.

- [ ] The first read of an event and of a venue is a miss, the second a hit, each key is loaded once, and the counters say so. The counters are compared before and after the four reads, because later tasks make `setup` itself read the cache. Expected: `miss hit miss hit`, then `2 2 2` (hits, misses and loads gained), then `memory`:

  ```bash
  st() { xcurl -s localhost:3000/internal/cache | node -pe "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); [s.hits,s.misses,s.loads].join(' ')"; }
  B=$(st)
  for U in events/$EVENT events/$EVENT venues/$VENUE venues/$VENUE; do xc localhost:3000/v1/$U; done | tr '\n' ' '; echo
  echo "$B $(st)" | awk '{print $4-$1, $5-$2, $6-$3}'
  xcurl -s localhost:3000/internal/cache | field store
  ```
- [ ] An edit goes through to the cache: the next read is a `hit`, it shows the new title and the new `ETag`. Expected: `"1"`, `hit`, `Cached 2`:

  ```bash
  ET=$(curl -s -D - -o /dev/null localhost:3000/v1/events/$EVENT | grep -i '^etag' | awk '{print $2}' | tr -d '\r')
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H "If-Match: $ET" -d '{"title":"Cached 2"}'
  curl -s -D - -o /dev/null localhost:3000/v1/events/$EVENT | grep -i '^etag' | awk '{print $2}' | tr -d '\r'
  xc localhost:3000/v1/events/$EVENT
  curl -s localhost:3000/v1/events/$EVENT | field title
  ```
- [ ] A read with `X-Read-After` skips the cache. Change the title behind the cache's back: a normal read still returns the cached title, the bypass read returns the database title and has no `X-Cache` header. Expected: `Cached 2`, `Behind`, `[]`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT
  sql "UPDATE events SET title='Behind' WHERE id='$EVENT'" >/dev/null
  curl -s localhost:3000/v1/events/$EVENT | field title
  curl -s -H 'X-Read-After: 0/1' localhost:3000/v1/events/$EVENT | field title
  echo "[$(xc -H 'X-Read-After: 0/1' localhost:3000/v1/events/$EVENT)]"
  ```
- [ ] The counters are for the operator only. Expected: `401 403 200`:

  ```bash
  curl -s -o /dev/null -w '%{http_code} ' localhost:3000/internal/cache
  acurl -s -o /dev/null -w '%{http_code} ' localhost:3000/internal/cache
  xcurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/cache
  ```
