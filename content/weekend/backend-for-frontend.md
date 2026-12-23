---
question: "The mobile show screen needs the show, the event title, the venue and the first free seats, from three different calls, on a slow 4G connection. Where do you do the aggregation, what does the phone get when the venue lookup fails, and why is a backend for frontend better than one fat endpoint for everyone or a GraphQL gateway? Who owns it?"
---

You will build a Backend for Frontend (BFF) for the mobile app: one endpoint that collects data from the app and shapes it for one client. Read [Backend for Frontend](/chapters/backend-for-frontend) first. This is a stretch task and needs the earlier tasks `monolith-vs-microservices` and `api-gateway`.

### What to build

**1. `bff/server.js`.** A separate process (only `node:http` and `fetch`, no import from `src/`) on `BFF_PORT` (default `8081`) that talks to the app at `APP_URL` (default `http://localhost:3000`). One route, `GET /mobile/shows/{id}`, everything else is `404` (it is not a proxy). The data is public, so it needs no login.

It reads the show first (`/v1/shows/{id}`, it holds `eventId`, `venueId` and `availableSeats`), then makes exactly three calls at the same moment: the event (`/v1/events/{eventId}`), the venue (`/v1/venues/{venueId}`) and the seat map (`/v1/shows/{id}/seats`). The answer is one small document:

```json
{ "showId": "...", "startsAt": "...", "priceCents": 0, "eventTitle": "...",
  "venue": { "name": "...", "city": "..." }, "availableSeats": 0,
  "freeSeatIds": ["A3", "A4", "A5", "B1", "B2"], "partial": false }
```

`freeSeatIds` are the first 5 seats with the status `available`, in seat order (row letter, then number). Nothing else of the venue, the event or the seats is passed on: the phone pays for every byte.

- A show that does not exist is `404`. If the event or the seat map cannot be read, answer `502`.
- If only the venue call fails (an error, a timeout), answer `200` with `venue: null` and `partial: true`. The screen can still be drawn without the city.
- Every call to the app has a fixed timeout of 2 seconds. The BFF takes the request id from `X-Request-Id` (or makes a UUID), sends it on every call to the app and echoes it on its own response.

**2. The gateway routes `/mobile/*` to the BFF.** `BFF_URL` (default `http://localhost:8081`) is the new setting of the gateway. Everything else still goes to `APP_URL`, and `/internal` is still closed. `/mobile` is a new base path next to `/v1`: add it to your notes file.

**3. A fixture to see what happens inside.** Save this as `fixtures/upstream.cjs`. It stands in for the app on port `3997`: it forwards to port 3000, waits 150 ms on every call (so parallel calls overlap), remembers the highest number of calls in flight at the same moment and the last request id, and can be told to fail the venue calls:

```js
const http = require('node:http');
let inFlight = 0, max = 0, failVenue = false, lastId = '';
http.createServer(async (req, res) => {
  if (req.url === '/__max') return res.end(String(max));
  if (req.url === '/__last-id') return res.end(lastId);
  if (req.url === '/__fail-venue') { failVenue = true; return res.end('ok'); }
  lastId = req.headers['x-request-id'] || '';
  inFlight++; max = Math.max(max, inFlight);
  await new Promise((r) => setTimeout(r, 150));
  try {
    if (failVenue && req.url.startsWith('/v1/venues/')) { res.statusCode = 500; return res.end('{}'); }
    const up = await fetch('http://localhost:3000' + req.url);
    res.statusCode = up.status;
    res.setHeader('content-type', up.headers.get('content-type') || 'application/json');
    res.end(Buffer.from(await up.arrayBuffer()));
  } finally { inFlight--; }
}).listen(3997);
```

### Done when

Start the app with `RESET_DB=1 node src/app.js` and run `setup`. In another terminal, run `node bff/server.js`. In a third terminal, run `node gateway/server.js` (if the gateway of the earlier task is still running, stop it first, so that it reads the new route). Run the checks in order.

- [ ] With seats `A1` and `A2` taken, the BFF shows 5 free seats starting at `A3`, none of the taken ones, `partial` false, and values that are the same as the app's own. Expected: `5`, `A3`, `false`, `false`, `same`, `same`, `same`, `same`:

  ```bash
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\"]}"
  M=$(curl -s localhost:8081/mobile/shows/$SHOW)
  echo "$M" | field freeSeatIds.length
  echo "$M" | field 'freeSeatIds[0]'
  echo "$M" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).freeSeatIds.some((s) => ['A1','A2'].includes(s))"
  echo "$M" | field partial
  S=$(curl -s localhost:3000/v1/shows/$SHOW)
  EV=$(curl -s localhost:3000/v1/events/$(echo "$S" | field eventId))
  VE=$(curl -s localhost:3000/v1/venues/$(echo "$S" | field venueId))
  [ "$(echo "$M" | field availableSeats)" = "$(echo "$S" | field availableSeats)" ] && echo same
  [ "$(echo "$M" | field eventTitle)" = "$(echo "$EV" | field title)" ] && echo same
  [ "$(echo "$M" | field venue.name)" = "$(echo "$VE" | field name)" ] && echo same
  [ "$(echo "$M" | field venue.city)" = "$(echo "$VE" | field city)" ] && echo same
  ```
- [ ] An unknown show is `404`, and the BFF does not proxy other paths. Expected: `404`, `404`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8081/mobile/shows/nope
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8081/v1/events
  ```
- [ ] The three calls run in parallel (at most 3 in flight, not 1), the request id reaches the app, and a failing venue call gives a partial answer, not an error. Save the fixture first. The block starts the fixture on port `3997` and a second BFF on port `8084` that uses it, and stops them at the end. Expected: `3`, `trace-77`, `200`, `null true true`:

  ```bash
  node fixtures/upstream.cjs &
  UP=$!
  BFF_PORT=8084 APP_URL=http://localhost:3997 node bff/server.js &
  B2=$!
  for i in $(seq 50); do curl -s -o /dev/null localhost:8084/ && break; sleep 0.2; done
  curl -s -o /dev/null -H 'X-Request-Id: trace-77' localhost:8084/mobile/shows/$SHOW
  curl -s localhost:3997/__max; echo
  curl -s localhost:3997/__last-id; echo
  curl -s -o /dev/null localhost:3997/__fail-venue
  curl -s -o /tmp/bff-partial.json -w '%{http_code}\n' localhost:8084/mobile/shows/$SHOW
  node -pe "const j=JSON.parse(require('fs').readFileSync('/tmp/bff-partial.json','utf8')); [String(j.venue), j.partial, j.eventTitle.length > 0].join(' ')"
  kill $UP $B2
  ```
- [ ] Through the gateway the mobile path reaches the BFF, and the other paths still reach the app. Expected: `5`, `200`:

  ```bash
  curl -s localhost:8080/mobile/shows/$SHOW | field freeSeatIds.length
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/v1/events
  ```
- [ ] In your notes file write why the aggregation is not a GraphQL query on the app or a new field on `/v1/shows/{id}`, and who would own `bff/` (the mobile team or the backend team) and why.
