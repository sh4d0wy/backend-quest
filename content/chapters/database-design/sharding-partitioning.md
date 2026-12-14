---
title: Sharding & Partitioning
slug: sharding-partitioning
category: database-design
order: 6
must: true
xp: 20
summary: Splitting a dataset across tables or nodes to scale storage and write throughput, how to choose a shard key, and what you lose when data no longer lives in one place.
readingMinutes: 23
exercises: []
---

## TL;DR

- **Partitioning** splits one logical table into smaller pieces. Inside a single database it is usually called partitioning (a table split by date range, for example); across machines it is called **sharding**. Each shard holds a subset of the rows and is typically itself replicated.
- Sharding scales **storage** and **write throughput**, which [replication](/chapters/replication) cannot. It is the main way to scale writes past what one primary can do, which is horizontal scaling for databases.
- The most important decision is the **shard key**. A good key spreads data and traffic evenly, keeps the queries you run most on **one** shard, and rarely needs to change. A bad key creates **hot shards** and scatter-gather queries.
- Strategies: **range**, **hash** (usually with [consistent hashing](/chapters/consistent-hashing) or many virtual buckets), and **directory/lookup** based. Each trades range-query support against even distribution and flexibility.
- You pay for it: cross-shard joins, transactions and unique constraints get hard or impossible; **resharding** is painful; operations multiply. Exhaust indexing, caching, read replicas, and bigger hardware first.

## Partitioning vs sharding

```mermaid
flowchart LR
    subgraph P["Partitioning (one node)"]
        T[orders] --> P1[orders_2026_01]
        T --> P2[orders_2026_02]
        T --> P3[orders_2026_03]
    end
    subgraph S["Sharding (many nodes)"]
        R[Router / app] --> S1[(Shard 1<br/>users A-H)]
        R --> S2[(Shard 2<br/>users I-P)]
        R --> S3[(Shard 3<br/>users Q-Z)]
    end
```
*Figure: partitioning splits a table inside one database server; sharding spreads the pieces over several servers behind a routing layer.*

- **Horizontal partitioning** splits by rows (same columns, different rows). This is what people mean by sharding.
- **Vertical partitioning** splits by columns (move a big `bio` or blob column to a side table, or move whole features to separate databases, which is functional decomposition in microservices).
- **Declarative partitioning in one node** (Postgres `PARTITION BY RANGE/LIST/HASH`, MySQL partitions) gives partition pruning, cheap deletion of old data (`DROP` a partition) and smaller indexes, but still one machine's CPU and disk.

```sql
CREATE TABLE events (
  id bigint, tenant_id int, created_at timestamptz NOT NULL, payload jsonb
) PARTITION BY RANGE (created_at);
CREATE TABLE events_2026_03 PARTITION OF events FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
-- Queries with a created_at filter only touch matching partitions ("pruning").
-- Retention: DROP TABLE events_2025_01;  (instant, no giant DELETE and vacuum)
```

## When to shard

Shard when a single primary cannot keep up after the cheaper options:

1. Fix queries and indexes ([Indexing](/chapters/indexing), [Query Optimization](/chapters/query-optimization)).
2. Add caching ([Caching Strategies](/chapters/caching-strategies)) and read replicas.
3. Scale up the machine ([Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling)).
4. Archive or partition cold data (time partitioning).
5. Move a distinct workload to its own database (functional split).
6. Only then shard, or adopt a natively distributed database (Cassandra, DynamoDB, CockroachDB, Vitess-managed MySQL, Citus for Postgres).

Real triggers: write throughput near the primary's limit, dataset too large for one disk or too large for acceptable backup/restore and index build times, working set that no longer fits in memory.

## Sharding strategies

### Range-based

Each shard owns a contiguous key range (user ids 1-1M, 1M-2M; or dates).

- Pros: **range queries** stay on one or few shards; simple to reason about; easy to split a range.
- Cons: **hot spots** if access is skewed to one range, the classic example being a monotonically increasing key (timestamp or auto-increment id), where all new writes hit the last shard.

### Hash-based

`shard = hash(key) % N`, or hash into a large number of **logical buckets** mapped to physical nodes.

- Pros: even distribution; no hot spot from sequential keys.
- Cons: range scans become scatter-gather; with naive `% N`, changing N remaps almost every key (everything moves).
- The fix is **consistent hashing** or a fixed bucket table (see below).

### Directory / lookup based

A lookup service stores `key -> shard` (for example `tenant_id -> shard`).

- Pros: total flexibility; you can move one tenant to a dedicated shard, rebalance arbitrarily.
- Cons: the directory is another critical, cached, highly available component and an extra hop.

| Strategy | Even load | Range queries | Rebalancing | Typical use |
|----------|-----------|---------------|-------------|-------------|
| Range | Only if keys are well spread | Excellent | Split/merge ranges | HBase, Bigtable, Spanner, time-series |
| Hash (modulo) | Good | Poor (scatter) | Terrible: reshuffles ~all keys | Quick prototypes |
| Hash (consistent / buckets) | Good | Poor | Moves ~1/N of data | Cassandra, DynamoDB, Redis Cluster (16384 slots), Memcached clients |
| Directory | Whatever you design | Depends | Flexible, manual | Multi-tenant SaaS, Vitess lookup vindexes |

### Why not `hash(key) % N`?

```js
// Demonstrates how many keys move when you go from 4 to 5 nodes.
const crypto = require('crypto');
const h = k => crypto.createHash('md5').update(String(k)).digest().readUInt32BE(0);
let moved = 0; const total = 100000;
for (let k = 0; k < total; k++) if (h(k) % 4 !== h(k) % 5) moved++;
console.log(`${((moved / total) * 100).toFixed(1)}% of keys change shard`); // about 80%
```

Roughly 80% of keys relocate, causing a huge data migration and a cold cache. With **consistent hashing** (keys and nodes placed on a ring; a key belongs to the next node clockwise, with many virtual nodes per server) adding a node moves only about `1/(N+1)` of the keys. Redis Cluster and many databases take a related shortcut: hash into a fixed number of **slots or buckets** (for instance 16384, or 1024 virtual shards) and assign slots to nodes, so rebalancing means moving whole buckets.

```mermaid
flowchart TD
    K["key = 'user:42'"] --> H["hash(key) mod 1024<br/>= bucket 313"]
    H --> M{{"bucket map<br/>0-341 -> node A<br/>342-682 -> node B<br/>683-1023 -> node C"}}
    M --> N[node A]
    N -.-> X["Add node D: move some whole buckets<br/>from A, B, C to D; keys never rehash"]
```
*Figure: a fixed bucket count decouples the key hash from the number of physical nodes, so scaling means moving buckets, not rehashing keys.*

## Choosing a shard key

The shard key decides everything, and changing it later means rewriting the data. Evaluate a candidate against four criteria:

1. **Cardinality:** many distinct values (`country` has too few to spread over 200 shards).
2. **Even distribution of data and traffic:** beware celebrities, large tenants and time-skewed access. Distribution of *requests* matters more than distribution of rows.
3. **Query locality:** your frequent queries include the key, so the router sends them to a single shard. If most queries lack it, every query fans out to all shards (**scatter-gather**) and tail latency becomes the slowest shard.
4. **Stability:** the key's value should not change; updating it means moving the row.

Examples:

| System | Good key | Why | Bad key | Why |
|--------|----------|-----|---------|-----|
| Multi-tenant SaaS | `tenant_id` | All of a tenant's data and joins co-located | `created_at` | Hot latest shard, and tenants spread everywhere |
| Chat | `conversation_id` | Messages of one chat on one shard | `sender_id` | A conversation touches many shards |
| Social network | `user_id` | Profile, posts, settings co-located | `country` | Skew and low cardinality |
| Orders | `customer_id` (or `order_id` with lookup) | Customer's history local | `status` | Extremely low cardinality, hot |

**Compound / composite shard keys** (`tenant_id, hash(user_id)`) help when one tenant is big enough to need splitting. Adding a random or time **bucket suffix** to a hot key (`celebrity:123#0..9`) spreads a hot key at the cost of reading all suffixes ([Hot Keys](/chapters/hot-keys)).

## What gets harder

### Cross-shard queries and joins

A query without the shard key is **scatter-gather**: send to all shards, merge results. Latency is the max of the shards, failure probability grows with shard count, and `ORDER BY ... LIMIT` or aggregates need a merge step. Mitigations: choose keys for locality, **denormalize** so what is read together lives together ([Normalization vs Denormalization](/chapters/normalization-vs-denormalization)), replicate small **reference tables** to every shard, maintain **global secondary indexes** (a separate lookup table or index service, itself sharded and eventually consistent), or run analytics elsewhere (warehouse fed by [CDC](/chapters/change-data-capture)).

### Transactions

Single-shard transactions behave normally. A transaction touching two shards needs a distributed protocol: [two-phase commit](/chapters/two-phase-commit) (blocking, slow, lock-holding) or a [saga](/chapters/saga-pattern) with compensating actions (eventual consistency). The practical advice is to **design the shard key so critical transactions are single-shard** and accept relaxed guarantees elsewhere. Spanner and CockroachDB provide distributed ACID, at a latency cost for cross-range commits.

### Uniqueness and IDs

`UNIQUE` is only enforced within a shard unless the unique column includes the shard key or you use a global lookup. Auto-increment ids collide across shards, so use [globally unique ids](/chapters/unique-id-generation) (Snowflake-style, UUIDv7, a ticket server) that can also embed the shard id: Instagram's scheme packs 41 bits of time, 13 bits of logical shard id and 10 bits of per-shard sequence so an id tells you where the row lives.

### Resharding

Growth eventually means splitting shards. Safe approach:

1. Start with **many more logical shards than physical nodes** (for example 256 or 1024 logical shards on 4 machines). Rebalancing becomes moving whole logical shards between nodes, never rehashing.
2. To move a shard: copy a snapshot, stream changes ([CDC](/chapters/change-data-capture)), **dual-write or catch up**, verify, flip routing atomically in the directory, then drop the old copy. Vitess `MoveTables`/`Reshard` and Citus `rebalance_table_shards` automate this.
3. Keep routing **versioned**, so a stale router fails fast rather than writing to the wrong place.

### Operations

N shards means N times the backups, migrations ([Database Migrations](/chapters/database-migrations)), monitoring and failovers. Schema changes must roll across shards. Connection counts multiply ([Connection Pooling](/chapters/connection-pooling)).

## Where does routing live?

```mermaid
flowchart LR
    C[Client] --> A{Routing layer}
    A -->|"client library / app logic"| S1[(Shard 1)]
    A -->|"proxy: Vitess vtgate, ProxySQL, mongos"| S2[(Shard 2)]
    A -->|"any node forwards: Cassandra, DynamoDB"| S3[(Shard 3)]
```
*Figure: three places to put routing. Client-side is simplest but spreads logic into every service; proxies centralize it; natively distributed databases hide it entirely.*

```js
// Minimal application-level router over a fixed logical-shard map.
const LOGICAL_SHARDS = 1024;
const shardToNode = new Map(); // 0..1023 -> pg Pool, loaded from config/directory

function nodeFor(tenantId) {
  const shard = hash32(String(tenantId)) % LOGICAL_SHARDS;
  return shardToNode.get(shard);
}

async function getOrders(tenantId) {
  // The shard key is in the query, so exactly one shard is hit.
  return nodeFor(tenantId).query('SELECT * FROM orders WHERE tenant_id = $1', [tenantId]);
}
```

## Real-world examples

- **Instagram** sharded PostgreSQL logically into thousands of schemas mapped to a few servers, and generated 64-bit ids embedding the shard id, so moving a logical shard did not change ids.
- **Pinterest** sharded MySQL by user, embedding the shard id in object ids; they chose to keep the data model simple (no joins across shards) and use a mapping table for lookups.
- **Slack** moved to **Vitess** for MySQL, sharding most data by workspace (team) id so a tenant's queries stay local, and later added shard keys for specific high-volume tables by channel.
- **YouTube** created Vitess to scale MySQL; **Shopify** shards by shop ("pods") so a shop's data and traffic are isolated, which also limits the blast radius of incidents.
- **MongoDB** supports ranged or hashed shard keys via `mongos`/config servers; poorly chosen monotonic keys are a well-known cause of one hot shard. **DynamoDB** hashes the partition key and splits partitions adaptively, yet a hot partition key still throttles.
- **Redis Cluster** assigns 16384 hash slots to nodes; multi-key operations require keys in the same slot, which you force with hash tags such as `{user:42}:cart`.

## Trade-offs

| Gain | Cost |
|------|------|
| Write and storage scale beyond one machine | Cross-shard joins, transactions and unique constraints become hard |
| Smaller indexes and datasets per node, faster maintenance | More nodes to operate, upgrade, monitor, back up |
| Failure isolation: a bad shard affects a subset | Scatter-gather queries are as slow as the slowest shard and fail more often |
| Tenant isolation, data locality and residency | Resharding is a complex, risky migration |
| Cheaper commodity hardware | Application and tooling must be shard-aware |

## Common pitfalls

- **Sharding too early.** A well-indexed single Postgres with replicas handles a lot; sharding adds a permanent complexity tax.
- **A monotonic shard key** (timestamp, auto-increment) on range sharding: every insert hits the last shard.
- **Modulo hashing with a changing N**, triggering mass data movement.
- **Hot keys and hot tenants**: even hashing cannot fix one key getting 40% of traffic. Detect and isolate (dedicated shard, key suffixing, caching).
- **Forgetting cross-shard queries** in feature requests (admin search, reports). Plan a global index or analytics path from the start.
- **Choosing a key that must change** (user changes country, a tenant merges), forcing row moves.
- **Resharding without a plan**: few logical shards so each is huge and the only option is a painful split.
- **Unversioned routing** during migrations, causing split writes to the old and the new location.
- **Assuming foreign keys and unique constraints still hold** across shards.

## Interview questions

### Q: What is the difference between partitioning, sharding and replication?

Partitioning splits a table into parts (often inside one server; sharding is the multi-node form of horizontal partitioning). Sharding distributes subsets of rows to different nodes to scale writes and storage. Replication copies the same data to multiple nodes for availability and read scaling. In production each shard is normally replicated.

### Q: How do you choose a shard key?

High cardinality, even distribution of both data and request load, alignment with the dominant query pattern so most queries hit one shard, and immutability. Multi-tenant systems usually pick the tenant id; chat picks conversation id. Test with real skew (large tenants, celebrities) and consider a compound key to split giants.

### Q: Compare range-based and hash-based sharding.

Range keeps adjacent keys together, so range scans are efficient, but sequential keys or skewed ranges produce hot shards. Hash spreads keys evenly, which prevents hot spots from monotonic keys, but kills efficient range queries. Many systems offer both (Cassandra hashes the partition key and sorts within the partition by clustering key, a hybrid).

### Q: Why is `hash(key) % N` a poor choice, and what do you use?

Changing N remaps almost all keys (about N-1 over N), forcing a massive migration and cache flush. Use consistent hashing with virtual nodes, or hash into a fixed large number of buckets or slots and move buckets between nodes.

### Q: How do you run a transaction across shards?

Avoid it by design where possible (keep the entities of an invariant on the same shard). Otherwise use two-phase commit, accepting blocking and latency, or a saga with compensation for eventual consistency, or a distributed SQL database such as Spanner or CockroachDB that implements this internally via consensus and commit protocols.

### Q: How would you query by a non-shard-key attribute, such as looking up a user by email when sharded by user_id?

Maintain a global secondary index: a separate mapping table (`email -> user_id`) sharded by email, updated alongside the user (eventually consistent via outbox/CDC, or transactionally via 2PC). Look up the id, then route to the right shard. Alternatively, scatter-gather across all shards for rare admin queries.

### Q: How do you reshard a live system?

Pre-provision many logical shards so moves are whole-shard copies. For each move: snapshot copy, stream ongoing changes via CDC/binlog until caught up, briefly pause or dual-write, verify checksums, switch the routing entry atomically, and keep the old copy for rollback. Version the routing table so stale routers are rejected.

### Q: What is a hot shard, and how do you handle it?

A shard receiving disproportionate traffic, from skewed keys, celebrity entities or monotonic keys. Fixes: better key or compound key, hashing instead of ranges, salting the hot key across suffixes, caching or request coalescing, moving the hot tenant to a dedicated shard, and splitting the range or shard.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 6 (Partitioning).
- Instagram Engineering, "Sharding & IDs at Instagram".
- Vitess documentation (vitess.io), "Sharding" and "Resharding".
- Karger et al., "Consistent Hashing and Random Trees" (1997) and the Dynamo paper's partitioning section.
- MongoDB documentation, "Choose a Shard Key"; Redis docs, "Redis Cluster specification".

## Hands-on practice

Implement application-level sharding in Node.js over several Postgres databases, compare modulo hashing with consistent hashing when adding a shard, and see how many keys must move. Also try native table partitioning with pruning.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec pg psql -U postgres -c "CREATE DATABASE shard0;" -c "CREATE DATABASE shard1;" -c "CREATE DATABASE shard2;"
mkdir shard && cd shard && npm init -y && npm i pg
```

### Steps

1. In each shard database create `kv(key text primary key, value text)`.
2. Write `router.mjs` with `shardFor(key, n)` using a stable hash (e.g. `node:crypto` md5 first 4 bytes) modulo n, and `put/get` through the right pool.
3. Insert 10,000 keys across 3 shards and print the distribution per shard.
4. Compute, without moving data, how many keys change shard when n goes from 3 to 4 with modulo (expect about 75%).
5. Implement a consistent hash ring with 100 virtual nodes per shard and repeat the measurement (expect about 25%).
6. Show a scatter-gather: `count(*)` across all shards versus a single-key lookup touching one shard.
7. In one database use `PARTITION BY RANGE (created_at)` with monthly partitions and confirm partition pruning in `EXPLAIN`.

### Done when

- [ ] Keys spread within about 10% of evenly across shards.
- [ ] You have measured moved-key percentages for modulo and consistent hashing.
- [ ] A single-key query hits one shard, and a cross-shard aggregate hits all.
- [ ] `EXPLAIN` shows only the relevant partition scanned.

### Stretch

- Pick a skewed key (one hot tenant) and show the hot-shard imbalance, then propose a fix.
