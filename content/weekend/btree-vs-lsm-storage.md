---
question: "The platform writes a seat-change history at 50,000 rows a second on sale day and reads bookings by id and by customer all day. Which of the two workloads suits a B-tree and which an LSM tree, and why? What does a random key (a UUID) cost a B-tree that a sequential key does not, and what does an update cost when the column has an index?"
---

You will look inside the storage of Postgres, which is a B-tree engine, and measure two of its costs: what scattered keys do to an index, and what an indexed column does to an update. Then you will write down where a log-structured engine would be the better choice for your own tables. Read [B-Tree vs LSM Storage](/chapters/btree-vs-lsm-storage) first.

### What to build

**1. A look inside an index.** `node src/experiments/btree.js` builds two tables in a schema `btree_lab` (drop it first, and drop it again when the script ends, also when it fails): `seq` and `rnd`, each `(id bigint PRIMARY KEY, pad text)`. Insert 100,000 rows into each, in one `INSERT ... SELECT` for each table. The keys of `seq` are `g` from `generate_series(1, 100000) g`. The keys of `rnd` are the same count of scattered but repeatable numbers, `('x' || substr(md5(g::text), 1, 15))::bit(60)::bigint`. Then read the shape of both primary key indexes with the `pgstattuple` extension (`pgstatindex`; create the extension if it is missing) and print one line of JSON: `{"rows":100000,"levels":{"seq":N,"random":N},"leafPages":{"seq":N,"random":N},"density":{"seq":N,"random":N}}`. `levels` is the `tree_level`, `leafPages` the `leaf_pages` and `density` the `avg_leaf_density` rounded to a whole number. All values are numbers.

**2. What an update costs.** An update that changes a column with an index must write a new entry into that index. An update that changes no indexed column, and finds room in the same page, is a heap-only tuple (HOT) update and does not. Give the `bookings` table a `fillfactor` of 90 in `db/schema.sql` (it leaves 10% of each page free), and do not index `updated_at`. In your notes file say which columns of your bookings table are indexed, which are updated often, and what that means for write cost.

**3. A decision, in writing.** In your notes file write which of your tables you would keep in a B-tree engine and which one you would move to a log-structured store (an LSM tree) if the platform grew 1000 times, and the one access pattern for each that decides it. Count the seat-change history, the bookings and the catalogue. You do not build anything for this part.

Earlier checks do not change.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`).

- [ ] The table has the fillfactor. Expected: `{fillfactor=90}`:

  ```bash
  sql "SELECT reloptions FROM pg_class WHERE relname='bookings'"
  ```
- [ ] The experiment prints the same line every time. Expected: `true`:

  ```bash
  [ "$(node src/experiments/btree.js)" = "$(node src/experiments/btree.js)" ] && echo true
  ```
- [ ] What it shows. Both indexes are shallow (the root points straight to the leaves), the index of scattered keys is bigger than the one of sequential keys for the same rows, and its pages are less full, because of page splits in the middle of the tree. Expected: `levels ok`, `size ok`, `density ok`:

  ```bash
  node src/experiments/btree.js | node -e "
  const j = JSON.parse(require('fs').readFileSync(0, 'utf8'));
  console.log(j.levels.seq === 1 && j.levels.random === 1 ? 'levels ok' : 'levels bad');
  console.log(j.leafPages.random > j.leafPages.seq * 1.1 ? 'size ok' : 'size bad');
  console.log(j.density.seq >= 85 && j.density.random <= 80 ? 'density ok' : 'density bad');
  "
  ```
- [ ] Heap-only updates. Load 20,000 bookings. Updating `updated_at` of 1,000 of them (an unindexed column) is HOT for at least 90% of the rows. Updating `status` of 1,000 others (a column in your index from the indexing task) is never HOT. Expected: `true`, `true`:

  ```bash
  sql "INSERT INTO bookings (id,user_id,show_id,status,total_cents,created_at,updated_at) SELECT 'hot-'||i, 'u'||(i%100), '$SHOW', 'pending', 50000, now()-i*interval '1 second', now() FROM generate_series(1,20000) i"
  sql "VACUUM ANALYZE bookings"
  st() { sql "SELECT n_tup_upd||' '||n_tup_hot_upd FROM pg_stat_user_tables WHERE relname='bookings'"; }
  read U0 H0 <<< "$(st)"
  sql "UPDATE bookings SET updated_at = now() WHERE id LIKE 'hot-%' AND substr(id,5)::int % 20 = 0" >/dev/null
  read U1 H1 <<< "$(st)"
  sql "UPDATE bookings SET status = 'confirmed' WHERE id LIKE 'hot-%' AND substr(id,5)::int % 20 = 1" >/dev/null
  read U2 H2 <<< "$(st)"
  [ $((H1 - H0)) -ge $(( (U1 - U0) * 9 / 10 )) ] && echo true
  [ $((H2 - H1)) -eq 0 ] && echo true
  ```
