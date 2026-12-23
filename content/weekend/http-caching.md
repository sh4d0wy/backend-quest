---
question: "Browsers, proxies and CDNs can cache your API for free if you tell them how. Which responses of the platform may be cached publicly, which must say no-store, and what is the difference between no-cache and no-store? How does a client revalidate cheaply with an ETag, and what does Vary do?"
---

You will make the HTTP layer of the platform cache-friendly: validators, freshness and the routes that must never be stored. Read [HTTP Caching](/chapters/http-caching) first. This is a stretch task and needs the `PATCH` with `ETag` of the locking task.

### What to build

**1. Conditional GET for one event.** `GET /v1/events/{id}` answers a request with `If-None-Match` equal to its current `ETag` (the same quoted version the `PATCH` uses) with `304`, no body, and the `ETag` header. Another value gets the full `200`. A list of values (`"0", "1"`) and `*` also match, as the standard says.

**2. Weak ETags for lists.** `GET /v1/events` and `GET /v1/venues` get a weak `ETag` computed from the response body (`W/"<hash>"`, for example the first 16 hex characters of its SHA-256). A matching `If-None-Match` is `304`. The same body always gives the same tag, so it also works across restarts and instances.

**3. Freshness for the catalogue.** The catalogue is events, venues and the shows of an event (lists and single items). Their `GET` responses get `Cache-Control: public, max-age=<CATALOG_MAX_AGE_SECONDS>`; the setting defaults to `60`. A show (`/v1/shows/{id}`) and the seat map change with every booking, so they get no `max-age`; use `Cache-Control: no-cache` for them (it means "store, but ask before you use it").

**4. Never stored.** Everything under `/v1/bookings`, `/v2/bookings`, `/bookings/{id}/ticket` and `/auth/` answers with `Cache-Control: no-store`, whatever the status, errors included.

**5. Vary.** A response whose body depends on a request header must say so with `Vary` (for example `Vary: Accept` if any of your routes picks the representation by `Accept`). Write in your notes file which of your routes depend on which header; if none do, say that.

In your notes file explain why `public, max-age=60` on the event page is a trade-off against the `PATCH` of the locking task: for how long can a browser show an old title, and what would you change if an organizer needed a title to be right at once.

### Done when

Start the server with `RESET_DB=1 node src/app.js` and run `setup`. The helper `hdr <name> <curl arguments>` prints one response header:

```bash
hdr() { N=$1; shift; curl -s -D - -o /dev/null "$@" | tr -d '\r' | awk -v n="$N:" 'tolower($1)==tolower(n){$1=""; print substr($0,2)}'; }
```

- [ ] Revalidation of one event. The `ETag` is the version. The current tag gives `304`, a stale one gives `200`. After a `PATCH` the old tag stops matching and the new one matches. Expected: `"0"`, `304`, `200`, then `200 304`:

  ```bash
  hdr etag localhost:3000/v1/events/$EVENT
  curl -s -o /dev/null -w '%{http_code}\n' -H 'If-None-Match: "0"' localhost:3000/v1/events/$EVENT
  curl -s -o /dev/null -w '%{http_code}\n' -H 'If-None-Match: "7"' localhost:3000/v1/events/$EVENT
  ocurl -s -o /dev/null -X PATCH localhost:3000/v1/events/$EVENT -H 'content-type: application/json' -H 'If-Match: "0"' -d '{"title":"Revalidated"}'
  for T in '"0"' '"1"'; do curl -s -o /dev/null -w '%{http_code} ' -H "If-None-Match: $T" localhost:3000/v1/events/$EVENT; done; echo
  ```
- [ ] Lists have a weak tag that is a validator too, and a `304` has no body. Expected: `W/`, `304`, `0`:

  ```bash
  LT=$(hdr etag localhost:3000/v1/events); echo "$LT" | cut -c1-2
  curl -s -o /dev/null -w '%{http_code}\n' -H "If-None-Match: $LT" localhost:3000/v1/events
  curl -s -H "If-None-Match: $LT" localhost:3000/v1/events | wc -c | tr -d ' '
  ```
- [ ] Freshness of the catalogue: the two lists, the event and the venue all say `public, max-age=60`, and the seat map says `no-cache` with no `max-age` in it. Expected: `public, max-age=60 x4`, `no-cache`, `0`:

  ```bash
  for P in events events/$EVENT venues venues/$VENUE; do hdr cache-control localhost:3000/v1/$P; done | sort | uniq -c | awk '{print $2, $3, "x" $1}'
  hdr cache-control localhost:3000/v1/shows/$SHOW/seats
  hdr cache-control localhost:3000/v1/shows/$SHOW/seats | grep -c max-age
  ```
- [ ] The age is a setting. Restart with `CATALOG_MAX_AGE_SECONDS=5 RESET_DB=1 node src/app.js` and run `setup`. Expected: `public, max-age=5`:

  ```bash
  hdr cache-control localhost:3000/v1/venues
  ```
- [ ] Private data is never stored, on success and on failure. Expected: `no-store` four times:

  ```bash
  acurl -s -o /dev/null -D - localhost:3000/v1/bookings | tr -d '\r' | awk 'tolower($1)=="cache-control:"{print $2}'
  curl -s -D - -o /dev/null localhost:3000/v1/bookings | tr -d '\r' | awk 'tolower($1)=="cache-control:"{print $2}'
  curl -s -D - -o /dev/null -X POST localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"alice@example.com","password":"wrong"}' | tr -d '\r' | awk 'tolower($1)=="cache-control:"{print $2}'
  curl -s -D - -o /dev/null -X POST localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\"}" | tr -d '\r' | awk 'tolower($1)=="cache-control:"{print $2}'
  ```
