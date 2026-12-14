---
title: B-tree vs LSM Storage
slug: btree-vs-lsm-storage
category: database-design
order: 12
must: false
xp: 10
summary: The two dominant storage-engine designs, update-in-place B-trees and append-and-compact LSM trees, and how they trade read, write and space amplification.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **storage engine** decides how rows become bytes on disk. Two designs dominate: the **B-tree** (update pages in place, used by Postgres, MySQL InnoDB, SQLite, Oracle, SQL Server) and the **LSM tree** (append to memory, flush immutable sorted files, merge them in the background; used by RocksDB, LevelDB, Cassandra, HBase, ScyllaDB).
- **B-trees** are read-optimized: a lookup touches a handful of pages, range scans are sequential within leaves, and each key lives in one place. Writes are random I/O and pay a write-ahead log (WAL) plus page rewrites.
- **LSM trees** are write-optimized: all writes are sequential appends, so ingest throughput is high and compression is good. Reads may check several files, and background **compaction** costs I/O.
- The trade-off is described by three **amplifications**: write, read and space. You cannot minimize all three.
- Rule of thumb: general OLTP with mixed reads and writes and strong transactional semantics tends to B-trees; write-heavy ingestion (time series, event logs, messaging, wide-column stores) tends to LSM. Treat it as a tendency, since tuning matters more than the label.

## What the engine has to solve

Disks (even SSDs) are far better at **sequential** large I/O than at small random writes, and memory is much faster than either. A storage engine must:

1. Find a key quickly (point lookup) and scan key ranges in order.
2. Accept writes durably (survive a crash).
3. Keep the on-disk structure from degrading (fragmentation, dead data).

Everything below is a different answer to those three needs. Both designs keep data **sorted by key**, which is why both support range scans; contrast with hash-based engines that give only point lookups.

## B-tree: update in place

A B-tree (in practice a **B+tree**) divides the key space into fixed-size **pages** (8 KB in Postgres, 16 KB in InnoDB). Internal pages hold keys and child pointers; leaf pages hold the keys (and row data or pointers to it). The tree is shallow and wide: with a branching factor of several hundred, three or four levels cover hundreds of millions of keys, and the top levels stay cached in memory.

- **Read**: descend from root to leaf, about `log_B(N)` page reads, usually 1-2 actual disk reads because upper levels are cached.
- **Write**: find the leaf page, modify it **in place**, mark dirty, flush later. A full page **splits** into two and the parent is updated.
- **Crash safety**: before changing pages, append the change to a **write-ahead log (WAL)**; after a crash, replay it. So each logical write costs a sequential WAL append plus an eventual random page write (and Postgres may write a full page image after a checkpoint to protect against torn pages).
- **Concurrency**: latches on pages, plus MVCC for row versions (see [isolation levels](/chapters/isolation-levels)).

The [index chapter](/chapters/indexing) covers how B-tree indexes serve queries; here the point is the physical behavior.

```mermaid
flowchart TD
    R["Root page: keys 100 | 500"] --> I1["Internal: 20 | 60"]
    R --> I2["Internal: 200 | 350"]
    R --> I3["Internal: 600 | 800"]
    I1 --> L1["Leaf: 1..19"]
    I1 --> L2["Leaf: 20..59"]
    I1 --> L3["Leaf: 60..99"]
    L1 -. "leaf pages linked for range scans" .-> L2
    L2 -.-> L3
```
*Figure: a B+tree. Lookups descend from the root to one leaf; sibling links make range scans sequential.*

Weak spots:

- **Write amplification**: changing one 100-byte row rewrites an 8-16 KB page (plus the WAL record).
- **Random writes**: dirty pages are scattered across the file.
- **Fragmentation and bloat**: splits and deletes leave partially empty pages; typical fill is around 70%. Maintenance such as `VACUUM`/`REINDEX` or `OPTIMIZE TABLE` is needed.
- **Hot-page contention**: many writers touching the right-most leaf (monotonic keys such as auto-increment ids or timestamps) contend on one page.

## LSM tree: append, then merge

An **LSM tree** (log-structured merge-tree, O'Neil et al., 1996) never updates data in place.

1. **Write**: append the record to a WAL (for durability) and insert it into an in-memory sorted structure, the **memtable** (a skip list or red-black tree).
2. **Flush**: when the memtable is full (tens of MB), write it out as an immutable sorted file, an **SSTable** (sorted string table), sequentially, then discard its WAL.
3. **Read**: check the memtable, then SSTables from newest to oldest; the first hit wins. **Bloom filters** per SSTable skip files that definitely lack the key, and a sparse index jumps into the right block.
4. **Delete**: write a **tombstone** marker; the data is only physically removed during compaction.
5. **Compaction**: background jobs merge SSTables (like merge sort), dropping overwritten values and tombstones, to bound the number of files a read must check.

```mermaid
flowchart LR
    W["Write"] --> WAL["WAL (sequential append)"]
    W --> MT["Memtable (in memory, sorted)"]
    MT -- "full: flush" --> L0["Level 0: new SSTables"]
    L0 -- "compaction" --> L1["Level 1: merged, larger"]
    L1 -- "compaction" --> L2["Level 2: larger still"]
    RD["Read"] --> MT
    RD --> BF{"Bloom filter per SSTable"}
    BF --> L0
    BF --> L1
    BF --> L2
```
*Figure: the LSM write path (WAL + memtable, flush, compaction) and read path (memtable, then bloom filters and SSTables, newest first).*

A toy memtable and merge illustrate the idea (not a real engine):

```js
// Newest wins; tombstone = null value. Merge two sorted runs (newer shadows older).
function mergeRuns(newer, older) {
  const out = []; let i = 0, j = 0;
  while (i < newer.length || j < older.length) {
    const a = newer[i], b = older[j];
    if (!b || (a && a[0] <= b[0])) {
      out.push(a);
      if (b && a[0] === b[0]) j++; // skip the shadowed older version
      i++;
    } else { out.push(b); j++; }
  }
  return out.filter(([, v]) => v !== null); // dropping tombstones is only safe at the bottom level
}
```

### Compaction strategies

| Strategy | How | Good for | Cost |
|----------|-----|----------|------|
| **Leveled** (LevelDB, RocksDB default) | Each level is ~10x larger than the previous, with non-overlapping key ranges per level | Read-heavy and space-sensitive | Higher write amplification (data is rewritten ~10x per level) |
| **Size-tiered** (Cassandra default, HBase) | Merge similarly sized files when enough accumulate | Write-heavy ingestion | Higher space and read amplification (overlapping files; may need 2x temporary space) |
| **Time-window** (Cassandra TWCS) | Compact within time buckets; drop whole expired files | Time series with TTL | Needs mostly-immutable, time-ordered data |

## The three amplifications

- **Write amplification (WA)**: bytes physically written per byte logically written. It wears out SSDs and eats I/O bandwidth.
- **Read amplification (RA)**: disk reads (or files checked) per lookup.
- **Space amplification (SA)**: bytes on disk per byte of live data.

| | B-tree | LSM (leveled) | LSM (size-tiered) |
|---|--------|---------------|-------------------|
| Write amp | Moderate: page rewrite + WAL | High from compaction | Lower |
| Read amp | Low (1 path root to leaf) | Low-moderate (bloom filters help) | Higher |
| Space amp | Moderate (fragmentation, ~70% fill) | Low (about 1.1x) | Higher (obsolete versions linger) |
| Range scan | Excellent | Good, merges levels | Fair |
| Write latency | Random I/O, steady | Very fast, but **stalls** if compaction falls behind | Fast, spiky |
| Compression | Per page, limited | Excellent (large immutable blocks) | Excellent |

The "RUM conjecture" frames it: optimizing two of **R**ead, **U**pdate, **M**emory overheads comes at the expense of the third.

## Real-world examples

- **PostgreSQL, MySQL/InnoDB, SQLite, SQL Server, Oracle**: B-tree (B+tree) storage; InnoDB's primary key is a clustered B+tree.
- **RocksDB** (Facebook's fork of LevelDB) is an embeddable LSM engine behind MyRocks (MySQL), CockroachDB (via Pebble, a Go port in the same family), TiKV, Kafka Streams state stores and many others.
- **Cassandra, ScyllaDB, HBase, Bigtable**: LSM, chosen for massive write throughput and distributed append-friendly storage.
- **MongoDB** WiredTiger uses a B-tree by default (an LSM option exists but is not the usual choice).
- **Time-series and logging stores** (InfluxDB's TSM, Elasticsearch/Lucene segments, Loki) follow the "immutable segments plus merge" idea.
- Related but distinct: **copy-on-write B-trees** (LMDB, BoltDB) never overwrite pages, getting crash safety without a WAL at the cost of more write amplification.

## Trade-offs

Choose on workload, not fashion:

- **Mostly point reads and range scans, mixed updates, strong transactions** and predictable latency: B-tree.
- **Sustained high write rates, append-heavy, tolerant of occasional read-latency spikes**, large data on SSD where space and write cost matter: LSM.
- **SSD lifetime**: LSM's sequential writes are gentle, but compaction's repeated rewrites can cost more total bytes written than a B-tree; measure device-level writes.
- **Operations**: B-trees need vacuum and reindex; LSMs need compaction tuning, disk headroom, and monitoring of pending compaction bytes and write stalls.
- **Distribution**: when you [shard](/chapters/sharding-partitioning), each node still runs one of these engines; the engine choice affects per-node write capacity and tail latencies, not correctness.
- **Deletes**: LSM tombstones can accumulate; reads scanning many tombstones get slow (a known Cassandra pitfall with queue-like workloads).

## Common pitfalls

- Treating "NoSQL = LSM" and "SQL = B-tree" as rules. The engine is orthogonal to the data model ([SQL vs NoSQL](/chapters/sql-vs-nosql)).
- Using random UUIDv4 primary keys in a clustered B-tree: inserts land on random pages, causing splits and poor cache locality. Time-ordered ids (UUIDv7, ULID) help.
- Ignoring compaction in capacity planning: size-tiered compaction can briefly need up to double the disk.
- Forgetting that LSM reads of **absent keys** are the worst case without bloom filters.
- Benchmarking only the happy path: LSM latency percentiles (p99) depend on compaction stalls.
- Assuming "LSM is always faster for writes": with many levels and small values, write amplification can reach 10-30x.

## Interview questions

### Q: Explain how a B-tree and an LSM tree handle a write differently.

B-tree: append to the WAL, find the leaf page, modify it in place in the buffer pool, and flush the dirty page later (splitting if full). LSM: append to the WAL, insert into the in-memory memtable, flush it as an immutable sorted SSTable when full, and let background compaction merge files. B-tree does random page writes; LSM does sequential appends and defers the organizing work.

### Q: What is write amplification and which design has more of it?

Physical bytes written divided by logical bytes written. B-trees amplify by rewriting whole pages plus the WAL. Leveled LSM trees amplify through compaction: each byte is rewritten repeatedly as it moves down levels, often 10x or more. Size-tiered LSM has less. It depends on the compaction strategy and workload, so measure.

### Q: Why do LSM trees use Bloom filters?

A read may have to check many SSTables. A Bloom filter per file says "definitely not here" or "maybe here" with no false negatives, letting the engine skip most files, which is especially important for lookups of keys that do not exist.

### Q: What is a tombstone and why does it exist?

Because SSTables are immutable, a delete is recorded as a marker that shadows older versions. It is removed only when compaction reaches the bottom level (and after a grace period in distributed systems like Cassandra, so [replicas](/chapters/replication) that missed the delete do not resurrect the data).

### Q: When would you pick an LSM-based store over Postgres?

For sustained, very high write throughput of mostly immutable or append-style data (metrics, events, messaging state), data that compresses well, or when the write volume exceeds a single B-tree engine's random-write capacity and the model fits key-based access. If the workload needs rich queries, joins and multi-row transactions, stay with a relational B-tree engine.

### Q: Why can a B-tree index slow down inserts with random UUID keys?

New keys land on random leaf pages, so each insert touches a cold page (cache misses), splits pages at about 50% fill, and bloats the index. Sequential or time-ordered keys keep inserts at the right edge, hot in cache.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 3 "Storage and Retrieval".
- O'Neil et al., *The Log-Structured Merge-Tree (LSM-Tree)* (1996).
- Chang et al., *Bigtable: A Distributed Storage System for Structured Data* (2006).
- RocksDB wiki: "RocksDB Overview", "Leveled Compaction", "Universal Compaction".
- Athanassoulis et al., *Designing Access Methods: The RUM Conjecture* (EDBT 2016).
- Alex Petrov, *Database Internals* (parts I and II).

## Hands-on practice

Build a tiny LSM store in Node.js (memtable, flushed sorted segment files, read path newest-to-oldest) and compare its write and read behavior against an in-place sorted structure.

### Setup

Node.js 24 only. Create a folder `lsm/` with `lsm.mjs`; no dependencies.

### Steps

1. Implement `class Lsm { put(k, v); get(k); delete(k) }` with an in-memory `Map` as the memtable.
2. When the memtable holds 1000 keys, flush it sorted to `seg-<n>.json` (one sorted array of `[key, value]`), and clear it.
3. Make `get(k)` check the memtable, then segments from newest to oldest, using binary search inside each segment.
4. Implement `delete` as a tombstone (`[k, null]`) and verify a deleted key shadows older values.
5. Add `compact()` that merges all segments into one, keeping only the newest version and dropping tombstones.
6. Benchmark 100k random writes and 100k random reads with `performance.now()`: before and after compaction, count how many segment files a read may touch.

### Done when

- [ ] Overwriting a key returns the newest value even after flushes.
- [ ] A deleted key returns `undefined` before and after compaction.
- [ ] Compaction reduces segment count to 1 and read time drops measurably.
- [ ] You can explain from your numbers what read and space amplification mean.

### Stretch

- Add a Bloom filter per segment and measure how many segment reads it avoids for missing keys.
