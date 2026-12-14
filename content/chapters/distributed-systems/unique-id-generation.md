---
title: Unique ID Generation (Snowflake, UUID)
slug: unique-id-generation
category: distributed-systems
order: 11
must: true
xp: 20
summary: How to mint IDs that are unique across many machines without a central bottleneck, comparing auto-increment, UUIDv4/v7, ULID, Snowflake and ticket servers.
readingMinutes: 20
exercises: []
---

## TL;DR

- A distributed system needs IDs that are **unique** without every write asking one central node, and ideally **roughly time-sortable** and **compact**.
- **Auto-increment** is simple and sortable but needs one writer; it leaks business volume and breaks across [shards](/chapters/sharding-partitioning).
- **UUIDv4** is 128 random bits: no coordination, effectively collision-free, but unordered, so inserts scatter across a B-tree index and hurt write performance.
- **UUIDv7 / ULID / KSUID** put a timestamp in the high bits followed by randomness: no coordination, time-sortable, index-friendly.
- **Snowflake** (Twitter) packs `timestamp | machine id | sequence` into a 64-bit integer: ~4096 IDs per ms per machine, k-sortable, fits a `BIGINT`. It needs unique machine ids and a sane clock.
- **Ticket servers / range allocation** (Flickr, Instagram-style, HiLo) hand out blocks of numbers from a central store; each app server then issues locally.
- Know the failure modes: **clock going backwards**, duplicate machine ids, sequence overflow, JavaScript precision loss for 64-bit ints.

## Requirements: what makes a good ID?

| Property | Why it matters |
|----------|----------------|
| **Uniqueness** | Correctness: two rows must never share a primary key. |
| **No coordination / high availability** | Every write should not depend on one server. |
| **Sortable by creation time** | Cursor [pagination](/chapters/pagination), "latest first", and B-tree locality. |
| **Compact** | 8 bytes vs 16 or 36 chars affects every index and join. |
| **Unguessable** (sometimes) | Public IDs should not allow enumeration (`/orders/1001`, `/orders/1002`). |
| **Opaque** (sometimes) | Do not leak volume, creation time or server topology. |
| **Generated client-side / offline** | Useful for [idempotency keys](/chapters/idempotency) and offline-first apps. |

No scheme gives all of these. Sortable and unguessable are in tension.

## Option 1: database auto-increment

`BIGSERIAL`, `AUTO_INCREMENT`, sequences.

- **Pros:** tiny, strictly ordered, perfect index locality.
- **Cons:** one writer (the primary) is a bottleneck and a single point of failure; hard with multi-leader or sharded setups; leaks counts (competitor orders 100 items, waits a week, orders again, subtracts); guessable; an ID is only known after the insert round trip.

Scaling trick: **N writers, step N**. With 2 databases, A issues odd numbers (`start 1, step 2`) and B even. Unique and available, but only roughly ordered, and adding a third node means reconfiguring.

## Option 2: ticket servers and range allocation

Flickr's **ticket server** is a dedicated MySQL table: `REPLACE INTO tickets (stub) VALUES ('a'); SELECT LAST_INSERT_ID();`, often run as two servers with odd/even steps for availability.

A scalable refinement is the **HiLo / block allocation** algorithm:

1. An app server asks the central store: "give me the next block of 1000" (atomic `UPDATE ... SET next = next + 1000 RETURNING next`).
2. It then issues IDs `block_start ... block_start + 999` from memory, with no further network calls.
3. When the block is exhausted, fetch another.

Pros: one cheap central call per 1000 IDs; integers; mostly ordered. Cons: a crashed server wastes the unused part of its block (gaps are fine); IDs are ordered only within one server; the allocator is a dependency (mitigated by large blocks and prefetching).

```js
// Block allocator with a central counter (pg-style API)
class BlockIdGenerator {
  constructor(db, blockSize = 1000) { this.db = db; this.size = blockSize; this.cur = 0n; this.end = 0n; }
  async next() {
    if (this.cur >= this.end) {
      const { rows } = await this.db.query(
        'UPDATE id_counter SET next = next + $1 WHERE name = $2 RETURNING next', [this.size, 'orders']);
      this.end = BigInt(rows[0].next);
      this.cur = this.end - BigInt(this.size);
    }
    return this.cur++;
  }
}
```
(Concurrent `next()` calls on one instance must serialise the refill, for example by caching the refill promise.)

## Option 3: UUIDs

A UUID is 128 bits, written as 36 characters `xxxxxxxx-xxxx-Mxxx-Nxxx-xxxxxxxxxxxx`, defined in RFC 9562 (which obsoleted RFC 4122 in 2024).

| Version | Source | Sortable | Notes |
|---------|--------|----------|-------|
| v1 | 60-bit timestamp (100 ns ticks since 1582) + MAC address | Not lexically (timestamp low bits first) | Leaks MAC and time; rarely used now. |
| v3 / v5 | Hash (MD5 / SHA-1) of namespace + name | No | Deterministic: same input gives same UUID. Useful for deduplication keys. |
| **v4** | 122 random bits | No | The default everywhere. `crypto.randomUUID()` in Node. |
| **v7** | 48-bit Unix ms timestamp + random (74 bits of rand/counter) | **Yes** | Time-ordered, index-friendly, the modern recommendation. |

**Collision odds for v4:** with 122 random bits, you need about 2^61 (about 2.3 quintillion) UUIDs for a 50% chance of any collision (birthday bound). Treat it as zero, provided the random source is a proper CSPRNG.

```js
const { randomUUID } = require('node:crypto');
randomUUID(); // '3b241101-e2bb-4255-8caf-4136c566a962' (v4)
```

### The index problem with random UUIDs

A B-tree primary key wants inserts at the "right edge". Random keys land on random leaf pages, so:

- page splits everywhere, poor fill factor, bigger indexes;
- the working set no longer fits in memory: every insert may need a disk read (cache misses);
- in MySQL InnoDB, where the **primary key is the clustered index** and every secondary index stores it, a 16-byte random key hurts much more than in Postgres (heap + separate indexes).

UUIDv7 and ULID fix this because new keys are always greater than old ones (mostly), so inserts append. See [B-tree vs LSM](/chapters/btree-vs-lsm-storage) and [indexing](/chapters/indexing).

### ULID, KSUID, others

- **ULID**: 48-bit ms timestamp + 80 random bits, encoded as 26 Crockford base32 chars (`01ARZ3NDEKTSV4RRFFQ69G5FAV`), lexicographically sortable.
- **KSUID** (Segment): 32-bit timestamp (seconds) + 128 random bits, 27 base62 chars.
- **Nano ID**: short random URL-safe strings, not sortable; good for public slugs.
- **MongoDB ObjectId**: 12 bytes: 4-byte seconds timestamp + 5-byte random per-process value + 3-byte counter. Sortable by second.

## Option 4: Snowflake

Twitter's Snowflake (2010) generates **64-bit** integers from a timestamp, a worker id and a counter, without any coordination at request time.

```
 0 | 41 bits timestamp (ms since custom epoch) | 10 bits machine id | 12 bits sequence
 1                    41                              10                  12     = 64 bits
```

```mermaid
flowchart LR
    S[1 bit sign, always 0] --> T[41 bits: ms since custom epoch]
    T --> M[10 bits: datacenter 5 + worker 5]
    M --> Q[12 bits: per-ms sequence]
```
*Figure: the classic Snowflake bit layout; total 64 bits, fits a signed BIGINT.*

Capacity:

- 41 bits of milliseconds is 2^41 ms = about 69.7 years from the chosen epoch.
- 10 bits machine id gives 1024 generators.
- 12 bits sequence gives 4096 IDs per millisecond per generator, about 4 million IDs/s per machine, and over 4 billion/s in the fleet.

Properties: **k-sortable** (sorted by time to the millisecond; within a ms, ordered by machine and sequence, not strict global order), compact, no per-ID network call, works offline.

### Implementation in Node.js

JavaScript numbers are doubles (safe up to 2^53), so use `BigInt`:

```js
class Snowflake {
  constructor(machineId, epoch = 1700000000000n) {
    if (machineId < 0 || machineId > 1023) throw new RangeError('machineId 0..1023');
    this.machineId = BigInt(machineId);
    this.epoch = epoch;
    this.lastMs = -1n;
    this.seq = 0n;
  }
  nextId() {
    let now = BigInt(Date.now());
    if (now < this.lastMs) {
      // Clock moved backwards: refuse (or wait) rather than risk duplicates.
      throw new Error(`Clock went back ${this.lastMs - now} ms`);
    }
    if (now === this.lastMs) {
      this.seq = (this.seq + 1n) & 0xFFFn;
      if (this.seq === 0n) {                 // 4096 used in this ms: spin to next ms
        while (now <= this.lastMs) now = BigInt(Date.now());
      }
    } else {
      this.seq = 0n;
    }
    this.lastMs = now;
    return ((now - this.epoch) << 22n) | (this.machineId << 12n) | this.seq;
  }
}
const gen = new Snowflake(7);
console.log(gen.nextId().toString()); // e.g. 1234567890123456789 (string!)
```

Return IDs as **strings in JSON**. A 64-bit integer in a JSON number is silently rounded by `JSON.parse` in browsers and Node (above 2^53). Twitter's API returns both `id` and `id_str` for exactly this reason.

### Snowflake's hard parts

1. **Machine id assignment.** Two nodes with the same id plus the same millisecond and sequence yield a duplicate. Assign ids from ZooKeeper/etcd leases ([leader election and consensus](/chapters/leader-election-consensus) systems), from a database table, from Kubernetes StatefulSet ordinals, or derive them at startup with a lease.
2. **Clock skew and backwards jumps.** NTP can step the clock back; a restart on a machine with a slower clock can reissue timestamps already used. Mitigations: refuse and wait until the clock catches up, persist the last timestamp, keep a monotonic reference, use `chrony` slewing (not stepping), and tolerate small backward moves by continuing to use `lastMs` with an incremented sequence. This is the same underlying problem as [ordering by wall-clock](/chapters/strong-vs-eventual-consistency): wall clocks of different machines are not comparable.
3. **Sequence overflow.** Over 4096 IDs in a millisecond means waiting for the next ms.
4. **Epoch exhaustion.** After about 69 years you need to move the epoch or widen the field.
5. **Not strictly ordered.** Machine A at ms 5 and machine B at ms 5 can produce "later" IDs for earlier events by a few ms. Do not use IDs as a causal order; for that, use logical clocks or a consensus log.

Variants: **Instagram** (41-bit time, 13-bit shard id, 10-bit per-shard sequence from a Postgres sequence, generated in a PL/pgSQL function so each logical shard issues its own IDs), **Sonyflake** (10 ms ticks, 16-bit machine, longer lifetime), **Discord** snowflakes (epoch 2015, 5-bit worker + 5-bit process + 12-bit sequence), **Baidu UidGenerator**, **Leaf (Meituan)**.

```mermaid
sequenceDiagram
    participant W as Worker N starts
    participant Z as ZooKeeper or etcd
    participant G as ID generator
    W->>Z: acquire lease for a free worker id
    Z-->>W: worker id 17 with TTL
    W->>G: init(machineId=17)
    loop each request
        G->>G: ts + 17 + seq
    end
    W->>Z: renew lease (heartbeat)
```
*Figure: assigning Snowflake worker ids through a lease so two live nodes never share one.*

## Comparison

| Scheme | Size | Sortable | Coordination | Index-friendly | Guessable | Notes |
|--------|------|----------|--------------|----------------|-----------|-------|
| Auto-increment | 4-8 B | Strict | Central writer | Excellent | Yes | Simple; single writer |
| Ticket server / HiLo | 8 B | Per block | Per block | Good | Yes | Gaps on crash |
| UUIDv4 | 16 B | No | None | Poor | No | Default, easiest |
| UUIDv7 / ULID | 16 B | ms | None | Good | Mostly no | Modern default |
| Snowflake | 8 B | ms | Machine id only | Good | Somewhat | Needs clock discipline |
| Hash of content | 16-32 B | No | None | Poor | No | Deduplication, content addressing |

## Choosing in practice

- **Single Postgres, no public exposure:** `BIGINT GENERATED ALWAYS AS IDENTITY`.
- **Public IDs in URLs:** add a separate random public id (UUID/Nano ID) or use UUIDv7 and accept that the time prefix is visible; never rely on ID secrecy for [authorization](/chapters/authentication-vs-authorization).
- **Sharded or multi-region writes, want 64-bit:** Snowflake variant.
- **Client-generated / offline / [idempotency keys](/chapters/idempotency):** UUID (v4 or v7).
- **Event ordering within a partition:** use the broker's offset ([message ordering](/chapters/message-ordering)), not the ID.
- **Compact short URLs:** a counter or range allocator encoded in base62 (see the URL shortener design chapter).

## Real-world examples

- **Twitter**: invented Snowflake for tweet ids; clients rely on their ordering for timelines.
- **Discord, Instagram**: Snowflake variants for messages, posts; Instagram embeds the logical shard id so an ID routes to its [shard](/chapters/sharding-partitioning).
- **Flickr**: ticket servers on MySQL.
- **MongoDB**: ObjectId generated by drivers.
- **Stripe**: prefixed, random, URL-safe ids such as `ch_...`, `cus_...`; prefix makes ids self-describing.
- **PostgreSQL 18 and many libraries** added native UUIDv7 support (`uuidv7()`), driven by index locality.

## Trade-offs

| Choice | Gains | Costs |
|--------|-------|-------|
| Random IDs | Zero coordination, unguessable | Poor index locality, 16 B |
| Time-prefixed IDs | Locality, sortable, cursor pagination | Leak creation time; ordering only to the ms; clock dependency |
| Central counter | Dense, strict order | Bottleneck, SPOF, leaks volume |
| Embedded machine id | No central call | Machine-id assignment problem, fleet-size limit |

## Common pitfalls

1. **Using `Date.now()` alone** as an ID: collisions within a millisecond.
2. **Duplicate machine ids** after copying a config or autoscaling clones.
3. **Ignoring clock regression**, leading to duplicate or non-monotonic ids.
4. **64-bit ids as JSON numbers** and silent precision loss in JavaScript clients.
5. **Using `Math.random()` for ids** instead of a CSPRNG.
6. **Treating ID order as event order.** Concurrent machines interleave in the same ms.
7. **Random UUID primary keys on huge InnoDB tables**, then wondering about write amplification.
8. **Security by ID obscurity**: UUIDs are not access control.
9. **Exposing sequential ids**, enabling enumeration and volume inference.

## Interview questions

**1. Design a distributed unique ID generator that produces 10 000 IDs/s, sortable by time.**
Snowflake: 41-bit ms timestamp, 10-bit worker id, 12-bit sequence in a 64-bit integer. Each node generates locally (4096/ms capacity). Worker ids come from a lease in ZooKeeper/etcd. Handle clock regression by refusing to issue or waiting. Return as strings to clients.

**2. UUID vs auto-increment?**
Auto-increment is compact and ordered but a single-writer, guessable and leaks volume. UUIDs need no coordination and can be created anywhere, at the price of size and, for v4, index fragmentation. UUIDv7 recovers locality.

**3. Why are random UUIDs bad as primary keys?**
Random inserts touch random B-tree pages causing splits, cache misses and larger indexes, especially in clustered-index engines like InnoDB where the PK is copied into all secondary indexes.

**4. How likely is a UUIDv4 collision?**
Negligible: 122 random bits; the 50% birthday point is about 2^61 ids. The real risk is a poor RNG.

**5. What happens if the clock goes backwards in Snowflake?**
It could reissue timestamps and, with an identical sequence, create duplicates. Detect `now < lastTimestamp`; wait until it catches up (for tiny drifts), or fail and alert; persist the last timestamp across restarts; use NTP slewing.

**6. How do you assign unique machine ids?**
ZooKeeper/etcd ephemeral nodes or leases, a DB table with heartbeat, Kubernetes StatefulSet ordinal, or a registration service. The key requirement: two live generators never share an id.

**7. Are Snowflake IDs globally ordered?**
No, only k-sorted. IDs from different machines within the same millisecond are not ordered by true event order. For a total order, use a single sequencer or consensus log.

**8. How would you generate IDs for a URL shortener?**
Counter or range allocation per app server, encoded in base62 (7 chars give 62^7, about 3.5 trillion). Avoid sequential guessability if needed by shuffling bits or using a random unique 7-char token with collision retry on a unique index.

**9. Why return Snowflake ids as strings?**
JavaScript numbers lose precision past 2^53; 64-bit ids would be corrupted by `JSON.parse`.

**10. Where does UUIDv5 fit?**
Deterministic ids: the same namespace and name always give the same UUID, useful for idempotent imports and deduplication without a lookup.

## Further reading

- RFC 9562, "Universally Unique IDentifiers (UUIDs)", for v4, v6, v7 and v8.
- Twitter Engineering, "Announcing Snowflake" (2010), and the Snowflake repository.
- Instagram Engineering, "Sharding & IDs at Instagram".
- Flickr Engineering, "Ticket Servers: Distributed Unique Primary Keys on the Cheap".
- Alex Xu, *System Design Interview*, chapter "Design a Unique ID Generator in Distributed Systems".
- ULID specification (github.com/ulid/spec).

## Hands-on practice

You will implement a Snowflake-style 64-bit ID generator (timestamp, node id, sequence) in Node.js with `BigInt` and test the tricky cases: many IDs in one millisecond, a clock that goes backwards, and IDs generated by several nodes. This exercises how time-ordered IDs stay unique without coordination.

### Setup

- Node.js 24, no dependencies. Files: `snowflake.js` and `snowflake.test.js` (run with `node --test`).

### Steps

1. Choose a bit layout: 41 bits of milliseconds since a custom epoch, 10 bits of node id, 12 bits of sequence. Write down the maximum IDs per ms per node and how many years the timestamp lasts.
2. Write `class Snowflake { constructor(nodeId, now = Date.now) {} next() {} }` returning a `BigInt`. Inject `now` so tests can control the clock.
3. In `next()`, when the millisecond equals the last one increment the sequence; when it overflows 4096, spin until the next millisecond. When the millisecond advances, reset the sequence to 0.
4. If the clock goes backwards, throw (or wait) instead of issuing IDs that could duplicate.
5. Add `decode(id)` returning `{ timestamp, nodeId, sequence }`.
6. Test: generate 1,000,000 IDs from one instance and assert all unique and strictly increasing; run 3 instances with different node ids and assert no collisions; use a fake clock to test sequence overflow and the backwards clock.

### Done when

- [ ] 1,000,000 consecutive IDs are unique and strictly increasing.
- [ ] Forcing more than 4096 IDs in a fake millisecond makes the generator move to the next millisecond.
- [ ] A backwards clock produces an error and no duplicate ID.
- [ ] `decode(next())` returns the node id and a timestamp close to now.

### Stretch

- Compare generation speed and index-friendliness with `crypto.randomUUID()` by inserting 100,000 of each as primary keys in a local Postgres table.
- Implement a ULID-style variant and compare the sort order.
