---
question: "A booking is made on server 1, but a customer watching that show is connected by WebSocket to server 3, and a kiosk long-polls server 2. How does the update reach them? What happens to a message when a subscriber is offline, what if publisher and subscriber are the same process, and why is Redis pub/sub the wrong tool for the booking confirmation e-mail?"
---

You will make the live updates of the platform work across several instances with Redis pub/sub. Read [Pub/Sub Pattern](/chapters/pub-sub-pattern) first. You need the Redis task (`redis-basics`: container `ticketing-redis` on port `6380`, `REDIS_URL`, `src/redis.js`), the scaling task (`horizontal-vs-vertical-scaling`: a second instance on port `3001`, shared state in Postgres) and the WebSocket task (the seat change emitter and `/ws/shows/{id}`).

### What to build

Today your seat change emitter lives inside one process, so a WebSocket client on instance 2 never hears about a booking made on instance 1. When `REDIS_URL` is set:

- Every event that WebSocket and gRPC listen to (and long-poll and SSE, if you built those stretch tasks) is published as JSON on the Redis channel `tk:events` (use a second Redis connection for subscribing: a connection in subscriber mode cannot publish).
- It is emitted to the local listeners only when it comes back from the subscription. Every instance, the sender included, then sees every event exactly once, in the same order, and there is no loop and no special case for "my own message".
- Without `REDIS_URL` nothing changes: the emitter works in process as before.

Redis pub/sub keeps nothing: a subscriber that is not connected misses the message. Write in your notes file what that means for a client that reconnects (what the snapshot and `version` of the WebSocket task are for) and why durable events, like the e-mail of a confirmed booking, belong on Kafka and not here.

If you built long polling, its log on the second instance gets the change too; that is not checked here. Earlier checks do not change (without `REDIS_URL`, they behave as before).

### Done when

Run the checks in order with Redis up. Start the first instance with `REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js` and run `setup`. Start the second one with `RESET_DB= PORT=3001 GRPC_PORT=50052 REDIS_URL=redis://localhost:6380 node src/app.js`. The helper `watch` opens a WebSocket on the show `$1` for every port after the seat id `$2`, books that seat on port 3000 once all of them have their snapshot, and prints how many `seat.updated` messages each connection received for that seat in the next 2 seconds (it uses the `ws` package of your project, so run it from the project folder):

```bash
watch() { TOKEN=$TOKEN node -e '
const WebSocket = require("ws");
const [show, seat, ...ports] = process.argv.slice(1);
const counts = {}; let ready = 0;
for (const p of ports) {
  counts[p] = 0;
  const ws = new WebSocket(`ws://localhost:${p}/ws/shows/${show}`);
  ws.on("error", (e) => { console.log("error", e.message); process.exit(1); });
  ws.on("message", (m) => {
    const j = JSON.parse(m);
    if (j.type === "snapshot" && ++ready === ports.length) book();
    if (j.type === "seat.updated" && j.seatId === seat) counts[p]++;
  });
}
async function book() {
  await fetch("http://localhost:3000/v1/bookings", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + process.env.TOKEN }, body: JSON.stringify({ showId: show, seatIds: [seat] }) });
  setTimeout(() => { console.log(ports.map((p) => p + "=" + counts[p]).join(" ")); process.exit(0); }, 2000);
}' "$@"; }
```

- [ ] A booking made on 3000 reaches a WebSocket client on 3001, and the client on 3000 (the sender) gets it exactly once, not twice. Expected: `3000=1 3001=1`:

  ```bash
  watch $SHOW C1 3000 3001
  ```
- [ ] The channel is the one named in the task. A plain subscriber to `tk:events` (the check waits until Redis counts it next to the two instances) receives one message for one new booking, and it contains the seat. Expected: `1`:

  ```bash
  mkdir -p out
  node -e 'const R = require("ioredis"); const s = new R("redis://localhost:6380"); s.subscribe("tk:events"); s.on("message", (c, m) => { console.log(c, m); process.exit(0); }); setTimeout(() => process.exit(1), 8000)' > out/sub.txt & SUB=$!
  for i in $(seq 50); do [ "$(rcli PUBSUB NUMSUB tk:events | tail -1)" -ge 3 ] && break; sleep 0.2; done
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"D1\"]}"
  wait $SUB; grep -c D1 out/sub.txt
  ```
- [ ] Without Redis nothing changes. Stop both instances and start one with `RESET_DB=1 node src/app.js` (no `REDIS_URL`), run `setup`, then use `watch` on port 3000 only. Expected: `3000=1`:

  ```bash
  watch $SHOW C1 3000
  ```
