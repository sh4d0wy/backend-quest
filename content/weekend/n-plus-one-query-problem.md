---
question: "The 'my bookings' page shows each booking with its show and the event title, and a GraphQL query asks for 20 events with their shows and venues. The page took 3 queries in development and 61 in production. How do you find this without reading every line, how do you fix it, and how do you make sure nobody brings it back?"
---

You will make the number of SQL statements of a request visible, remove two N+1 problems (one in REST, one in GraphQL that you have already met), and keep them from coming back with a check. Read [N+1 Query Problem](/chapters/n-plus-one-query-problem) first.

### What to build

**1. Count the statements.** Every response has the header `X-Query-Count`: the number of SQL statements the server sent for that request, on any connection (a `BEGIN` and a `COMMIT` count too). Count them in one place that every query passes, not in each repository method.

**2. Expand in REST.** `GET /v1/bookings` accepts `?expand=show`. Each booking then has a `show` object with `id`, `startsAt`, `priceCents` and `event` (`id` and `title`). Any other value of `expand` answers `400`. A page of 3 bookings and a page of 50 take the same number of statements, which is at most 2 more than the list without `expand`.

**3. The GraphQL batching, for real.** In the GraphQL task you batched the venues of a list of shows. On a database that stopped being reliable, because the shows of the 20 events arrive one by one, at different moments, so the venues are asked for in several calls. Make `events(first: 20) { shows { venue { name } } }` take the same number of statements on every run: one for the events, one for all their shows and one for all their venues. From now on the batching check of the GraphQL task is required again, and it must pass on every run, not most runs.

Write in your notes file how you would keep a new N+1 from reaching production (a test with a limit on `X-Query-Count`, a log line above a threshold) and why the count is a better guard than the response time.

Earlier checks do not change, except that every response has one more header.

### Done when

Run the checks in order, after `setup`, on a freshly started server with 120 events: `SEED_EVENTS=120 RESET_DB=1 node src/app.js`. First the helpers: `gq` prints the statement count of the GraphQL query, and `cnt` the count of a bookings request (it takes the query string):

```bash
Q='{"query":"{ events(first: 20) { title shows { priceCents venue { name } } } }"}'
gq() { curl -s -D - -o /dev/null -X POST localhost:3000/v1/graphql -H 'content-type: application/json' -d "$Q" | tr -d '\r' | awk 'tolower($1)=="x-query-count:"{print $2}'; }
cnt() { acurl -s -D - -o /dev/null "localhost:3000/v1/bookings$1" | tr -d '\r' | awk 'tolower($1)=="x-query-count:"{print $2}'; }
```

- [ ] Every response carries the count. Expected: `1`:

  ```bash
  curl -s -D - -o /dev/null localhost:3000/v1/events | grep -ic '^x-query-count: [0-9]'
  ```
- [ ] The GraphQL query takes the same number of statements on ten runs in a row, and at most three. Expected: `1`, `true`:

  ```bash
  for i in $(seq 10); do gq; done | sort -u | wc -l | tr -d ' '
  [ "$(gq)" -le 3 ] && echo true
  ```
- [ ] A page of bookings with its shows and events does not take more statements for more bookings. Eight bookings on eight shows, then the counts of the plain list, of an expanded page of 3 and of an expanded page of 8. Expected: `same`, `true`:

  ```bash
  for i in $(seq 8); do S=$(newshow); acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\"]}"; done
  C0=$(cnt "?pageSize=8"); C3=$(cnt "?expand=show&pageSize=3"); C8=$(cnt "?expand=show&pageSize=8")
  [ "$C3" = "$C8" ] && echo same
  [ "$C8" -le $((C0 + 2)) ] && echo true
  ```
- [ ] The expanded data is right, and a wrong value is refused. Expected: `Check event`, `400`:

  ```bash
  acurl -s "localhost:3000/v1/bookings?expand=show&pageSize=1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items[0].show.event.title"
  acurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/bookings?expand=nope"
  ```
- [ ] The batching check of the GraphQL task passes again, ten times in a row.
