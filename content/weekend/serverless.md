---
question: "The printable ticket is needed in bursts: nothing for an hour, then 50,000 requests when a show ends. Would you run it as a function on a serverless platform? What must the code look like (no state, no local files, a small payload), what are cold starts and the cost of a function that is always busy, who checks that the caller may see the ticket, and when is a plain server cheaper?"
---

You will move one small, bursty job, rendering the ticket page, into a function with the shape of an AWS Lambda handler, and run it through a local emulator. This is a stretch task and needs the earlier task with the ticket page (`xss-csrf`). Read [Serverless](/chapters/serverless) first.

### What to build

**1. `functions/ticket.js`.** It exports `async function handler(event, context)` and returns `{ statusCode, headers, body }` (a string body). The event carries everything the page needs, the function reads nothing else (no database, no environment, no file, no network):

```json
{ "booking": { "id": "b1", "seatIds": ["A1", "A2"], "status": "pending", "totalCents": 1000 },
  "show": { "id": "s1", "startsAt": "2026-12-30T10:00:00.000Z" },
  "eventTitle": "...", "eventDescription": "...", "venue": { "name": "...", "city": "..." } }
```

`context` has `awsRequestId` (a UUID per call). The body is the same HTML page as before. All text that comes from the event is escaped. The output depends only on the event: no clock, no randomness, no module-level state that survives a call (no top-level `let` or `var`, no cache, no counter). An event without a `booking` returns `statusCode` `400` and a short JSON error body, it does not throw.

**2. `functions/server.js`.** A separate process (only `node:http`) on `LAMBDA_PORT` (default `3400`) that imitates the Lambda invoke API of one function per file in `functions/`:

- `POST /2015-03-31/functions/<name>/invocations` with a JSON event as the body loads `functions/<name>.js`, calls `handler(event, { awsRequestId })` and answers `200` with the handler's result as JSON. A body that is not JSON is `400`.
- `<name>` must match `^[a-z][a-z0-9-]*$` and the file must exist in `functions/`, otherwise `404`. A name that tries to leave the folder (`..%2Fsrc%2Fapp`) is `404`, and nothing outside `functions/` is ever loaded.
- `GET /stats` returns `{ "invocations": <number>, "lastEvent": <the last event received or null> }` (for your checks; the real platform has logs and metrics instead).

**3. The app calls the function.** With `TICKET_FUNCTION_URL` set (for example `http://localhost:3400/2015-03-31/functions/ticket/invocations`), `GET /v1/bookings/{id}/ticket` builds the event from the booking, show, event and venue, posts it to that URL (fixed timeout of 3 seconds) and returns the function's `body` with the status `statusCode`. The app keeps doing everything that is policy: the login, the rule that other users get `404` (this is checked before any call to the function), and the security headers of the ticket page. It does not copy headers from the function's answer. The event holds no token, cookie, e-mail or password hash. If the function cannot be reached or times out, the ticket route answers `502` as a problem document and nothing else is affected. With the setting unset, the ticket is rendered in the app as before.

Earlier checks do not change.

### Done when

In another terminal, run `node functions/server.js`. Run the checks in order. Make an event for the direct calls:

```bash
EVT='{"booking":{"id":"b1","seatIds":["A1","A2"],"status":"pending","totalCents":1000},"show":{"id":"s1","startsAt":"2026-12-30T10:00:00.000Z"},"eventTitle":"<b>Hi</b>","eventDescription":"d","venue":{"name":"Hall","city":"Pune"}}'
EVT2=$(echo "$EVT" | sed 's/"b1"/"b2"/; s/"A1","A2"/"C1"/')
inv() { curl -s -X POST localhost:3400/2015-03-31/functions/ticket/invocations -H 'content-type: application/json' -d "$1"; }
```

- [ ] The emulator and the handler on their own. The markup in the title is escaped, both seats are on the page, the type is HTML, and an empty event is a `400` result, not a crash. The invoke API refuses what it should: a body that is not JSON, an unknown function and a name that climbs out of the folder. The function keeps no state: a different event in between does not change the answer for the first one, and the file has no top-level `let` or `var`. Expected: `true false true`, `text/html; charset=utf-8`, `400`, then `400`, `404`, `404`, then `same`, `different`, `0`:

  ```bash
  inv "$EVT" | node -pe "const b=JSON.parse(require('fs').readFileSync(0,'utf8')).body; [b.includes('&lt;b&gt;Hi'), b.includes('<b>'), b.includes('A1') && b.includes('A2')].join(' ')"
  inv "$EVT" | field "headers['content-type']"
  inv '{}' | field statusCode
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3400/2015-03-31/functions/ticket/invocations -H 'content-type: application/json' -d 'not json'
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3400/2015-03-31/functions/nope/invocations -H 'content-type: application/json' -d '{}'
  curl -s -o /dev/null -w '%{http_code}\n' -X POST 'localhost:3400/2015-03-31/functions/..%2Fsrc%2Fapp/invocations' -H 'content-type: application/json' -d '{}'
  inv "$EVT" > /tmp/fn-a1.json; inv "$EVT2" > /tmp/fn-b.json; inv "$EVT" > /tmp/fn-a2.json
  cmp -s /tmp/fn-a1.json /tmp/fn-a2.json && echo same
  cmp -s /tmp/fn-a1.json /tmp/fn-b.json || echo different
  grep -cE '^(let|var) ' functions/ticket.js
  ```
- [ ] The app renders the ticket through the function, once per request, and the owner check happens in the app, before the function is called. Restart the app with `TICKET_FUNCTION_URL=http://localhost:3400/2015-03-31/functions/ticket/invocations RESET_DB=1 node src/app.js` and run `setup` again. The event that left the app is about this booking and holds no credentials. Expected: `200`, `true`, `1`, then bob's `404` and `0` new invocations, then `same`, `0`, `0`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  N1=$(curl -s localhost:3400/stats | field invocations)
  acurl -s -o /tmp/ticket.html -w '%{http_code}\n' localhost:3000/v1/bookings/$B/ticket
  node -pe "require('fs').readFileSync('/tmp/ticket.html','utf8').includes('A1')"
  N2=$(curl -s localhost:3400/stats | field invocations)
  echo $((N2 - N1))
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $(login bob)" localhost:3000/v1/bookings/$B/ticket
  N3=$(curl -s localhost:3400/stats | field invocations)
  echo $((N3 - N2))
  [ "$(curl -s localhost:3400/stats | field 'lastEvent.booking.id')" = "$B" ] && echo same
  curl -s localhost:3400/stats | grep -c "$TOKEN"
  curl -s localhost:3400/stats | grep -ci 'authorization'
  ```
- [ ] When the function is down the ticket is `502` and the rest of the platform works. Restart with `TICKET_FUNCTION_URL=http://localhost:3399/2015-03-31/functions/ticket/invocations RESET_DB=1 node src/app.js` (nothing listens on 3399), run `setup` again. Expected: `502`, `200`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$B/ticket
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events
  ```
- [ ] With the setting unset the app renders the ticket itself, as before. Restart with `RESET_DB=1 node src/app.js`, run `setup` again. Then in your notes file write what a cold start would cost this function if it also opened a database connection, and at what steady traffic a small always-on server becomes cheaper than paying per invocation. Expected: `200`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$B/ticket
  ```
