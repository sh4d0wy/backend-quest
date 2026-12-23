---
question: "You delete the cache entry whenever an event changes, yet users still see the old title for a minute. How can that happen, with no bug in any single request? What does the interleaving look like, and how do you fix it with a version number and an atomic compare-and-set in Redis? What is left that no cache can promise?"
---

You will reproduce a stale cache fill that survives delete-on-write, then close it with versions. Read [Cache Consistency](/chapters/cache-consistency) first. This is a stretch task and needs the delete-on-write of the cache invalidation task and the Redis store.

### What to build

**1. Make the race happen on demand.** The setting `CACHE_FILL_DELAY_MS` (default `0`) makes `getOrLoad` wait that many milliseconds after the loader has returned and before it stores the value. It stands for a slow network between the reader and the cache. Put the wait exactly there: after the database read, before the `set`. The reader's response is sent after the `set` is done (the response waits for the fill), so the next read can rely on it.

**2. Reproduce it first.** With `CACHE_FILL_DELAY_MS=1000` run this sequence by hand: one reader starts a read of a cold event, 300 ms later a `PATCH` commits and deletes the key, and then the reader stores the value it had read before the `PATCH`. After that the cache holds the old title until the TTL ends, and every reader sees it. Write the commands and what you saw in your notes file, before you fix anything. (The first check below is that sequence.)

**3. Fix it with versions.** The event already has a `version` (the `ETag`). Store the version next to the value. A store write that carries a version is refused when the store already holds a higher version for that key, and accepted when the key is empty, or holds the same or a lower version. So that a fill can also be refused after a delete, the `PATCH` must leave something behind that carries the new version: after the database write it deletes `event:<id>` and stores a marker with the new version under the same key. Readers treat the marker as a miss (the read after a `PATCH` is still a `miss` that loads the new row and replaces the marker). Do not write the new value into the cache instead: the invalidation check expects `miss hit` after a `PATCH`. The marker lives `CACHE_TTL_SECONDS`, which is longer than any fill delay, so it is still there when the stale fill arrives. The memory store does the comparison under no await, in one step. The Redis store does it in one Lua script (`EVAL`), because a read followed by a write from the client would have the same race again.

**4. Say what is left.** In your notes file write what this fix does not protect: a reader that reads from a follower that is behind (the replication task), two different keys that must agree (`event:<id>` and `event:<id>:shows`), and the time between the commit and the cache write.

Earlier checks keep working; a normal read still fills the cache.

### Done when

Start the server with `CACHE_STORE=memory CACHE_FILL_DELAY_MS=1000 RESET_DB=1 node src/app.js` and run `setup`. The event is at version 0 on a freshly started server. The helper `xc` prints the `X-Cache` value of a request:

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
```

The sequence of the first two checks is the same, once on the memory store and once on Redis. Before the fix it prints the old title. Expected after it: the new title, and a cache that works again (`hit`):

- [ ] Memory store. The stale fill is refused. Expected: `Fresh`, `hit`:

  ```bash
  (curl -s -o /dev/null localhost:3000/v1/events/$EVENT &)
  sleep 0.3
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Fresh"}'
  sleep 2
  curl -s localhost:3000/v1/events/$EVENT | field title
  xc localhost:3000/v1/events/$EVENT
  ```

Restart with `REDIS_URL=redis://localhost:6380 CACHE_STORE=redis CACHE_FILL_DELAY_MS=1000 RESET_DB=1 node src/app.js` and run `setup` again.

- [ ] Redis store. The same sequence, after clearing the script cache of Redis. Expected: `Fresh`, `hit`:

  ```bash
  docker exec ticketing-redis redis-cli SCRIPT FLUSH >/dev/null
  (curl -s -o /dev/null localhost:3000/v1/events/$EVENT &)
  sleep 0.3
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Fresh"}'
  sleep 2
  curl -s localhost:3000/v1/events/$EVENT | field title
  xc localhost:3000/v1/events/$EVENT
  ```
- [ ] The version check does not block honest updates. On the same server, read a second event (fills version 0), edit it, then read it twice: the fill of the new version is accepted, so the second read is a hit, and it shows the new title. Expected: `Next`, `hit`:

  ```bash
  E2=$(curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items[1].id")
  curl -s -o /dev/null localhost:3000/v1/events/$E2
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$E2 -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Next"}'
  curl -s localhost:3000/v1/events/$E2 | field title
  xc localhost:3000/v1/events/$E2
  ```
- [ ] The comparison is atomic in Redis. Your Redis store uses a script, not a read and a write. Expected: `1` (the Redis server has cached a script):

  ```bash
  docker exec ticketing-redis redis-cli INFO memory | tr -d '\r' | awk -F: '$1=="number_of_cached_scripts"{print ($2>=1)?1:0}'
  ```
