---
question: "As a customer types 'ro' the search box must show the five most popular events starting with it, within 50 ms, for 100,000 queries per second. Where is the data structure, how do the popular titles get into it, and what is stale and for how long? What happens when the store that holds the popularity is down?"
---

You will serve suggestions from an in-memory trie and write the design behind it. Read [Design Search Autocomplete / Typeahead](/chapters/design-search-autocomplete) first. Needs `redis-basics` (the trending sorted set). It is a stretch task.

### What to build

**1. The trie.** Every node of a trie (one level per character, keys lower-cased) keeps its own list of the **top 5** titles below it, so a lookup walks the prefix and reads one list, without visiting the subtree. A title's score is its score in the sorted set `tk:trending:events` (the event detail views of `redis-basics`); titles of events that were never viewed score `0`. Order: score descending, then title ascending (compare lower-cased).

**2. Building.** The trie is built at start and again every `SUGGEST_REBUILD_SECONDS` (default `60`) from all event titles and their scores, into a new trie that replaces the old one in one assignment, so a request never sees a half-built trie. `POST /internal/suggest/rebuild` (admin) rebuilds now and returns `{"titles": n, "nodes": n}`.

**3. The route.** `GET /v1/suggest/events?prefix=` (public) returns `{"prefix": "...", "items": ["Title", ...]}` with at most 5 titles. The prefix is matched case-insensitively and as plain text (a `(` or `.` in it is just a character); a missing or empty prefix, or one over 50 characters, is `400`. A lookup touches no database and no Redis: it is memory only. Without `REDIS_URL` the route answers `501` problem+json, like `/v1/trending/events`.

**4. The document** `docs/design/search-autocomplete.md` with the headings of `system-design-interview-framework`. Numbers: 10 million titles averaging 25 characters, how many trie nodes in the worst case and how much memory with 5 titles per node (compare it with storing every prefix as a key), 100,000 queries per second and the latency budget of 50 ms, how often you rebuild a trie of that size. Cover why top-k per node beats a DFS, how the trie is sharded by the first characters, how fresh the data must be (and how trending in the last hour differs from all-time), filtering offensive terms, and why the client debounces and caches.

Needs: container `ticketing-redis`. Restart with `REDIS_URL=redis://localhost:6380 SUGGEST_REBUILD_SECONDS=3600 RESET_DB=1 node src/app.js` (the long interval keeps the periodic rebuild out of the checks). RESET_DB flushes Redis as before. Earlier checks do not change.

### Done when

Run `setup` after the restart. The checks assume that no seeded title starts with `zqx` (if one does, use another word in every title and prefix below). Create eight events and give each as many detail views as its number says:

```bash
mk() { ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d "{\"title\":\"$1\",\"category\":\"concert\"}" | field id; }
views() { for i in $(seq $2); do curl -s -o /dev/null localhost:3000/v1/events/$1; done; }
sug() { curl -s "localhost:3000/v1/suggest/events?prefix=$1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.slice(0, ${2:-5}).join('|')"; }
for N in 1 2 3 4 5 6; do ID=$(mk "Zqx Fest $N"); views $ID $N; done
STAR=$(mk "Zqxstar Live"); views $STAR 10
AGES=$(mk "Zqx of Ages"); views $AGES 3
mk "Jazz Night" >/dev/null
```

- [ ] The trie is a snapshot. Before a rebuild the new titles are not in it (an empty line); after it the top five by views come out, with the tie between `Zqx Fest 3` and `Zqx of Ages` (3 views each) decided by title. Expected: an empty line, then `Zqxstar Live|Zqx Fest 6|Zqx Fest 5|Zqx Fest 4|Zqx Fest 3`:

  ```bash
  sug zqx
  xcurl -s -o /dev/null -X POST localhost:3000/internal/suggest/rebuild
  sug zqx
  ```
- [ ] New views change nothing until the next rebuild. Five more views of `Zqx of Ages` (8 in total): the answer stays, then after a rebuild `Zqx of Ages` is second. Expected: `Zqxstar Live|Zqx Fest 6`, then `Zqxstar Live|Zqx of Ages`:

  ```bash
  views $AGES 5
  sug zqx 2
  xcurl -s -o /dev/null -X POST localhost:3000/internal/suggest/rebuild
  sug zqx 2
  ```
- [ ] A lookup is memory only. With Redis paused it still answers, with the same five titles and no query. Undo with `docker unpause ticketing-redis`. Expected: `200 0 5`:

  ```bash
  docker pause ticketing-redis
  curl -s -m 3 -D out/h.txt -o out/s.json -w '%{http_code} ' "localhost:3000/v1/suggest/events?prefix=ZQX"; tr -d '\r' < out/h.txt | awk 'tolower($1)=="x-query-count:"{q=$2} END{printf "%s ", q+0}'; node -pe "JSON.parse(require('fs').readFileSync('out/s.json','utf8')).items.length"
  docker unpause ticketing-redis
  ```
- [ ] The prefix is data, not a pattern, and bad input is refused. Expected: `400 400`, then `200 0` (a `(` matches nothing and does not crash):

  ```bash
  curl -s -o /dev/null -w '%{http_code} ' 'localhost:3000/v1/suggest/events'
  curl -s -o /dev/null -w '%{http_code}\n' 'localhost:3000/v1/suggest/events?prefix='
  curl -s -w '%{http_code} ' 'localhost:3000/v1/suggest/events?prefix=ro(' -o out/p.json; node -pe "JSON.parse(require('fs').readFileSync('out/p.json','utf8')).items.length"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/search-autocomplete.md --mention trie,"top-k",stale,debounce
  ```
