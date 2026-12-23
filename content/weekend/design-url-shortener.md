---
question: "Organizers want a short link for every event, like tickets.example/e/Xk3f9, to print on posters. How do you generate the code so that two servers never give the same one, how big can the table get, and why would you answer with a 302 and not a 301? What does a redirect cost when the event is shared by a million people?"
---

You will build the short links of the platform and write the design behind them. Read [Design URL Shortener (Bitly)](/chapters/design-url-shortener) first. Needs `unique-id-generation` and `caching-strategies`. It is a stretch task.

### What to build

**1. The slice.** A new migration `short_links` with the table `short_links(code text primary key, event_id, created_at)` and a unique constraint on `event_id` (one link per event).

- `POST /v1/events/{id}/short-link` (the owner of the event or an admin, else `403`; `404` for an event that does not exist) returns `{"code": "..."}`: `201` the first time, `200` and the same code every later time.
- The code is the base62 form (alphabet `0-9A-Za-z`, in that order) of a number that is unique without asking the database: a Snowflake id from `src/ids.js` (at most 11 characters) or a counter. Write in `docs/design/url-shortener.md` why random codes and a hash of the URL need a collision check, and why a counter or a Snowflake does not.
- `GET /e/{code}` is a new public base path. It answers `302` with `Location: /v1/events/{id}`. A code that does not exist, or has characters outside base62, answers `404`, never `500`.
- Redirect lookups go through the cache of `caching-strategies` under the key `short:<code>` and send `X-Cache: hit|miss` like the other cached routes. A cache hit must not touch the database. Creating a link does not fill the cache; the first redirect does.

**2. The document** `docs/design/url-shortener.md` with the headings of `system-design-interview-framework`. It must hold real numbers: 100 million new links a month for 5 years is how many rows, how many bytes, how many characters of base62 do you need (`62^7` is how many?), and the read rate for a 100:1 read to write ratio. Under `## Trade-offs` explain `301` against `302` (who caches it, and what you lose for click analytics), and under `## Bottlenecks` say what breaks when one link goes viral and how the cache and a CDN absorb it. Name one failure mode: what the redirect does when the cache is down.

Needs: the earlier container `ticketing-pg`. Restart with `SEED_EVENTS=30 CACHE_STORE=memory RESET_DB=1 node src/app.js`. RESET_DB resets what it reset before; nothing new. Earlier checks do not change.

### Done when

Run `setup` after the restart above. `ocurl` is olga, who owns the 30 seeded events.

- [ ] The same event always gets the same code, a different event another one, and the code is base62. Expected: `201 200 true true`:

  ```bash
  EVS=$(curl -s 'localhost:3000/v1/events?limit=30' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(e=>e.id).join(' ')")
  E1=$(echo $EVS | cut -d" " -f1); E2=$(echo $EVS | cut -d" " -f2)
  ocurl -s -o out/c1.json -w '%{http_code} ' -X POST localhost:3000/v1/events/$E1/short-link
  ocurl -s -o out/c1b.json -w '%{http_code} ' -X POST localhost:3000/v1/events/$E1/short-link
  ocurl -s -o out/c2.json -X POST localhost:3000/v1/events/$E2/short-link
  node -e "const r=n=>JSON.parse(require('fs').readFileSync('out/'+n+'.json','utf8')).code; console.log(r('c1')===r('c1b') && r('c1')!==r('c2'), /^[0-9A-Za-z]{1,11}\$/.test(r('c1')))" | tr '\n' ' '; echo
  ```
- [ ] Thirty links created at the same moment are thirty different codes. Expected: `30 30`:

  ```bash
  OT=$(login olga)
  echo $EVS | tr ' ' '\n' | xargs -P 10 -I{} curl -s -X POST localhost:3000/v1/events/{}/short-link -H "Authorization: Bearer $OT" -w '\n' > out/codes.txt
  node -e "const c=require('fs').readFileSync('out/codes.txt','utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l).code); console.log(new Set(c).size, c.length)"
  ```
- [ ] The redirect is a `302` to the event. The first call is a cache miss that runs at least one query, the second is a hit that runs none, and bad codes are `404`. Expected: `302 /v1/events/<E1> miss true`, then `302 hit 0`, then `404 404 404`:

  ```bash
  CODE=$(sql "SELECT code FROM short_links WHERE event_id='$E1'")
  hop() { curl -s -o /dev/null -D - localhost:3000/e/$CODE | tr -d '\r' | awk 'tolower($1)=="x-cache:"{c=tolower($2)} tolower($1)=="x-query-count:"{q=$2} tolower($1)=="location:"{l=$2} /^HTTP/{s=$2} END{print s, l, c, q}'; }
  hop | awk '{print $1, $2, $3, ($4>0)?"true":"false"}'
  hop | awk '{print $1, $3, $4}'
  for C in nope0 a-b; do curl -s -o /dev/null -w '%{http_code} ' localhost:3000/e/$C; done; curl -s -o /dev/null -w '%{http_code}\n' --path-as-is 'localhost:3000/e/..%2f..%2fetc'
  ```
- [ ] Only the owner (or an admin) may create a link, and the document passes the checker. Expected: `403 200`, then `ok`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/events/$E1/short-link
  xcurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events/$E1/short-link
  node scripts/check-design-doc.js docs/design/url-shortener.md --mention 302,301,62,collision
  ```
