---
question: "A hundred thousand people watch the seat map of one popular show. Every booking changes seats. How do you push changes to all of them across many servers? What happens on a reconnect storm after a deploy, and what does a client that was offline for ten seconds see?"
---

You will add a live seat map over WebSocket. Read [WebSockets & Real-Time Updates](/chapters/websockets-real-time) first.

### What to build

Add the `ws` package. Serve a WebSocket at `/ws/shows/{id}`.

- On connect, send a full snapshot: `{ "type": "snapshot", "version": 12, "seats": [...] }`.
- When a seat changes, send `{ "type": "seat.updated", "version": 13, "seatId": "A1", "status": "held" }` to everyone watching that show, and to nobody else.
- `version` is the show's `version` field. It grows on every seat change.
- If the show does not exist, reject the upgrade with `404`.
- Detect dead clients with ping and pong. Close a client that does not answer in 30 seconds.
- A slow client must not make the server hold unlimited memory. Drop it if its send buffer is too big.
- Log the number of connected clients whenever a client connects or disconnects.
- If the client reconnects, it gets a snapshot again and compares `version` with what it saw.

If you built the gRPC task, reuse its seat change emitter. If not, create one now.

### Done when

- [ ] Two terminals run `npx wscat -c ws://localhost:3000/ws/shows/{id}`. Both get a snapshot.
- [ ] `POST /v1/bookings` for that show makes both terminals print a `seat.updated` for each held seat.
- [ ] A third terminal on a different show prints nothing for that booking.
- [ ] A connection to `/ws/shows/nope` fails with `404`, and killing a client with Ctrl+C makes the server log one client less.
