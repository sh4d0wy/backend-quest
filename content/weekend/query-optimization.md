---
question: "Search for events by part of the title is slow with 20,000 events: the database reads every row. How do you find out why, what does EXPLAIN tell you, which index fixes a contains search and why does an ordinary B-tree not, and what does the index cost on writes? How would you keep slow queries from reaching production unnoticed?"
---

You will add a search to the event list, read the query plan, fix it with the right index and find one more slow query yourself. Read [Query Optimization](/chapters/query-optimization) first. It needs the Postgres tasks (indexing, migrations).

### What to build

**1. The search.** `GET /v1/events?q=<text>` returns the events whose title contains the text, ignoring case. It works together with the parameters the list already has (`category`, `sort`, `limit`, `cursor`). The text is data, not a pattern: `%`, `_` and `\` in `q` match themselves. A `q` of one or two characters is allowed (it just cannot use the index below).

**2. The index.** A new migration `events_title_trgm` (take the next free number) runs `CREATE EXTENSION IF NOT EXISTS pg_trgm` and creates a GIN index named `events_title_trgm_idx` on `events (title gin_trgm_ops)`. Write the query so that the planner can use it (`title ILIKE '%' || $1 || '%'` with the text escaped).

**3. Many events.** `SEED_EVENTS=20000` seeds 20,000 events (the seed option from before). After a seed that large run `ANALYZE events` so the planner has statistics.

**4. One more slow query.** Find a second query of the app that reads more rows than it needs (candidates: the list of a user's bookings, the sales of an event, the seat count of a show). Use `EXPLAIN (ANALYZE, BUFFERS)` and this query to see which tables are read in full: `SELECT relname, seq_scan, seq_tup_read FROM pg_stat_user_tables ORDER BY seq_tup_read DESC LIMIT 5`. Fix it with a new migration. In `docs/query-notes.md` write two lines for it, `Before: ` and `After: `, each with the query and the plan node types (for example `Before: ... Seq Scan on bookings`, `After: ... Index Scan using ...`), and a paragraph on what the index costs on every write.

Earlier checks do not change. Without `q` the list answers as before.

### Done when

Run the checks in order, on a freshly started server with many events: `SEED_EVENTS=20000 RESET_DB=1 node src/app.js`. Then run `sql "ANALYZE events"` and these helpers (`T` is the full title of the longest event title (so it is rare), `Q` the same in lower case):

```bash
T=$(sql "SELECT title FROM events ORDER BY length(title) DESC, id LIMIT 1"); Q=$(echo "$T" | tr 'A-Z' 'a-z')
count() { node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); (j.items||j).length"; }
plan() { sql "$1 EXPLAIN (FORMAT JSON) SELECT id FROM events WHERE title ILIKE '%' || '$T' || '%'; $2" | grep -c "$3"; }
```

- [ ] The search finds the events whose title contains the text, in any case, and nothing else. Expected: `true`:

  ```bash
  N=$(sql "SELECT count(*) FROM events WHERE title ILIKE '%' || '$T' || '%'")
  G=$(curl -s -G localhost:3000/v1/events --data-urlencode "q=$Q" --data-urlencode limit=50 | count)
  node -pe "$G === Math.min(50, $N) && $G > 0"
  ```
- [ ] The wildcards in the text are data: a single `%` matches no title. Expected: `0`:

  ```bash
  curl -s -G localhost:3000/v1/events --data-urlencode 'q=%' | count
  ```
- [ ] The planner uses the trigram index, and without the index it reads the whole table (the index is dropped inside a transaction that is rolled back, so nothing is lost). Expected: `1`, then `0`, then `1`:

  ```bash
  plan "" "" '"Index Name": "events_title_trgm_idx"'
  plan "BEGIN; DROP INDEX events_title_trgm_idx;" "ROLLBACK;" '"Index Name": "events_title_trgm_idx"'
  plan "BEGIN; DROP INDEX events_title_trgm_idx;" "ROLLBACK;" 'Seq Scan'
  ```
- [ ] The app really uses that index, not only the plan in your terminal: its scan counter grows when the search runs. Expected: `used`:

  ```bash
  S0=$(sql "SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname='events_title_trgm_idx'")
  curl -s -G -o /dev/null localhost:3000/v1/events --data-urlencode "q=$Q"
  for i in $(seq 50); do S1=$(sql "SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname='events_title_trgm_idx'"); [ "$S1" -gt "$S0" ] && break; sleep 0.2; done
  [ "$S1" -gt "$S0" ] && echo used
  ```
- [ ] Your second fix is written down with a plan before and after. Expected: `2`:

  ```bash
  grep -cE '^Before:.*Seq Scan|^After:.*(Index|Bitmap)' docs/query-notes.md
  ```
