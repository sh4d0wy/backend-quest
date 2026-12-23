---
question: "You need a key-value store that keeps working when one of three machines dies, without a leader. Who stores a key, how many nodes must answer a write and a read for the answer to be right, what does last-write-wins lose, and how does a node that was down catch up?"
---

You will build a three-node, leaderless key-value store in the style of Dynamo and write the design behind it. Read [Design Distributed Key-Value Store](/chapters/design-key-value-store) first. Needs `consistent-hashing` (`src/ring.js`) and `quorum`. It is a stretch task.

### What to build

**1. `kv/server.js`**, started three times, `KV_PORT` `3601`, `3602`, `3603`, each with `KV_PEERS=localhost:3601,localhost:3602,localhost:3603` (every node, itself included). Data is in memory, plain Node.js, no packages. Settings: `KV_N` (default `3`), `KV_W` (default `2`), `KV_R` (default `2`), `KV_PEER_TIMEOUT_MS` (default `500`).

- **Placement.** The replicas of a key are `ring.nodesFor(key, KV_N)` on a ring (`src/ring.js` of `consistent-hashing`) built from `KV_PEERS`. With three nodes and `N=3` every key lives everywhere, but the ring still decides the order; the document says what changes with 100 nodes.
- **Any node coordinates.** `PUT /kv/{key}` with `{"value": <any JSON>}` and an optional `?ts=<integer>` (default: the coordinator's `Date.now()`; the parameter exists so a test can control the clock) sends the write to all replicas and answers `200` with the header `X-KV-Acks: <n>` as soon as at least `W` replicas acknowledged; with fewer reachable it answers `503`. A replica keeps the value with the larger `ts` (last-write-wins); on equal `ts` the one whose JSON text sorts higher, so every replica picks the same.
- `GET /kv/{key}` asks all replicas, waits for `R` answers (an absent key is an answer), returns `{"key", "value", "ts"}` of the newest, `404` if the answering replicas all lack the key, `503` with fewer than `R` answers. **Read repair:** after it has answered, the coordinator keeps collecting the other answers and writes the newest value to every replica that had an older one or none.
- Replica-to-replica calls use `PUT /internal/kv/{key}` (`{"value", "ts"}`) and `GET /internal/kv/{key}` (`200` with the stored `{value, ts}` or `404`), with `KV_PEER_TIMEOUT_MS` as the timeout; an unreachable peer is just a missing answer.
- `POST /admin/stop` answers `200` and ends the process, so a check can take a node down.

**2. The document** `docs/design/key-value-store.md` with the headings of `system-design-interview-framework`. Numbers: 1 billion keys of 1 KB with `N=3` is how many TB, how many 2 TB nodes, and what share of keys moves when you add node number 101 with virtual nodes? With `N=3, W=2, R=2`, how many nodes can fail for reads, for writes? Cover what last-write-wins loses (two concurrent writes, clock skew) and how vector clocks or CRDTs keep both, hinted handoff and sloppy quorums, anti-entropy with Merkle trees (read repair only fixes keys somebody reads), gossip for membership, and where this store sits in the CAP triangle.

Needs: three terminals, no app, no containers. In another terminal, run `KV_PORT=3601 KV_PEERS=localhost:3601,localhost:3602,localhost:3603 node kv/server.js`. In another terminal, run `KV_PORT=3602 KV_PEERS=localhost:3601,localhost:3602,localhost:3603 node kv/server.js`. In another terminal, run `KV_PORT=3603 KV_PEERS=localhost:3601,localhost:3602,localhost:3603 node kv/server.js`. Earlier checks do not change.

### Done when

```bash
put() { curl -s -o /dev/null -D out/h.txt -w '%{http_code} ' -X PUT "localhost:$1/kv/$2${4:+?ts=$4}" -H 'content-type: application/json' -d "{\"value\":\"$3\"}"; tr -d '\r' < out/h.txt | awk 'tolower($1)=="x-kv-acks:"{print $2}'; }
get() { curl -s "localhost:$1/kv/$2" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); r.value ?? r.status"; }
code() { curl -s -o /dev/null -w '%{http_code}' "localhost:$1$2"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
```

- [ ] Last write wins, whichever node coordinates, and a late write with an old timestamp loses. Three writes of the key `k` through three different nodes, the last one stale. Expected: `200`, `200`, `200` (even the stale write is acknowledged), then `b b b`:

  ```bash
  put 3601 k a 100 | cut -d' ' -f1; put 3602 k b 200 | cut -d' ' -f1; put 3603 k c 150 | cut -d' ' -f1
  echo "$(get 3601 k) $(get 3602 k) $(get 3603 k)"
  ```
- [ ] One node down changes nothing for clients. Stop node 3603 with `curl -s -X POST localhost:3603/admin/stop`, wait until it refuses connections, then write and read through the other two. Expected: `200 2`, then `v2 v2`:

  ```bash
  curl -s -X POST localhost:3603/admin/stop >/dev/null
  waitfor "! curl -s -o /dev/null localhost:3603/kv/k"
  put 3601 k2 v2
  echo "$(get 3601 k2) $(get 3602 k2)"
  ```
- [ ] A node that comes back empty is repaired by reads. In another terminal, run `KV_PORT=3603 KV_PEERS=localhost:3601,localhost:3602,localhost:3603 node kv/server.js` again. It knows nothing (`404`), a normal read through 3601 returns the value, and then the repaired node has it. A key nobody reads stays missing there: read repair is not anti-entropy. Expected: `404`, `v2`, `200` (after a wait), `404`:

  ```bash
  waitfor "[ \"\$(code 3603 /internal/kv/k2)\" = 404 ]"; code 3603 /internal/kv/k2; echo
  get 3601 k2
  waitfor "[ \"\$(code 3603 /internal/kv/k2)\" = 200 ]"; code 3603 /internal/kv/k2; echo
  code 3603 /internal/kv/k; echo
  ```
- [ ] Without a quorum the store says no, instead of guessing. Stop 3602 and 3603 and ask the one node left: both the write and the read are `503`. Expected: `503 503`:

  ```bash
  curl -s -X POST localhost:3602/admin/stop >/dev/null; curl -s -X POST localhost:3603/admin/stop >/dev/null
  waitfor "! curl -s -o /dev/null localhost:3603/kv/k && ! curl -s -o /dev/null localhost:3602/kv/k"
  echo "$(code 3601 /kv/k2) $(curl -s -o /dev/null -w '%{http_code}' -X PUT localhost:3601/kv/k3 -H 'content-type: application/json' -d '{"value":"x"}')"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/key-value-store.md --mention quorum,"read repair","vector",gossip
  ```
