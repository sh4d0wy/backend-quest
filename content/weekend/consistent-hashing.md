---
question: "You spread cached seat maps and user sessions over three cache nodes with hash(key) mod 3. Adding a fourth node moves about three quarters of the keys. Design a placement that moves only a quarter, explain why virtual nodes are needed, and say how the balancer can send one client to the same server every time without a lookup table, and keep most clients where they were when a server dies."
---

You will build a consistent hash ring, measure how little moves when a node is added or removed, and use it in the balancer to pin clients to backends. Read [Consistent Hashing](/chapters/consistent-hashing) first. This task needs the balancer of the load balancing task.

### What to build

**1. The ring, `src/ring.js`.** `createRing(nodes, { vnodes = 100 })` returns an object with:

- `get(key)`: the node that owns the key.
- `nodesFor(key, n)`: the first `n` distinct nodes walking clockwise from the key (the owner first), for replication.
- `add(node)` and `remove(node)`: change the membership. Nothing else is recomputed from scratch for a key.
- `nodes()`: the current nodes.

A node is placed on the ring at `vnodes` points, one for each virtual node. The position of a string is the first 4 bytes of its SHA-256 as an unsigned number (the same as in `src/shard.js`). A key belongs to the first point at or after its position, wrapping around.

**2. The measurement, `scripts/ring-moves.js`.** `node scripts/ring-moves.js` takes 10000 keys, places them on 3 nodes with the ring and with `hash mod N`, adds a fourth node and prints one JSON line: `{"keys":10000,"ring":<share of keys whose node changed, 0 to 1>,"mod":<the same for mod N>}`.

**3. Pin clients in the balancer.** `LB_ALGO=hash` sends a request to the ring owner of its client key: the value of `X-Client-Id`, or the client IP when there is none. Only healthy backends are on the ring: when a backend goes down it is removed, when it comes back it is added again. (Round robin and least connections are unchanged.)

### Done when

The ring checks need no server. They use `import()`, so write `src/ring.js` as a module your Node can import (if you use TypeScript, keep a compiled `src/ring.js`). The helper `rj` runs a snippet of JavaScript with `createRing` in scope:

```bash
rj() { node --input-type=module -e "const { createRing } = await import('./src/ring.js'); $1"; }
```

- [ ] The ring moves about a quarter of the keys when a fourth node arrives, mod N moves about three quarters. Expected: `true`:

  ```bash
  node scripts/ring-moves.js | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); r.ring>0.15 && r.ring<0.35 && r.mod>0.65"
  ```
- [ ] Removing a node moves only the keys of that node, every other key stays, and no key is left on the removed node. Also, the owner is the first of the replicas, the replicas are distinct nodes, and asking for more nodes than exist returns all of them. Expected: `0 0`, then `true`:

  ```bash
  rj "const r=createRing(['a','b','c','d']); const keys=Array.from({length:5000},(_,i)=>'k'+i); const before=keys.map(k=>r.get(k)); r.remove('c'); console.log(keys.filter((k,i)=>before[i]!=='c' && r.get(k)!==before[i]).length, keys.filter(k=>r.get(k)==='c').length)"
  rj "const r=createRing(['a','b','c','d']); let ok=true; for(let i=0;i<1000;i++){const k='k'+i; const n=r.nodesFor(k,3); ok=ok&&n[0]===r.get(k)&&new Set(n).size===3} ok=ok&&r.nodesFor('x',9).length===4; console.log(ok)"
  ```
- [ ] Virtual nodes spread the load: with 100 of them per node the busiest of 4 nodes has less than 1.8 times the keys of the quietest. Expected: `true`:

  ```bash
  rj "const r=createRing(['a','b','c','d'],{vnodes:100}); const c={a:0,b:0,c:0,d:0}; for(let i=0;i<20000;i++) c[r.get('k'+i)]++; const v=Object.values(c); console.log(Math.max(...v)/Math.min(...v)<1.8)"
  ```
- [ ] Pinning in the balancer. Start three instances of the app (ports 3000, 3001, 3002, as in the scaling task). In another terminal, run `LB_PORT=8090 LB_BACKENDS=http://localhost:3000,http://localhost:3001,http://localhost:3002 LB_ALGO=hash LB_HEALTH_INTERVAL_MS=200 node lb/server.js`. Define the helpers: `via` prints the `X-Instance` of an answer, `pins` asks 30 different clients once each, `waitups` waits until the balancer thinks N backends are up:

  ```bash
  via() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-instance"{print $2}'; }
  pins() { for i in $(seq 30); do via -H "X-Client-Id: c$i" localhost:8090/v1/venues; done; }
  waitups() { for i in $(seq 50); do N=$(curl -s localhost:8090/__lb/backends | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).filter(b=>b.up).length"); [ "$N" = "$1" ] && break; sleep 0.2; done; echo $N; }
  ```

  The same client always lands on the same instance, and the 30 clients are spread over all three. Expected: `1`, `3`:

  ```bash
  for i in $(seq 8); do via -H 'X-Client-Id: alice-phone' localhost:8090/v1/venues; done | sort -u | wc -l | tr -d ' '
  pins | sort -u | wc -l | tr -d ' '
  ```
- [ ] When an instance dies, the clients of the other two stay where they were. Take the pins, stop the instance on 3002 (Ctrl-C), wait for the balancer to notice, take them again. Some clients were on 3002, and no client that was on 3000 or 3001 moved (with `hash mod N` about half of them would). Expected: `true`, `2`, `0`:

  ```bash
  BEFORE=$(pins)
  [ "$(echo "$BEFORE" | grep -c '^app-3002$')" -gt 0 ] && echo true
  : 'now stop the instance on 3002, then:'
  waitups 2
  AFTER=$(pins)
  mkdir -p out; echo "$BEFORE" > out/before.txt; echo "$AFTER" > out/after.txt
  paste out/before.txt out/after.txt | awk '$1!="app-3002" && $1!=$2 {n++} END{print n+0}'
  ```
