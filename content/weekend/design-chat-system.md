---
question: "A customer and the box office chat about a booking, and the two sit on different servers. How does a message reach the other server, what do you store, and what does a client that lost its connection for a minute get when it comes back? Why can you not rely on a connection staying open?"
---

You will add a chat per booking that works across servers, and write the design behind it. Read [Design WhatsApp / Chat System](/chapters/design-chat-system) first. Needs `pub-sub-pattern` and `websockets-real-time`. It is a stretch task.

### What to build

**1. The slice.** A new migration `chat_messages` with `chat_messages(id bigserial primary key, booking_id, user_id, body, created_at)`, and a WebSocket at `/ws/chat/{bookingId}` (a new base path).

- Who may connect: the owner of the booking and an admin. A browser cannot set headers on a WebSocket, so the access token comes as `?token=<jwt>`. Refuse the upgrade before it happens: `401` without a valid token, `403` for another customer, `404` for a booking that does not exist. Write in your document why a token in a URL is a compromise (logs, history) and what you would do about it.
- A client sends `{"body": "text"}`. The server stores the message first, then delivers `{"id", "userId", "body", "createdAt"}` to every connection on that booking, the sender included. An empty body or one over 1000 characters is answered on that connection only with `{"error": "invalid"}`, nothing is stored and the connection stays open.
- With `REDIS_URL` set, a message is published on the Redis channel `tk:chat` after it is stored and delivered to local connections only when it comes back from the subscription, as in `pub-sub-pattern`, so a client on another instance gets it too. Without Redis it is delivered locally, as before.
- `?after=<id>` on connect replays every stored message of that booking with a larger `id`, oldest first, before any live message. Without `after`, nothing is replayed. The ids are the ordering: a client remembers the last `id` it saw.

**2. The document** `docs/design/chat-system.md` with the headings of `system-design-interview-framework`. Numbers: 10 million users online, one connection each, how many servers at 50,000 connections per server, how much memory at 10 KB per connection, how many messages per second at 40 messages per user per day, and how many bytes of messages in a year. Cover delivery guarantees (at least once, and how the client de-duplicates by `id`), ordering inside one conversation, presence and what you do when the server holding the connection dies.

Needs: container `ticketing-redis`, fresh start `JWT_SECRET_FILE=out/secrets/jwt_secret REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js`. In another terminal, run `JWT_SECRET_FILE=out/secrets/jwt_secret REDIS_URL=redis://localhost:6380 RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`. Both use the key file of the scaling task, so a token works on both. RESET_DB resets what it reset before. Earlier checks do not change.

### Done when

Create `scripts/chat.js` with the code below. It is a fixture (a tiny client on Node 24's built-in `WebSocket`), copy it as it is. It prints `open`, then one line `<userId>: <body>` per message, and exits after `--expect` messages (default `1` when `--say` is given, else `0`).

```js
// usage: node scripts/chat.js <ws-url> [--say <text>] [--expect <n>]
const [url, ...rest] = process.argv.slice(2);
const opt = (name) => { const i = rest.indexOf(name); return i < 0 ? null : rest[i + 1]; };
const say = opt('--say');
const expect = Number(opt('--expect') ?? (say !== null ? 1 : 0));
let got = 0;
const ws = new WebSocket(url);
ws.onopen = () => { console.log('open'); if (say !== null) ws.send(JSON.stringify({ body: say })); if (!expect) ws.close(); };
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  console.log(m.error ? `error: ${m.error}` : `${m.userId}: ${m.body}`);
  if (++got >= expect) ws.close();
};
ws.onclose = () => process.exit(0);
ws.onerror = () => { console.log('failed'); process.exit(1); };
setTimeout(() => { console.log('timeout'); process.exit(1); }, 10000);
```

Run `setup` first. Then make a booking of alice and prepare the helpers:

```bash
B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C1\"]}" | field id)
AT=$(login alice); BT=$(login bob); XT=$(login admin)
up() { curl -s -m 1 -o /dev/null -w '%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$1"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
```

- [ ] Only the booking's owner and an admin may join. Expected: `401 403 404 101 101`:

  ```bash
  up "localhost:3000/ws/chat/$B"
  up "localhost:3000/ws/chat/$B?token=$BT"
  up "localhost:3000/ws/chat/nope?token=$AT"
  up "localhost:3000/ws/chat/$B?token=$AT"
  up "localhost:3000/ws/chat/$B?token=$XT"
  ```
- [ ] A message sent on instance 3000 reaches an admin listening on instance 3001, and is stored. Expected: `alice: hello`, `alice: hello`, `1`:

  ```bash
  node scripts/chat.js "ws://localhost:3001/ws/chat/$B?token=$XT" --expect 1 > out/listener.txt &
  waitfor "grep -q open out/listener.txt"
  node scripts/chat.js "ws://localhost:3000/ws/chat/$B?token=$AT" --say hello | tail -1
  waitfor "grep -q hello out/listener.txt"; tail -1 out/listener.txt
  sql "SELECT count(*) FROM chat_messages WHERE booking_id='$B'"
  ```
  The sender gets its own message back (line 1), the listener on the other instance gets a copy (line 2), and the table holds one row (line 3).
- [ ] A reconnect with `?after=` replays exactly what was missed, in order. An empty body is refused on that connection and not stored. Expected: `alice: m2`, `alice: m3`, `error: invalid`, `4` (every row of the booking: hello, m1, m2, m3):

  ```bash
  for M in m1 m2 m3; do node scripts/chat.js "ws://localhost:3000/ws/chat/$B?token=$AT" --say $M >/dev/null; done
  FIRST=$(sql "SELECT id FROM chat_messages WHERE booking_id='$B' AND body='m1'")
  node scripts/chat.js "ws://localhost:3001/ws/chat/$B?token=$AT&after=$FIRST" --expect 2 | tail -2
  node scripts/chat.js "ws://localhost:3000/ws/chat/$B?token=$AT" --say "" | tail -1
  sql "SELECT count(*) FROM chat_messages WHERE booking_id='$B'"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/chat-system.md --mention "at least once",order,presence,"pub/sub"
  ```
