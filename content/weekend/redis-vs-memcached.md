---
question: "A team asks to replace Redis with Memcached because it is simpler and faster for plain caching. What does Memcached give you, what can it not do that the platform needs (sorted sets, persistence, atomic scripts, replication), and when is it the right choice? How does the code stay the same if the cache store can be swapped?"
---

You will add Memcached as a third cache store behind the interface you already have, write one contract test that runs against all three stores, and find out in code what Memcached cannot do. Read [Redis vs Memcached](/chapters/redis-vs-memcached) first. This is a stretch task and needs the Redis task.

### Run Memcached (a fixture, not the task)

```bash
docker run -d --name ticketing-memcached --network ticketing-net -p 11212:11211 memcached:1.6-alpine
mc() { node -e "setTimeout(()=>process.exit(1),5000);const s=require('net').connect(11212,'localhost');let b='';s.on('data',d=>{b+=d;if(/(END|OK|ERROR)\r\n\$/.test(b)){process.stdout.write(b);process.exit()}});s.write(process.argv[1]+'\r\n')" "$1"; }
```

`mc "<command>"` sends one command of the text protocol (`stats`, `get <key>`, `flush_all`) and prints the answer. To throw the container away: `docker rm -f -v ticketing-memcached`.

### What to build

**1. A client over `node:net`, no package.** `MemcachedStore` (in `src/cache/memcached.js`) speaks the text protocol to `MEMCACHED_URL` (`host:port`, default `localhost:11212`) with `get`, `set`, `delete` and `flush_all`, behind the same interface as the other stores: `get` returns the value or `null`, `set` takes `ttlMs` (Memcached counts whole seconds: round up, at least 1), `del` of a missing key is not an error, and `CACHE_PREFIX` is applied as for Redis. One connection is enough; commands are queued and answered in order. Be careful with the protocol:

- a key may not contain a space, a control character or be longer than 250 bytes; a key the store cannot send as it is must be hashed or encoded, never sent raw, and a key with `\r\n` in it must never become a second command;
- `set` states the length of the value in bytes (not characters), so a value with `\r\n`, a newline or non-ASCII text round-trips;
- an item over 1 MB is refused by the server: `set` returns without storing and without breaking the connection for the next command.

**2. A new `CACHE_STORE=memcached`.** The server works as with Redis: `X-Cache`, TTL, eviction by the server itself. A start with `RESET_DB=1` and `MEMCACHED_URL` set runs `flush_all`.

**3. One contract test, three stores.** `test/cache-contract.test.js` runs the same list of tests against the memory store, the Redis store (`redis://localhost:6380`) and the Memcached store. Each test is a plain `test(...)` (no `describe`) whose name starts with the store, `memory:`, `redis:` or `memcached:`. It covers: a missing key is `null`; a value round-trips (an object with a newline and a non-ASCII character in a string); a second `set` replaces the first; `del` removes, and `del` of a missing key does not throw; a value expires after its `ttlMs` (use `1000` and a short wait); two keys do not see each other; a key with a space and `\r\nflush_all\r\n` in it neither breaks the connection nor runs a command; a 2 MB value does not break the next command. A store that is not reachable is a failing test, not a skipped one.

**4. What Memcached cannot do.** Without Redis the trending list (`GET /v1/trending/events`) cannot work, because there is no sorted set. It keeps answering `501`; the cache with `CACHE_STORE=memcached` must not make it pretend. In your notes file list what Memcached cannot do that Redis can (data structures, persistence across a restart, replication, atomic scripts, pub/sub) and which one of your earlier features each one would break, and one case where you would still pick Memcached.

### Done when

Start the server with `MEMCACHED_URL=localhost:11212 CACHE_STORE=memcached CACHE_TTL_SECONDS=600 RESET_DB=1 node src/app.js` (after the fixture above) and run `setup`. The long TTL keeps entries from expiring during the contract test, so no check depends on speed. The helper `xc` prints the `X-Cache` value of a request:

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
```

- [ ] Memcached is running and the app really uses it: the first read is a miss, the second a hit, and the event is in Memcached under the prefix. Expected: `VERSION`, `miss hit`, `1`:

  ```bash
  node -e "require('net').connect(11212,'localhost').on('data',d=>{console.log(String(d).trim().split(' ')[0]);process.exit()}).write('version\r\n')"
  for i in 1 2; do xc localhost:3000/v1/events/$EVENT; done | tr '\n' ' '; echo
  mc "get tk:event:$EVENT" | grep -c '^VALUE'
  ```
- [ ] The cache can only hold what a cache holds. The trending list still answers `501` (no sorted sets in Memcached, and no `REDIS_URL`). Expected: `501`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/trending/events
  ```
- [ ] The protocol is not injectable. A key with `\r\n` and a `flush_all` in it must not flush the store (the contract test covers this too, but check it through the app). Put a key, send a read of a key containing the injection through your store, and the key is still there. Expected: `1`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT
  curl -s -o /dev/null "localhost:3000/v1/events/x%0D%0Aflush_all%0D%0A"
  mc "get tk:event:$EVENT" | grep -c '^VALUE'
  ```
- [ ] The contract test passes for all three stores (Redis and Memcached must be running). Expected: `0`, then `memcached: memory: redis: `:

  ```bash
  mkdir -p out; node --test --test-reporter=spec test/cache-contract.test.js > out/contract.txt 2>&1; echo $?
  grep '^ *✔' out/contract.txt | grep -oE '(memory|redis|memcached):' | sort -u | tr '\n' ' '; echo
  ```
- [ ] `RESET_DB=1` flushes Memcached. Read the event again right before the restart, so the key is surely there (`1`), then restart with `MEMCACHED_URL=localhost:11212 CACHE_STORE=memcached CACHE_TTL_SECONDS=600 RESET_DB=1 node src/app.js` and look for the key again (do not run `setup` before the check). Expected: `1` before the restart and `0` after it:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT; mc "get tk:event:$EVENT" | grep -c '^VALUE'
  ```
  Then, after the restart:

  ```bash
  mc "get tk:event:$EVENT" | grep -c '^VALUE'
  ```
