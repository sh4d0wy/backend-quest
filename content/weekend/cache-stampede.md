---
question: "The cache entry of the biggest event expires at 10:00:00 on sale day and 5,000 requests per second arrive. What happens to the database, and what are three ways to prevent it? What goes wrong if a thousand keys all got the same TTL when the cache was filled, and what does a waiter see if the single request that loads the value fails?"
---

You will make a miss on a hot key cost one database read, not one per waiting request, and stop keys from expiring together. Read [Cache Stampede](/chapters/cache-stampede) first. This is a stretch task and needs the cache with TTL, and the Redis store for the last check (the Redis task).

### What to build

**1. Single flight in `getOrLoad`.** While one call of the loader for a key is running, every other `getOrLoad` for that key in the same process waits for that same promise and gets its result. Different keys do not wait for each other. When the loader fails, every waiter gets the same error, nothing is cached, and the next call starts a new load (the failed promise must not stay in your map). `loads` in `GET /internal/cache` counts loader calls, so a coalesced waiter is not a load (it is a miss).

**2. TTL jitter.** The setting `CACHE_TTL_JITTER_PERCENT` (default `0`, so the TTLs of the earlier tasks stay exact; the Redis task checks a TTL of at most the configured value) spreads the lifetime of every stored entry: its TTL is the configured TTL multiplied by a random factor between `1 - p/100` and `1 + p/100`, chosen again for each store, and rounded to whole milliseconds. `0` means no jitter; the last check turns it on.

**3. A slow loader on demand.** The setting `LOAD_DELAY_MS` (default `0`) makes every loader call wait that many milliseconds before it queries the database, as an expensive query would.

In your notes file say what the single flight does not cover (several instances, each with its own flight) and which of the other fixes from the chapter (a lock in Redis, refreshing before expiry, serving stale while refreshing) you would add next.

### Done when

Start the server with `CACHE_STORE=memory LOAD_DELAY_MS=500 SEED_EVENTS=5 RESET_DB=1 node src/app.js` and run `setup`. The helpers: `loads` prints the loader counter, `ids` the event ids:

```bash
loads() { xcurl -s localhost:3000/internal/cache | field loads; }
ids() { curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(e => e.id).join(' ')"; }
```

- [ ] Fifty requests for one cold event, all at once, cause one load and all succeed. Expected: `50 200`, then `1`:

  ```bash
  E1=$(ids | cut -d' ' -f1); B=$(loads)
  seq 50 | xargs -P 50 -I{} curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$E1 | sort | uniq -c | awk '{print $1, $2}'
  echo $(( $(loads) - B ))
  ```
- [ ] Different keys are separate flights: eight requests, two for each of four other events, cause four loads. Expected: `4`:

  ```bash
  B=$(loads)
  for E in $(ids | cut -d' ' -f2-5); do echo $E; echo $E; done | xargs -P 8 -I{} curl -s -o /dev/null localhost:3000/v1/events/{}
  echo $(( $(loads) - B ))
  ```
- [ ] A load that finds nothing gives every waiter the same answer and leaves nothing behind: twenty requests for an id that does not exist all get `404`, and the number of entries in the cache does not change. Expected: `20 404`, then `true`:

  ```bash
  S=$(xcurl -s localhost:3000/internal/cache | field size)
  seq 20 | xargs -P 20 -I{} curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/does-not-exist | sort | uniq -c | awk '{print $1, $2}'
  [ "$(xcurl -s localhost:3000/internal/cache | field size)" = "$S" ] && echo true
  ```

Restart with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis CACHE_TTL_SECONDS=100 CACHE_TTL_JITTER_PERCENT=20 SEED_EVENTS=8 RESET_DB=1 node src/app.js` and run `setup` again.

- [ ] Entries stored together do not expire together. Read the 8 events and look at their remaining TTL in Redis: they are not all the same, and all lie between about 80 and 120 seconds. Expected: `true true`:

  ```bash
  for E in $(ids); do curl -s -o /dev/null localhost:3000/v1/events/$E; done
  for E in $(ids); do docker exec ticketing-redis redis-cli TTL tk:event:$E; done | node -pe "const t=require('fs').readFileSync(0,'utf8').trim().split('\n').map(Number); [new Set(t).size >= 3, t.every(x => x >= 79 && x <= 120)].join(' ')"
  ```
