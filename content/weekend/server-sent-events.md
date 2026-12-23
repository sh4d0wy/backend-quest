---
question: "Organizers want a live sales dashboard showing tickets sold and revenue, with thousands of organizers watching at once. WebSocket or SSE? What happens on reconnect so no sale is missed or counted twice? What do proxies and load balancers do to a stream that stays open for hours?"
---

You will stream sales to organizers. Read [Server-Sent Events (SSE)](/chapters/server-sent-events) first.

### What to build

`GET /v1/events/{id}/sales/stream` with `Accept: text/event-stream`.

- Each time a booking for a show of that event becomes `confirmed`, send an event `event: sale` with `data: {"bookingId":"...","seats":2,"totalCents":100000}` and a growing `id:` for that event.
- On connect, send a comment line or a first message so the client knows it is live.
- Send a comment line `: ping` every 15 seconds so idle proxies do not close the stream. Make the interval the setting `SSE_PING_SECONDS` (15 by default).
- Keep the last 100 sales of each event in memory. If the client sends `Last-Event-ID: 5`, replay sales 6 and above before the live ones.
- Set the headers that stop buffering and caching. Tell the browser to retry after 3 seconds with a `retry:` line.
- Remove the client from your list when the connection closes, and log the number of connected clients each time it changes.

### Done when

- [ ] `curl -N -H 'Accept: text/event-stream' localhost:3000/v1/events/{id}/sales/stream` stays open and prints a `sale` event after you confirm a booking in another terminal.
- [ ] Confirm three bookings, then reconnect with `-H 'Last-Event-ID: 1'`. You get sales 2 and 3 first, and not 1.
- [ ] After 15 seconds of silence (or 1 second, with `SSE_PING_SECONDS=1`) a `: ping` line appears.
- [ ] After Ctrl+C on curl, the server logs one client less.
