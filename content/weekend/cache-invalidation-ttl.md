---
question: "A cached event page shows the old price after the organizer changed it. Walk through every way a cache entry can be removed or refreshed (TTL, delete on write, write-through), which you would pick for events and for the show list of an event, and what race remains when you delete on write and let readers refill the cache."
---

You will add expiry and invalidation to the cache of the previous task, and find the race that deleting leaves. Read [Cache Invalidation and TTL](/chapters/cache-invalidation-ttl) first. This task needs the cache of the caching strategies task.

### What to build

**1. A TTL for every entry.** The setting `CACHE_TTL_SECONDS` (default `60`) is how long a stored value lives. The memory store drops an expired entry when it is read (and never returns it).

**2. Delete on write for events.** `PATCH /v1/events/{id}` no longer writes the new value into the cache. It writes the database and then deletes `event:<id>`; the next read loads the new row and refills the cache. (From now on this replaces the write-through of the previous task.)

**3. A second cached read.** `GET /v1/events/{id}/shows` is cached as `event:<id>:shows` with the same `X-Cache` header, and `POST /v1/shows` deletes the key of its event after the show is saved. The cache must never hold a list that is missing a show that exists.

**4. The race, in writing.** In your notes file draw the sequence in which a reader misses and loads the old row, a `PATCH` commits and deletes the key, and the reader then stores the old value. Say how long it stays wrong with your TTL, and what the TTL is protecting you from. You do not fix it here; the cache consistency task does.

Earlier checks keep working. Only the `PATCH` of the previous task changed, as written above.

### Done when

Start the server with `CACHE_STORE=memory CACHE_TTL_SECONDS=1 RESET_DB=1 node src/app.js` and run `setup`. The helper `xc` prints the `X-Cache` value of one request:

```bash
xc() { curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; }
```

- [ ] An entry expires. Read the event twice, wait past the TTL, read again. Expected: `miss hit miss`:

  ```bash
  for i in 1 2; do xc localhost:3000/v1/events/$EVENT; done | tr '\n' ' '; sleep 2; xc localhost:3000/v1/events/$EVENT
  ```

Restart with `CACHE_STORE=memory CACHE_TTL_SECONDS=300 RESET_DB=1 node src/app.js` and run `setup` again, so nothing expires during the next checks.

- [ ] A `PATCH` removes the entry: the read after it is a `miss` that shows the new title, and the one after that is a `hit`. Expected: `hit`, then `miss hit`, then `Fresh`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/events/$EVENT
  xc localhost:3000/v1/events/$EVENT
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Fresh"}'
  for i in 1 2; do xc localhost:3000/v1/events/$EVENT; done | tr '\n' ' '; echo
  curl -s localhost:3000/v1/events/$EVENT | field title
  ```
- [ ] The show list is cached, and a new show appears at once instead of after the TTL. Use the last event of the list, not `$EVENT`: `setup` has already read the show list of `$EVENT` and so has filled its key. Expected: `miss hit`, then `1`:

  ```bash
  LE=$(curl -s 'localhost:3000/v1/events?limit=10' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.at(-1).id")
  for i in 1 2; do xc localhost:3000/v1/events/$LE/shows; done | tr '\n' ' '; echo
  NEW=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$LE\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id)
  curl -s localhost:3000/v1/events/$LE/shows | grep -c "$NEW"
  ```
- [ ] A show of another event does not empty this list. Create a show for `$EVENT` and read the list of `$LE`: it stays a `hit`. Expected: `hit` (the list was refilled by the read of the previous check):

  ```bash
  ocurl -s -o /dev/null -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EVENT\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-31T10:00:00.000Z\",\"priceCents\":10000}"
  xc localhost:3000/v1/events/$LE/shows
  ```
