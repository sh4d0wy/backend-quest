---
question: "In three years the platform has 2 billion bookings and a log of every seat change, and one Postgres is at its limit. What do you partition inside one database and what do you shard across databases? Which key do you pick for bookings, which queries become hard, and how do you add a fourth node without moving three quarters of the data?"
---

You will do the two halves of the topic on the platform: native partitioning for the history of seat changes (inside one database), and the routing rule that a sharded version would need (across databases), without running more than one database. Read [Sharding & Partitioning](/chapters/sharding-partitioning) first.

### What to build

**1. A history of seat changes, partitioned by month.** Add the table `seat_events` to `db/schema.sql` with the columns `show_id`, `seat_id`, `status` and `at` (`timestamptz`, default `now()`), declared `PARTITION BY RANGE (at)`. It has no foreign keys (a history must outlive what it describes). Write each change in the same transaction that changes the seat: one row for each seat, with the new status. A failed hold writes nothing.

**2. Partitions on purpose.** `node src/partitions.js ensure 2026-02` creates the partition `seat_events_2026_02` for February 2026 (the first instant of the month up to the first instant of the next one, in UTC) if it is missing, and prints its name. `node src/partitions.js drop-before 2026-03-01` detaches and drops every partition whose month ended on or before that date and prints each name on its own line. The server makes sure that the partitions of the current and of the next month exist when it starts. A row for a month with no partition is an error, so say in your notes file who creates next month's partition and what happens if nobody does.

**3. The routing rule of a sharded database.** `src/shard.js` exports:

- `shardOf(key)`: the logical shard of a key, from 0 to 63. It is the first 4 bytes of the SHA-256 of the key, read as an unsigned big-endian number, modulo 64. It must never depend on the number of nodes.
- `assign(nodes, previous)`: an array of 64 numbers, the node (0 to `nodes - 1`) that owns each logical shard. Without `previous` it is a plain round robin. With `previous` (the result for `nodes - 1` nodes) it gives some shards to the new node and moves nothing else, so that every node ends with 64 divided by `nodes` shards, rounded down or up.

Write in your notes file which key you would shard bookings by, which of these queries then touch one shard and which touch all of them (a customer's bookings, a show's seat map, the organizer's sales, a booking by its id), and what you would do for the one you cannot answer from one shard. Nothing in the server calls `shard.js` yet.

Earlier checks do not change. Every seat change now also writes `seat_events` rows, nothing reads them.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`). The helper `rels` prints the tables that a query plan reads:

```bash
rels() { sql "EXPLAIN (FORMAT JSON) $1" | node -pe "const f=p=>[p['Relation Name'],...(p.Plans||[]).flatMap(f)].filter(Boolean); [...new Set(f(JSON.parse(require('fs').readFileSync(0,'utf8'))[0].Plan))].join(' ')"; }
```

- [ ] Three monthly partitions can be created, twice without an error. Expected: `seat_events_2026_01`, `seat_events_2026_02`, `seat_events_2026_03`, `3`:

  ```bash
  for M in 2026-01 2026-02 2026-03 2026-02; do node src/partitions.js ensure $M; done | sort -u
  sql "SELECT count(*) FROM pg_inherits WHERE inhparent='seat_events'::regclass AND inhrelid::regclass::text LIKE 'seat_events_2026_0%'"
  ```
- [ ] A query for one month reads one partition and a query for everything reads all of them. This fails for a table that is not partitioned and for a partition key that the query cannot prune. Expected: `seat_events_2026_02`, `1`, `true`:

  ```bash
  sql "INSERT INTO seat_events VALUES ('$SHOW','A1','held','2026-01-15 10:00+00'),('$SHOW','A1','booked','2026-02-15 10:00+00'),('$SHOW','A2','held','2026-03-15 10:00+00')"
  rels "SELECT * FROM seat_events WHERE at >= '2026-02-01 00:00+00' AND at < '2026-03-01 00:00+00'"
  rels "SELECT * FROM seat_events WHERE at >= '2026-02-01 00:00+00' AND at < '2026-03-01 00:00+00'" | wc -w | tr -d ' '
  [ "$(rels 'SELECT count(*) FROM seat_events' | wc -w)" -ge 3 ] && echo true
  ```
- [ ] Seat changes write their rows in the same transaction. A booking of two seats writes two `held` rows, a failed booking writes none, and a cancel writes two `available` rows. Expected: `2`, `2`, `2`:

  ```bash
  S=$(newshow)
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  sql "SELECT count(*) FROM seat_events WHERE show_id='$S' AND status='held'"
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"B1\",\"A1\"]}"
  sql "SELECT count(*) FROM seat_events WHERE show_id='$S'"
  acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B
  sql "SELECT count(*) FROM seat_events WHERE show_id='$S' AND status='available'"
  ```
- [ ] Retention is dropping partitions. The two old months go, the March row stays. Expected: `seat_events_2026_01`, `seat_events_2026_02`, `0`, `1`:

  ```bash
  node src/partitions.js drop-before 2026-03-01
  sql "SELECT count(*) FROM seat_events WHERE at < '2026-03-01 00:00+00'"
  sql "SELECT count(*) FROM seat_events WHERE at >= '2026-03-01 00:00+00' AND at < '2026-04-01 00:00+00'"
  ```
- [ ] The routing rule. `shardOf` gives fixed values, 10,000 show ids spread over the 64 logical shards within a factor of 1.6, three nodes are balanced, and adding a fourth moves at most 16 logical shards (modulo hashing would move about 48). Expected: `35`, `61`, `spread ok`, `balanced ok`, `moved ok`:

  ```bash
  node --input-type=module -e "
  import { shardOf, assign } from './src/shard.js';
  console.log(shardOf('show-1')); console.log(shardOf('show-2'));
  const c = Array(64).fill(0); for (let i = 0; i < 10000; i++) c[shardOf('show-' + i)]++;
  console.log(Math.max(...c) / Math.min(...c) < 1.6 ? 'spread ok' : 'spread bad');
  const a = assign(3), b = assign(4, a), n = (x, k) => x.filter((v) => v === k).length;
  console.log([0, 1, 2].every((k) => [21, 22].includes(n(a, k))) && [0, 1, 2, 3].every((k) => n(b, k) === 16) ? 'balanced ok' : 'balanced bad');
  console.log(a.filter((v, i) => v !== b[i]).length <= 16 && a.every((v) => v < 3) && b.every((v) => v < 4) ? 'moved ok' : 'moved bad');
  "
  ```
