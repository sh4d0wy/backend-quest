---
question: "The cache may hold 1,000 entries and the catalogue has 2 million events. Which entry do you throw out when it is full, LRU or LFU, and when does each one lose? How do you make both O(1), and what happens to your hit rate during a one-time crawl of every event page?"
---

You will bound the memory store and write two eviction policies by hand. Read [Eviction Policies](/chapters/eviction-policies) first. This task needs the cache of the caching strategies task. Use no library for the policies.

### What to build

**1. A bound.** The setting `CACHE_MAX_ENTRIES` (default `1000`) is the most entries the memory store holds. Storing a new key in a full store first removes one entry; storing a key that already exists never removes another.

**2. Two policies, both O(1) per operation.** The setting `CACHE_POLICY` is `lru` (default) or `lfu`.

- `lru` removes the entry that was read or written least recently. Use a `Map` (its iteration order is insertion order) or a doubly linked list plus a map. A read moves the entry to the newest end.
- `lfu` removes the entry with the fewest reads since it was stored. It needs a count per entry, and the entries grouped by count, so you can find the lowest count without scanning. When several entries share the lowest count, remove the one that has been there longest.

An expired entry is not an eviction. `evictions` in `GET /internal/cache` counts only entries removed to make room.

**3. Unit tests of the order.** In `test/` write tests of the two policies against the memory store directly (no HTTP): at least three tests per policy, each with `lru` or `lfu` in its name: the order of eviction, that reading changes the order for LRU, that a frequently read entry survives for LFU, and that overwriting a key evicts nothing. `node --test` must pass.

In your notes file say in which traffic LRU beats LFU and in which LFU beats LRU, and what a crawler that reads every event once does to each.

### Done when

The checks start the server with `SEED_EVENTS=5` (five events) and a store of 2 entries. The helpers `xc` (the `X-Cache` value of a request) and `ids` (the ids of the events):

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
ids() { curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(e => e.id).join(' ')"; }
```

Start `CACHE_STORE=memory CACHE_MAX_ENTRIES=2 CACHE_POLICY=lru SEED_EVENTS=5 RESET_DB=1 node src/app.js`. Do not run `setup` in this task: it reads a show list, which the invalidation task caches, and that entry would take a place in a 2-entry store. The checks need only `ids`, `xc` and `xcurl`. Then:

- [ ] LRU. Read event 1, 2, 1, 3, 1, 2. Reading 1 again protected it, so event 2 was the one removed when 3 arrived. Expected: `miss miss hit miss hit miss`, then `2 2` (two evictions, two entries):

  ```bash
  E1=$(ids | cut -d' ' -f1); E2=$(ids | cut -d' ' -f2); E3=$(ids | cut -d' ' -f3)
  for E in $E1 $E2 $E1 $E3 $E1 $E2; do xc localhost:3000/v1/events/$E; done | tr '\n' ' '; echo
  xcurl -s localhost:3000/internal/cache | node -pe "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); [s.evictions,s.size].join(' ')"
  ```

Restart with `CACHE_STORE=memory CACHE_MAX_ENTRIES=2 CACHE_POLICY=lfu SEED_EVENTS=5 RESET_DB=1 node src/app.js` (still no `setup`).

- [ ] LFU. Read event 1 three times, then 2, then 3, then 1 again. Event 1 was read most, so event 2 is the one removed and event 1 is still cached (LRU would have removed event 1 here). Expected: `miss hit hit miss miss hit`:

  ```bash
  E1=$(ids | cut -d' ' -f1); E2=$(ids | cut -d' ' -f2); E3=$(ids | cut -d' ' -f3)
  for E in $E1 $E1 $E1 $E2 $E3 $E1; do xc localhost:3000/v1/events/$E; done | tr '\n' ' '; echo
  ```

Restart with `CACHE_STORE=memory CACHE_MAX_ENTRIES=3 SEED_EVENTS=5 RESET_DB=1 node src/app.js` (the default policy; still no `setup`).

- [ ] The store never grows past its bound. Read all five events: three fit and two make room. Expected: `3 2`:

  ```bash
  for E in $(ids); do curl -s -o /dev/null localhost:3000/v1/events/$E; done
  xcurl -s localhost:3000/internal/cache | node -pe "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); [s.size,s.evictions].join(' ')"
  ```
- [ ] Your tests cover the order of eviction and pass. Name each test so it contains `lru` or `lfu` in lower case, at least three of each. Expected: `0`, then `true`:

  ```bash
  mkdir -p out; node --test --test-reporter=spec > out/unit.txt 2>&1; echo $?
  A=$(grep '^ *✔' out/unit.txt | grep -c lru); B=$(grep '^ *✔' out/unit.txt | grep -c lfu); [ "$A" -ge 3 ] && [ "$B" -ge 3 ] && echo true
  ```
