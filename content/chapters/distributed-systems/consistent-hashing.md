---
title: Consistent Hashing
slug: consistent-hashing
category: distributed-systems
order: 3
must: true
xp: 20
summary: Map keys to nodes so that adding or removing a node moves only a small fraction of keys, using a hash ring and virtual nodes.
readingMinutes: 17
exercises: []
---

## TL;DR

- Problem: you have N cache or storage nodes and want to decide which node owns each key. The naive answer `hash(key) % N` works until N changes, and then **almost every key moves** (about `1 - 1/(N+1)` of them when you add one node). For a cache that means a miss storm; for a database, a mass data migration.
- **Consistent hashing** places both nodes and keys on a circular hash space (the **ring**). A key belongs to the first node found going clockwise from the key's position. Adding or removing a node only affects keys in the arc next to it: on average **K/N keys move** (K keys, N nodes).
- Plain consistent hashing has uneven load. **Virtual nodes** (vnodes) fix it by giving each physical node many positions on the ring (often 100 to 256 or more), smoothing distribution and letting stronger machines own more.
- **Replication** on the ring: store each key on the next R distinct nodes clockwise (the "preference list", as in Dynamo and Cassandra).
- Used by Dynamo-style stores (DynamoDB lineage, Cassandra, Riak), memcached clients, CDN request routing, and load balancers needing affinity. Alternatives: **rendezvous (HRW) hashing**, **jump consistent hash**, **hash slots** (Redis Cluster), and **bounded-load** variants.

## The problem with modulo hashing

Suppose three cache servers and the rule `server = hash(key) % 3`. Now a fourth server joins and the rule becomes `% 4`.

```js
const crypto = require("crypto");
const h = (s) => crypto.createHash("md5").update(s).digest().readUInt32BE(0);

const keys = Array.from({ length: 10000 }, (_, i) => `user:${i}`);
let moved = 0;
for (const k of keys) if (h(k) % 3 !== h(k) % 4) moved++;
console.log((moved / keys.length * 100).toFixed(1) + "% of keys changed server"); // ~75%
```

A key stays only if `h % 3 == h % 4`, true for about 1 in 4. Roughly 75% of keys are remapped. With a cache in front of a database, 75% of lookups now miss at once, and the database absorbs the surge: the [cache stampede](/chapters/cache-stampede) scenario. When a node *dies* the same thing happens in reverse. For a sharded datastore ([sharding and partitioning](/chapters/sharding-partitioning)), it means physically moving most of the data.

We want a scheme where changing N moves only the keys that **must** move: those owned by the node that left, or those the new node should take over. That minimum is about `K/N`.

## The hash ring

Take the output space of a hash function (say 0 to 2^32 - 1) and bend it into a circle.

1. Hash each **node** (by name or address) onto the ring.
2. Hash each **key** onto the same ring.
3. A key is owned by the first node encountered walking **clockwise** from the key's position (wrapping around at the top).

```mermaid
flowchart LR
    subgraph Ring["Hash ring, positions grow clockwise"]
        direction LR
        N1["Node A @ 10"] --> K1["key1 @ 25"] --> N2["Node B @ 40"] --> K2["key2 @ 55"] --> K3["key3 @ 70"] --> N3["Node C @ 80"] --> K4["key4 @ 95"] --> N1
    end
    K1 -. "owned by" .-> N2
    K2 -. "owned by" .-> N3
    K3 -. "owned by" .-> N3
    K4 -. "owned by (wraps)" .-> N1
```
*Figure: keys walk clockwise to the next node. key4 at 95 wraps around past the top of the ring to node A at 10.*

Now add Node D at position 60:

```mermaid
flowchart LR
    subgraph Ring2["After adding node D @ 60"]
        direction LR
        A["Node A @ 10"] --> k1["key1 @ 25"] --> B["Node B @ 40"] --> k2["key2 @ 55"] --> D["Node D @ 60"] --> k3["key3 @ 70"] --> C["Node C @ 80"] --> k4["key4 @ 95"] --> A
    end
    k2 -. "moved from C to D" .-> D
```
*Figure: only key2, in the arc between B and D, changes owner. Every other key stays where it was. Removing a node is the mirror image: its keys go to its clockwise successor.*

### Implementation

Keep a sorted array of ring positions and binary-search for the first position greater than or equal to the key's hash.

```js
const crypto = require("crypto");

const hash32 = (s) => crypto.createHash("sha1").update(s).digest().readUInt32BE(0);

class HashRing {
  constructor(vnodes = 128) {
    this.vnodes = vnodes;
    this.ring = [];          // sorted [{ pos, node }]
    this.nodes = new Set();
  }

  addNode(node, weight = 1) {
    if (this.nodes.has(node)) return;
    this.nodes.add(node);
    const count = Math.round(this.vnodes * weight);
    for (let i = 0; i < count; i++) this.ring.push({ pos: hash32(`${node}#${i}`), node });
    this.ring.sort((a, b) => a.pos - b.pos);
  }

  removeNode(node) {
    if (!this.nodes.delete(node)) return;
    this.ring = this.ring.filter((e) => e.node !== node);
  }

  // Index of first entry with pos >= h, wrapping to 0.
  #locate(h) {
    let lo = 0, hi = this.ring.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ring[mid].pos < h) lo = mid + 1; else hi = mid;
    }
    return lo % this.ring.length;
  }

  getNode(key) {
    if (this.ring.length === 0) return null;
    return this.ring[this.#locate(hash32(key))].node;
  }

  // The first `r` DISTINCT physical nodes clockwise: used for replication.
  getNodes(key, r) {
    const out = [];
    if (this.ring.length === 0) return out;
    let i = this.#locate(hash32(key));
    for (let n = 0; n < this.ring.length && out.length < Math.min(r, this.nodes.size); n++) {
      const node = this.ring[(i + n) % this.ring.length].node;
      if (!out.includes(node)) out.push(node);
    }
    return out;
  }
}
```

Lookup is `O(log(V*N))` by binary search; adding a node costs `O(V log(V*N))` to insert and re-sort its virtual points (or `O(V*N)` if you rebuild). Hash with a well-mixed non-cryptographic function (Murmur, xxHash) in production; a cryptographic hash is shown here only because it is built into Node.

## Virtual nodes

With one point per node, three nodes land at random places and the arcs between them are wildly uneven: one node may own 60% of the ring, another 10%. Statistically the load imbalance is on the order of `log N` times the average. Worse, when a node dies, **its entire arc goes to a single neighbour**, which may double that neighbour's load and tip it over (a cascade).

**Virtual nodes** fix both. Each physical node is hashed many times (`A#0`, `A#1`, ... `A#127`), each producing a separate point. Now each physical node owns many small arcs scattered around the ring.

```mermaid
flowchart TB
    subgraph Phys["3 physical nodes"]
        A["Node A"]
        B["Node B"]
        C["Node C"]
    end
    subgraph Ring["Ring with virtual nodes (interleaved)"]
        direction LR
        a1["A#3"] --> b1["B#1"] --> c1["C#7"] --> a2["A#0"] --> c2["C#2"] --> b2["B#5"] --> a3["A#9"] --> b3["B#0"] --> c3["C#4"] --> a1
    end
    A --> a1
    A --> a2
    A --> a3
    B --> b1
    B --> b2
    B --> b3
    C --> c1
    C --> c2
    C --> c3
```
*Figure: each physical node appears at many ring positions. If A fails, its small arcs are inherited by different neighbours, so the load spreads across B and C.*

Benefits:

- **Balance**: with V vnodes per node the standard deviation of load shrinks roughly like `1/sqrt(V)`. 100 to 200 vnodes typically brings imbalance to a few percent.
- **Spread of failure**: a dead node's keys are spread across many survivors instead of one.
- **Heterogeneity**: give a node with twice the capacity twice the vnodes (the `weight` in the code above).
- **Smoother rebalancing**: a new node steals a little from many nodes, so data streams in from many sources in parallel.

Costs: bigger ring metadata, more memory, slower membership changes, and, for stores like Cassandra, more complicated repair and streaming (which is why Cassandra's default vnode count was lowered from 256 to 16 in recent versions, together with a smarter allocation algorithm).

A quick experiment to see the effect:

```js
function spread(vnodes) {
  const ring = new HashRing(vnodes);
  ["A", "B", "C", "D", "E"].forEach((n) => ring.addNode(n));
  const counts = {};
  for (let i = 0; i < 100000; i++) {
    const n = ring.getNode(`key:${i}`);
    counts[n] = (counts[n] || 0) + 1;
  }
  return counts;
}
console.log(spread(1));   // very uneven
console.log(spread(200)); // each close to 20000
```

## Replication on the ring

To survive node loss, store each key on R nodes: the owner and the next R-1 **distinct physical** nodes clockwise (`getNodes(key, R)` above). Skipping repeated physical nodes matters, because with vnodes the next ring entries might belong to the same machine, which would put all replicas on one box. Production systems go further and skip nodes in the same rack or availability zone.

This is the core of the Dynamo design: the ring decides *placement*, while [quorum](/chapters/quorum) reads and writes (R + W > N) decide *consistency*, and the choice between availability and consistency is the [CAP theorem](/chapters/cap-theorem) trade-off. Replicas diverge, which is the world of [eventual consistency](/chapters/strong-vs-eventual-consistency).

## Membership and rebalancing

Every client or coordinator needs the same ring. Options:

- **Static config** pushed to clients (memcached clients like ketama): simple, but all clients must update together, and a stale view sends keys to the wrong node (acceptable for a cache, a miss only).
- **Gossip** (Dynamo, Cassandra): nodes exchange membership state periodically, so each node eventually knows the ring and any node can coordinate a request.
- **Central coordinator** ([service discovery](/chapters/service-discovery), ZooKeeper, etcd, or consensus, see [leader election and consensus](/chapters/leader-election-consensus)): a single source of truth for ring versions.

When a node joins, it must first receive the data for its new ranges (streaming from the previous owners) before it serves reads, or reads will miss. When a node leaves, replicas for its ranges must be re-created on the next nodes. Rebalancing is throttled so it does not starve live traffic.

## Alternatives and refinements

| Scheme | Idea | Notes |
|--------|------|-------|
| **Ring + vnodes** | As above | Flexible weights, replication via ring order. Lookup `O(log n)`. |
| **Rendezvous (HRW) hashing** | For each key, compute `hash(key, node)` for every node and pick the max | No ring or vnodes, perfectly even in expectation, minimal disruption. Lookup is `O(n)`, fine for tens of nodes. Easy replication: take the top R. |
| **Jump consistent hash** (Google) | A few lines of arithmetic maps key to bucket `0..N-1`, no memory | Very fast and even, but buckets must be numbered `0..N-1`: you can only add or remove at the end, so it suits sharded storage with numbered shards, not arbitrary node failure. |
| **Hash slots** (Redis Cluster) | Fixed 16384 slots; `slot = CRC16(key) mod 16384`; slots are assigned to nodes | Moving a slot moves a known set of keys. Explicit and easy to reason about; rebalancing is operator-driven. See [Redis basics](/chapters/redis-basics). |
| **Consistent hashing with bounded loads** | Cap each node at `(1+e) x average`; overflow walks to the next node | Fixes hot-spot imbalance from popular keys; used by Google for load balancing, and available in HAProxy. |
| **Maglev hashing** | A lookup table built with per-node permutations | Very even and fast lookups, and good disruption properties; used in Google's L4 balancer ([load balancing](/chapters/load-balancing)). |

A **fixed number of partitions** (e.g. 1024 logical shards mapped to physical nodes by a table, as Elasticsearch, Kafka and many databases do) is a pragmatic cousin: keys map to a partition with `hash % P` (P never changes), and the partition-to-node table is what changes. Rebalancing moves whole partitions. This avoids hash-ring subtleties and is often the best choice when you control the storage layer. See [consumer groups and partitions](/chapters/consumer-groups-partitions).

## Real-world examples

- **Amazon Dynamo (2007 paper) and DynamoDB lineage, Cassandra, Riak**: partition data over a ring with virtual nodes and a preference list for replication.
- **Memcached clients** (libketama): distribute keys across a cache pool so adding a cache server invalidates only a fraction of cached entries.
- **Akamai** introduced consistent hashing (Karger et al., 1997) to route web requests to caches in a CDN without a central directory ([CDN and object storage](/chapters/cdn-object-storage)).
- **Discord, Vimeo, and others** have written about using consistent hashing for routing to stateful backends and for load balancing with bounded loads.
- **Load balancers**: NGINX (`hash ... consistent`), HAProxy (`balance hash` with consistent), Envoy (ring hash and Maglev) use it for session or cache affinity.
- **Redis Cluster** uses fixed hash slots, a close relative, instead of a ring.
- **Kafka** partitions keyed messages with `hash(key) % numPartitions`, deliberately fixed, which is why increasing the partition count breaks per-key ordering for existing keys ([message ordering](/chapters/message-ordering)).

## Trade-offs

- **Stability vs simplicity**: modulo is one line but unstable; the ring is stable but requires a sorted structure, vnodes and shared membership.
- **Balance vs metadata**: more vnodes = better balance but more memory, slower rebuilds and heavier rebalancing.
- **Lookup cost**: ring `O(log n)`, rendezvous `O(n)`, jump `O(log n)` compute but no memory.
- **Skew from popular keys**: hashing balances *keys*, not *requests*. A single hot key still lands on one node ([hot keys](/chapters/hot-keys)). Mitigate with key splitting, local caching or bounded-load hashing.
- **Range queries are lost**: hashing scatters adjacent keys. If you need range scans, use range partitioning ([sharding and partitioning](/chapters/sharding-partitioning)) or a hybrid (hash on a partition key, sort within it, as in DynamoDB and Cassandra).
- **Consistency of the view**: if different clients hold different rings, they disagree on ownership. Fine for caches, dangerous for primary data without versioning or a coordinator.

## Common pitfalls

1. **Using too few virtual nodes** and seeing 2x load differences between nodes.
2. **Placing replicas on the same physical node** because consecutive ring entries were vnodes of one machine. Always skip to distinct nodes (and distinct racks or zones if possible).
3. **Weak or poorly mixed hash** (e.g. a sum of char codes) that clusters points: positions must look uniformly random.
4. **Rebuilding the ring with different hash functions or vnode naming** in different services: ownership disagrees silently.
5. **Assuming consistent hashing fixes hot keys**: it only balances the key space.
6. **Serving reads from a new node before data has streamed in**: for storage (not cache) that returns "not found" for data that exists.
7. **Reshuffling on transient failures**: removing a node from the ring the instant a health check blips triggers a data move and then another when it returns. Use a delay or "hinted handoff".
8. **Changing Kafka-style partition counts** and breaking key to partition affinity.

## Interview questions

**1. Why not use `hash(key) % N`?**
When N changes, most keys map to a different node. For a cache that causes a mass miss storm, for storage a mass data move. Consistent hashing remaps only about K/N keys.

**2. Explain consistent hashing.**
Hash nodes and keys onto the same circular space; each key belongs to the next node clockwise. A node joining takes over only the arc between its predecessor and itself; a node leaving hands its arc to its successor. Everything else is untouched.

**3. What are virtual nodes and why do we need them?**
Each physical node gets many positions on the ring. Without them, arcs are uneven and a failure dumps a whole arc onto one neighbour. With them, load evens out statistically, failure load spreads over many nodes, and capacity weighting is easy (more vnodes for bigger machines).

**4. How do you replicate with consistent hashing?**
Store the key on the next R distinct physical nodes clockwise from its position. Pair with quorum reads and writes for consistency tuning ([quorum](/chapters/quorum)).

**5. What happens to keys when a node goes down? When a node joins?**
Down: its keys fall to the clockwise successors (spread across many nodes with vnodes), and replicas re-replicate. Join: it takes keys from the nodes whose arcs it splits, after data streaming finishes.

**6. How would you implement the lookup?**
Sorted array of vnode positions, binary search for the first position at or above the key's hash, wrap to index 0. Provide `getNodes(key, R)` that walks forward collecting distinct physical nodes.

**7. Compare consistent hashing, rendezvous hashing and hash slots.**
Ring: `O(log n)` lookup, weights via vnodes. Rendezvous: stateless, even, `O(n)` per lookup, trivial top-R replication. Slots: fixed number of buckets with an explicit assignment table, so moves are explicit and operator-controlled (Redis Cluster).

**8. Does consistent hashing solve hot keys?**
No. It spreads keys evenly, not traffic. One celebrity key still hits one node. You need replication of hot keys, local caches, key salting or bounded-load hashing.

**9. How do clients and servers agree on the ring?**
Static configuration for caches, gossip for peer-to-peer stores (Dynamo, Cassandra), or a coordination service for stricter control. Stale views are tolerable for caches but need versioning or forwarding for primary data.

**10. Why does Kafka not use consistent hashing for partitions?**
Partition count is a fixed property of a topic and keys map by `hash % partitions`. The partition-to-broker mapping is what moves. Changing the partition count changes key mapping and breaks per-key ordering.

## Further reading

- Karger et al., *Consistent Hashing and Random Trees* (STOC 1997).
- DeCandia et al., *Dynamo: Amazon's Highly Available Key-value Store* (SOSP 2007).
- Lamping and Veach, *A Fast, Minimal Memory, Consistent Hash Algorithm* (jump hash).
- Mirrokni, Thorup, Zadimoghaddam, *Consistent Hashing with Bounded Loads*.
- *Designing Data-Intensive Applications*, chapter 6 (partitioning, rebalancing strategies).
- Related chapters: [sharding and partitioning](/chapters/sharding-partitioning), [distributed caching](/chapters/distributed-caching), [load balancing](/chapters/load-balancing), [quorum](/chapters/quorum).

## Hands-on practice

You will implement a consistent hash ring with virtual nodes and measure how many keys move when a node is added, compared with plain `hash % N`. This exercises the central claim of the chapter: adding or removing a node should only remap about `1/N` of the keys.

### Setup

- Node.js 24, no dependencies. Create `ring.js` and `ring.test.js` (run with `node --test`).
- Use `node:crypto` for hashing: `createHash('md5').update(s).digest().readUInt32BE(0)`.

### Steps

1. Write `class Ring { constructor(vnodes = 100) {} addNode(name) {} removeNode(name) {} getNode(key) {} }`.
2. Store sorted `[hash, nodeName]` points, with `vnodes` points per node (hash `name#i`). Look up a key with binary search for the first point `>=` the key hash, wrapping to index 0.
3. Generate 100,000 keys (`user:0` ... `user:99999`) and assign them with a 4-node ring. Count keys per node and print the spread (max/min ratio).
4. Add a fifth node and count how many keys changed owner. Do the same with `hash(key) % 4` going to `% 5`.
5. Rerun step 3 with `vnodes = 1`, `10`, `100`, `500` and tabulate the load imbalance.
6. Remove a node and check that only that node's keys move, and that they spread across the survivors instead of landing on one neighbor.

### Done when

- [ ] Adding the fifth node moves roughly 20% of keys on the ring, versus about 80% with modulo.
- [ ] With 100 vnodes the heaviest node holds less than 1.3x the lightest node's keys; with 1 vnode it clearly does not.
- [ ] `getNode` returns the same node for the same key across runs and across `Ring` instances built in a different insertion order.
- [ ] A `node --test` test covers wrap-around (a key hashing above the last point).

### Stretch

- Add weighted nodes (a node with twice the capacity gets twice the vnodes) and verify the share.
- Implement `getNodes(key, 3)` returning three distinct physical nodes for replication.
