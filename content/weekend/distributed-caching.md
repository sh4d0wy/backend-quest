---
question: "One Redis cannot hold the whole catalogue cache, so you run three. How does a key find its node, what happens to the hit rate when a node dies or when you add a fourth, and why is hash(key) mod N a bad answer for a cache that grows? What do the other nodes do while one is down?"
---

You will spread the cache over three Redis nodes with the simplest scheme, measure why it is fragile, and make a dead node cost only its own share. Read [Distributed Caching](/chapters/distributed-caching) first. This is a stretch task and needs the Redis task.

### Run two more nodes (a fixture, not the task)

```bash
docker run -d --name ticketing-redis-2 --network ticketing-net -p 6381:6379 redis:7-alpine
docker run -d --name ticketing-redis-3 --network ticketing-net -p 6382:6379 redis:7-alpine
```

To throw them away: `docker rm -f -v ticketing-redis-2 ticketing-redis-3`. `ticketing-redis` (6380) is the first node.

### What to build

**1. Node list.** The setting `CACHE_NODES` is a comma separated list of Redis URLs (for the three containers: `redis://localhost:6380,redis://localhost:6381,redis://localhost:6382`). When it is set, the Redis store uses it instead of `REDIS_URL`; when it is not set, nothing changes. The Redis task's other uses of `REDIS_URL` (the trending set) stay on the first node.

**2. Pick the node with the key.** A key goes to node `hash(key) mod N`, where `hash` is a stable 32-bit string hash you choose (for example the first 4 bytes of a SHA-1, or FNV-1a), the same in every process and every run. Every operation on one key (`get`, `set`, `del`) uses the same node, and each cached key lives on exactly one node. `RESET_DB=1` flushes every node.

**3. A dead node costs its own keys only.** If one node is not reachable (a connection error or a timeout of at most 500 ms), reads for its keys are cache misses (loaded from the database and answered normally), writes for its keys are skipped, and the other nodes keep working. No request fails because of a cache node.

**4. Measure the weakness.** `scripts/rehash-count.js` takes the keys `event:0` to `event:9999`, assigns each to a node among 3 and again among 4 with your function, and prints on one line the share of keys whose node changed, as a number between 0 and 1 with two decimals (for example `0.75`). It needs no Docker. In your notes file say what that number means for the database when you add a fourth node, and what you would use instead (the consistent hashing task builds it later).

### Done when

Start the server with `CACHE_NODES=redis://localhost:6380,redis://localhost:6381,redis://localhost:6382 CACHE_STORE=redis CACHE_TTL_SECONDS=600 SEED_EVENTS=30 RESET_DB=1 node src/app.js` (after the fixture above). Do not run `setup`: it reads a show list, which the invalidation task caches under `tk:event:<id>:shows`, and that key would be counted too. The checks use none of its ids, and the long TTL keeps entries from expiring while you read the output. The helpers: `xc` prints the `X-Cache` value of a request, `cnt <container>` counts the cached events on one node, `ids` lists the event ids:

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
cnt() { docker exec ticketing-$1 redis-cli --scan --pattern 'tk:event:*' | wc -l | tr -d ' '; }
ids() { curl -s 'localhost:3000/v1/events?limit=30' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(e => e.id).join(' ')"; }
```

- [ ] The keys are spread, and each key is on exactly one node. Read all 30 events once. The three counts add up to 30 and no node is empty. Expected: `30 true`:

  ```bash
  for E in $(ids); do curl -s -o /dev/null localhost:3000/v1/events/$E; done
  echo "$(cnt redis) $(cnt redis-2) $(cnt redis-3)" | node -pe "const n=require('fs').readFileSync(0,'utf8').trim().split(' ').map(Number); [n.reduce((a,b)=>a+b,0), n.every(x=>x>0)].join(' ')"
  ```
- [ ] The same key always goes to the same node: the second pass is all hits. Expected: `30 hit`:

  ```bash
  for E in $(ids); do xc localhost:3000/v1/events/$E; done | sort | uniq -c | awk '{print $1, $2}'
  ```
- [ ] A dead node costs its own share only. Stop node 3 (`docker stop ticketing-redis-3`) and read all 30 events again: every request answers `200`, some are still hits (the other two nodes) and some are misses (the dead node). Expected: `30 true`. Start it again afterwards with `docker start ticketing-redis-3`:

  ```bash
  docker stop ticketing-redis-3 >/dev/null
  for E in $(ids); do curl -s -o /dev/null -w '%{http_code} ' localhost:3000/v1/events/$E; echo "$(xc localhost:3000/v1/events/$E)"; done | node -pe "const r=require('fs').readFileSync(0,'utf8').trim().split('\n').map(l=>l.trim().split(/\s+/)); [r.filter(x=>x[0]==='200').length, r.some(x=>x[1]==='hit') && r.some(x=>x[1]==='miss')].join(' ')"
  docker start ticketing-redis-3 >/dev/null
  ```
- [ ] Mod hashing moves most keys when a node is added. Expected: `true` (the printed share is between 0.6 and 0.9; with a uniform hash it is about 0.75, and a poor hash such as the length of the key gives something else):

  ```bash
  node scripts/rehash-count.js | node -pe "const x=Number(require('fs').readFileSync(0,'utf8')); x>0.6 && x<0.9"
  ```
