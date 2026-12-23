---
question: "A partner lists 10,000 shows on their website and we want them in our catalogue. How do you visit every page once without hammering their server, how do you respect robots.txt, how do you avoid an endless calendar of next-month links, and how do you run the same crawl on 100 machines?"
---

You will build a polite crawler against a fake partner site and write the design behind it. Read [Design Web Crawler](/chapters/design-web-crawler) first. Needs `authentication-vs-authorization` (login). It is a stretch task.

### What to build

**1. The fixture `fixtures/site.js`** (the partner site, port `4020`, started with `node fixtures/site.js`, no packages). It generates pages, keeping no file:

- `/shows/<n>` for `n` 1 to 30: an HTML page with `<meta name="event-title" content="Partner Show <n>">` and links (as `<a href="...">`, one relative and one absolute with `http://localhost:4020`) to `/shows/<n+1>` and `/shows/<2n>` when they are at most 30, to `/shows/1`, and to `/private/<n>`.
- `/private/<n>`: a page with a link back to `/shows/1`. `/calendar/<n>`: a page with one link to `/calendar/<n+1>`, for every `n` (an endless trap), no `event-title`.
- `/robots.txt`: `User-agent: *`, `Disallow: /private/`, `Disallow: /shows/13`.
- `GET /__stats` returns `{"hits": {"<path>": count}, "disallowedHits": n, "maxHitsPerPath": n, "minGapMs": n}`: `disallowedHits` counts requests under `/private/` and to `/shows/13`, `minGapMs` is the smallest time between two consecutive requests (`null` for fewer than two). `POST /__reset` clears it.

**2. The crawler `scripts/crawl.js <startUrl> [--max-pages N]`** (default 100). Settings: `CRAWL_DELAY_MS` (default `1000`, a polite default), `CRAWL_TOKEN` (an access token), `API_URL` (default `http://localhost:3000`).

- BFS with a **frontier** (queue) and a **seen set**. A URL is normalised (resolved against the page, fragment dropped) before the set is asked, and only links on the same host and port are followed. Every URL is requested at most once.
- It reads `/robots.txt` of the host first and never requests a path that the `*` group disallows (prefix match).
- At least `CRAWL_DELAY_MS` passes between two requests to the same host, `robots.txt` included.
- A page with an `event-title` meta is imported with `POST /v1/events` as the token's user (`{"title", "category": "movie", "description": "Imported from <url>"}`). An event with that title that already exists for that owner is skipped, so a second run imports nothing (read the existing titles through `GET /v1/events` first).
- It stops after `--max-pages` fetched pages (robots not counted) and prints `{"fetched": n, "imported": n, "skipped": n}`.

**3. The document** `docs/design/web-crawler.md` with the headings of `system-design-interview-framework`. Numbers: 1 billion pages in 4 weeks is how many pages per second, how many bytes of seen-set at 16 bytes per URL (and why a Bloom filter?), how much bandwidth at 100 KB per page. Cover per-host queues and politeness at scale (one frontier shard per host), traps (calendars, session ids in URLs, how you bound depth), duplicate content (a content hash), re-crawl frequency by how often a page changes, and what a crawler on 100 machines shares.

Needs: the main app and the fixture. In another terminal, run `node fixtures/site.js`. Restart with `RESET_DB=1 node src/app.js`. RESET_DB resets what it reset before; the fixture's counters are reset by the checks. Earlier checks do not change.

### Done when

Run `setup` after the restart. Prepare:

```bash
crawl() { CRAWL_TOKEN=$(login olga) node scripts/crawl.js "$@" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); [r.fetched, r.imported, r.skipped].join(' ')"; }
stats() { curl -s localhost:4020/__stats | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
curl -s -X POST localhost:4020/__reset >/dev/null
```

- [ ] A full crawl visits each allowed page once, imports every event, and never touches a disallowed path. `/shows/13` is disallowed, so 29 of the 30 shows are reachable. With a delay of 50 ms the site never saw two requests closer than 45 ms. Expected: `29 29 0`, then `0 1 true`, then `29`:

  ```bash
  CRAWL_DELAY_MS=50 crawl http://localhost:4020/shows/1
  stats "[r.disallowedHits, r.maxHitsPerPath, r.minGapMs >= 45].join(' ')"
  sql "SELECT count(*) FROM events WHERE title LIKE 'Partner Show %' AND owner_id='olga'"
  ```
- [ ] A second crawl creates nothing new. Expected: `29 0 29`, then `29`:

  ```bash
  curl -s -X POST localhost:4020/__reset >/dev/null
  CRAWL_DELAY_MS=50 crawl http://localhost:4020/shows/1
  sql "SELECT count(*) FROM events WHERE title LIKE 'Partner Show %'"
  ```
- [ ] The endless calendar is bounded by `--max-pages`, and the site was asked for exactly that many pages (plus `robots.txt`). Expected: `20 0 0`, then `21`:

  ```bash
  curl -s -X POST localhost:4020/__reset >/dev/null
  CRAWL_DELAY_MS=10 crawl http://localhost:4020/calendar/1 --max-pages 20
  stats "Object.values(r.hits).reduce((a,b)=>a+b,0)"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/web-crawler.md --mention robots,politeness,frontier,"bloom"
  ```
