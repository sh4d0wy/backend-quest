---
question: "On sale day the 'my bookings' page, filtered by status, gets slow after the table reaches 50 million rows, and a customer's total spend is slower still. Which index do you add, in which column order, and how do you prove from the query plan that it is used? What does it cost on the write path of a seat hold?"
---

You will give the bookings table one index that serves three queries, and prove with query plans (never with timings) that it is used, and what happens without it. Read [Indexing](/chapters/indexing) first.

### What to build

**1. A status filter.** `GET /v1/bookings` accepts `?status=pending|confirmed|cancelled` next to the paging it has, and answers `400` for any other value. For a customer and a status the repository runs:

```sql
SELECT ... FROM bookings WHERE user_id = $1 AND status = $2 ORDER BY created_at DESC, id LIMIT $3 OFFSET $4
```

The `total` of the response counts the same rows.

**2. One index.** Add to `db/schema.sql` the index `bookings_user_status_created_idx`. Choose its columns, their order and any `INCLUDE` columns yourself, so that each of three queries reads the index and nothing else: the list query above (and it has no `Sort` step), a `count(*)` of one user's bookings in one status, and the `sum(total_cents)` of the same rows (the customer's spend). A second index is allowed if you can say in your notes file what it serves, and not allowed otherwise. In the notes also write which of the three queries would break if you swapped two columns, and why.

Earlier checks do not change. This index replaces the old index of the bookings table (`user_id, created_at`) if you made one.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`). First load 50,000 bookings for 100 users (`alice` is one of them, with 500 rows). The data is fixed, so the plans are always the same. `VACUUM` is needed so that an index-only scan can skip the table. Then add the helper `nodes`, which prints the node types of a query plan, from the top:

```bash
sql "INSERT INTO bookings (id,user_id,show_id,status,total_cents,created_at,updated_at) SELECT 'load-'||i, CASE WHEN i%100=0 THEN 'alice' ELSE 'u'||(i%100) END, '$SHOW', (ARRAY['pending','confirmed','cancelled'])[1+i%3], 50000, now()-i*interval '1 second', now() FROM generate_series(1,50000) i"
sql "VACUUM (ANALYZE) bookings"
nodes() { sql "$1" | node -pe "const s=require('fs').readFileSync(0,'utf8'); const f=p=>[p['Node Type'],...(p.Plans||[]).flatMap(f)]; f(JSON.parse(s.slice(s.indexOf('['),s.lastIndexOf(']')+1))[0].Plan).join(' > ')"; }
LIST="SELECT * FROM bookings WHERE user_id='u7' AND status='confirmed' ORDER BY created_at DESC, id LIMIT 20"
```

- [ ] The list query reads the index and has no sort step. Expected: `Index Scan`, `0`:

  ```bash
  nodes "EXPLAIN (FORMAT JSON) $LIST"
  nodes "EXPLAIN (FORMAT JSON) $LIST" | grep -c Sort
  ```
- [ ] Without the index (it is dropped inside a transaction that is rolled back, so nothing is lost) the same query scans the whole table and sorts. This proves that the check above is about your index. Expected: `Sort`, `Seq Scan`:

  ```bash
  nodes "BEGIN; DROP INDEX bookings_user_status_created_idx; EXPLAIN (FORMAT JSON) $LIST; ROLLBACK"
  ```
- [ ] The count and the sum of one user's confirmed bookings are answered from the index alone. Expected: `Index Only Scan`, `Index Only Scan`:

  ```bash
  nodes "EXPLAIN (FORMAT JSON) SELECT count(*) FROM bookings WHERE user_id='u7' AND status='confirmed'"
  nodes "EXPLAIN (FORMAT JSON) SELECT sum(total_cents) FROM bookings WHERE user_id='u7' AND status='confirmed'"
  ```
- [ ] A filter on the first column alone still uses the index, and a function around that column does not. Expected: `0`, `Seq Scan`:

  ```bash
  nodes "EXPLAIN (FORMAT JSON) SELECT id FROM bookings WHERE user_id='u7'" | grep -c 'Seq Scan'
  nodes "EXPLAIN (FORMAT JSON) SELECT id FROM bookings WHERE lower(user_id)='u7'"
  ```
- [ ] The API filter works on the loaded data: alice has 167 confirmed bookings. Expected: `167`, `400`:

  ```bash
  acurl -s "localhost:3000/v1/bookings?status=confirmed&pageSize=3" | field total
  acurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/bookings?status=nope"
  ```
