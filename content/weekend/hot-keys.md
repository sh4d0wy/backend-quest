---
question: "One event is on every phone at once, so one Redis key gets 50,000 reads per second and its node is saturated while the others idle. How do you find the hot key, what do you add in front of Redis for it, and what do you give up? Why does adding more Redis nodes not help?"
---

You will detect hot keys inside the app and serve them from a one-second copy in the process memory, so Redis sees a bounded number of reads. Read [Hot Keys](/chapters/hot-keys) first. This is a stretch task and needs the Redis store of the Redis task (and the memory store as the local layer).

### What to build

**1. Count reads per key per second.** The Redis store counts the reads of every key in the current one-second window, in process memory.

**2. A one-second local layer.** The setting `HOT_KEY_THRESHOLD` (default `100`) is the number of reads of one key in a window above which the key is hot. From the read that crosses it, the store keeps the value it just got from Redis in a local map for the rest of that window, and serves further reads of the key from the map without calling Redis. When the window ends, the local copy is dropped and the counting starts again. Only keys that are hot are copied, so memory stays small.

**3. Writes stay correct on the instance that makes them.** `set` and `del` of a key on this instance also drop its local copy, so a `PATCH` is visible at once on this instance. Other instances may serve the old copy for at most one second: write that bound in your notes file and say for which data it is acceptable (a poster URL, yes; seat availability, no).

**4. Look at it.** `GET /internal/cache/hot` (admin only) returns `{"windowSeconds": 1, "keys": [{"key": "event:<id>", "reads": n}]}`: the keys that were hot in the most recent window that had one, most reads first, without the `CACHE_PREFIX`. It is an empty list when no key has been hot yet.

### Done when

Start the server with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis HOT_KEY_THRESHOLD=10 RESET_DB=1 node src/app.js` and run `setup`. The helper `gets` prints how many `GET` commands Redis has run since it was last reset (`rcli` is the Redis helper of the Redis task):

```bash
rcli() { docker exec -i ticketing-redis redis-cli "$@"; }
gets() { rcli INFO commandstats | tr -d '\r' | grep '^cmdstat_get:' | sed 's/.*calls=\([0-9]*\),.*/\1/'; }
```

- [ ] A hot key is served from memory. Read one event 400 times with 20 at once. Without the layer Redis would answer all 400 reads; with it, only a few per second (the threshold is 10 here). Expected: `true`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT
  rcli CONFIG RESETSTAT >/dev/null
  seq 400 | xargs -P 20 -I{} curl -s -o /dev/null localhost:3000/v1/events/$EVENT
  [ "$(gets)" -lt 300 ] && echo true
  ```
- [ ] The hot list names the key and nothing else. Read a second event 5 times (below the threshold of 10). Expected: `true false`:

  ```bash
  E2=$(curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items[1].id")
  for i in 1 2 3 4 5; do curl -s -o /dev/null localhost:3000/v1/events/$E2; done
  xcurl -s localhost:3000/internal/cache/hot | node -pe "const h=JSON.parse(require('fs').readFileSync(0,'utf8')).keys.map(k => k.key); [h[0] === 'event:$EVENT', h.includes('event:$E2')].join(' ')"
  ```
- [ ] The local copy never hides a write on this instance. Make the event hot, change it, read it at once. Expected: `Changed`:

  ```bash
  for i in $(seq 30); do curl -s -o /dev/null localhost:3000/v1/events/$EVENT; done
  ET=$(curl -s -D - -o /dev/null localhost:3000/v1/events/$EVENT | grep -i '^etag' | awk '{print $2}' | tr -d '\r')
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H "If-Match: $ET" -d '{"title":"Changed"}'
  curl -s localhost:3000/v1/events/$EVENT | field title
  ```
- [ ] With the default threshold (100) a key read 30 times is not hot. Restart with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis RESET_DB=1 node src/app.js`, run `setup`, read one event 30 times. Expected: `0`:

  ```bash
  for i in $(seq 30); do curl -s -o /dev/null localhost:3000/v1/events/$EVENT; done
  xcurl -s localhost:3000/internal/cache/hot | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).keys.length"
  ```
