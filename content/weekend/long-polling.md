---
question: "Old ticket kiosks in theatres sit behind a proxy that blocks WebSocket and SSE. Design the update channel for 5,000 kiosks. How do you avoid missing an update between two polls? What timeout do you pick? What does it cost the server compared to short polling and to other options?"
---

You will give the kiosks a change feed that works over plain HTTP. Read [Long Polling](/chapters/long-polling) first.

### What to build

`GET /v1/shows/{id}/changes?since=<version>`.

- Each seat change increments the show's `version` and records `{ version, seatId, status }` in a short log in memory. The log size is the setting `CHANGE_LOG_SIZE`, 200 by default.
- If there are changes after `since`, answer at once with `200` and `{ "version": 15, "changes": [...] }`.
- If not, hold the request open until a change arrives or 25 seconds pass. A timeout returns `204` with no body.
- A change that happens between two requests must not be lost: the client sends the last `version` it got.
- Answer `410`, and tell the client to reload the full seat map, in two cases: a change after `since` has already left the log, or `since` is higher than the show's current `version` (the server restarted). A `since` older than the log, with nothing lost, is fine.
- If the client hangs up while waiting, remove its waiting request.
- Allow `?timeout=` only up to 30 seconds. Take the default timeout (25 seconds) from the setting `POLL_TIMEOUT_SECONDS` so tests can use 1 second.

### Done when

- [ ] `curl 'localhost:3000/v1/shows/{id}/changes?since=<current>'` waits. Holding a seat on that show in another terminal makes it return `200` with the change.
- [ ] With no changes, the request returns `204` after the timeout (`POLL_TIMEOUT_SECONDS=1`).
- [ ] Making 3 changes and then calling with the old `since` returns all 3 at once.
- [ ] With `CHANGE_LOG_SIZE=3`, on a show with no earlier seat changes (restart the server, so its `version` is 0): make 5 seat changes. `since=0` returns `410`, `since=2` returns the 3 kept changes, and `since=999` returns `410`.
