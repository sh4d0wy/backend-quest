---
title: WebSockets & Real-Time Updates
slug: websockets-real-time
category: api-design
order: 9
must: true
xp: 20
summary: Full-duplex, persistent connections for pushing data to clients, and how to scale, secure and keep them alive.
readingMinutes: 20
exercises: []
---

## TL;DR

- **HTTP is request/response**: the server can only speak when spoken to. For chat, live prices, collaborative editing, notifications and multiplayer games you need the server to **push** data the moment it exists.
- A **WebSocket** (RFC 6455) starts as an HTTP/1.1 request with `Upgrade: websocket`; after a `101 Switching Protocols` reply the same TCP connection becomes a **persistent, full-duplex, message-oriented** channel with tiny framing overhead.
- The hard part is not the protocol. It is **stateful connections at scale**: sticky routing, fan-out across servers (use [pub/sub](/chapters/pub-sub-pattern), typically Redis or a broker), heartbeats, reconnection with backoff, **backpressure** and authentication.
- Alternatives: [Server-Sent Events](/chapters/server-sent-events) (one-way server to client, plain HTTP), [long polling](/chapters/long-polling) (fallback, works everywhere), and webhooks (server to server, see [webhooks](/chapters/webhooks)).
- Rule of thumb: **use SSE if you only push; use WebSockets if the client also streams frequent messages upstream; use polling if updates are rare.**

## Why plain HTTP is not enough

Classic HTTP: the client asks, the server answers, the exchange is over. To get "live" behavior with it you have to fake it:

| Technique | How | Cost |
|-----------|-----|------|
| Short polling | Client calls `GET /updates` every N seconds | Most requests return nothing; latency up to N seconds; load grows with clients, not with events |
| [Long polling](/chapters/long-polling) | Server holds the request open until data arrives | One in-flight request per client, re-established after each message |
| [SSE](/chapters/server-sent-events) | One long-lived HTTP response streaming events | One-way only |
| **WebSocket** | Upgrade the connection to a bidirectional message channel | Stateful connection per client |

Each polling request carries full HTTP headers (often 500 to 1000 bytes of cookies and headers) to deliver a payload that may be 20 bytes. A WebSocket frame has a 2 to 14 byte header.

## How the WebSocket protocol works

### The handshake

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant S as Server
    B->>S: GET /chat HTTP/1.1, Upgrade: websocket, Connection: Upgrade, Sec-WebSocket-Key: dGhlIHNhbXBsZQ==, Sec-WebSocket-Version: 13
    S-->>B: 101 Switching Protocols, Sec-WebSocket-Accept: base64(SHA1(key + GUID))
    Note over B,S: Same TCP connection, now speaking WebSocket frames
    B->>S: text frame {"type":"join","room":"general"}
    S-->>B: text frame {"type":"history", ...}
    S-->>B: text frame {"type":"message", ...}
    B->>S: ping
    S-->>B: pong
    B->>S: close frame (code 1000)
    S-->>B: close frame (code 1000)
```
*Figure: the HTTP Upgrade handshake, then bidirectional frames until a close handshake.*

Key facts:

- The handshake is a normal HTTP request, so it goes through the normal ports (80/443) and can carry **cookies and an `Authorization` header** (from non-browser clients; the browser `WebSocket` constructor cannot set custom headers).
- `Sec-WebSocket-Accept` proves the server understood the protocol (it is not security). The key is random per connection.
- URL schemes are `ws://` and `wss://` (WebSocket over TLS). Use `wss://` always, see [HTTPS and TLS](/chapters/https-tls).
- After the upgrade there is **no request/response pairing**. Either side sends messages whenever it wants.

### Frames and message types

A message is split into one or more **frames**. Opcodes: text (UTF-8), binary, continuation, **ping**, **pong** and **close**. Client-to-server frames are **masked** with a random 4-byte key (to protect misbehaving proxies from cache-poisoning attacks); server frames are not. Ping/pong are control frames used as heartbeats. Close frames carry a status code: `1000` normal, `1001` going away, `1008` policy violation, `1009` message too big, `1011` server error.

### What WebSockets do not give you

The protocol is deliberately minimal. You must build, or choose a library for:

- **Message semantics**: just text or bytes. You define a JSON envelope such as `{type, id, payload}`.
- **Reconnection** and resuming after a drop.
- **Delivery guarantees**: TCP is reliable *while connected*, but a message sent just before a drop may be lost. There are no acks.
- **Rooms/channels, broadcast, auth, rate limits.**
- **Fallbacks**: libraries like Socket.IO add rooms, acks, automatic reconnect and HTTP long-polling fallback (note: Socket.IO is its own protocol on top, not a plain WebSocket, so clients must use Socket.IO too).

## A minimal Node.js server

Using the popular `ws` library:

```js
const http = require('node:http');
const { WebSocketServer } = require('ws');

const server = http.createServer();
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 }); // cap message size

server.on('upgrade', (req, socket, head) => {
  // Authenticate BEFORE completing the upgrade. Browsers can't set headers on WebSocket,
  // so use a cookie or a short-lived, single-use ticket in the query string.
  const user = verifyTicket(new URL(req.url, 'http://x').searchParams.get('ticket'));
  if (!user || !isAllowedOrigin(req.headers.origin)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.user = user;
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });          // heartbeat response
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return ws.close(1008, 'bad json'); }
    // validate msg against a schema here (see request validation)
    for (const client of wss.clients) {
      if (client !== ws && client.readyState === 1) client.send(JSON.stringify({ from: ws.user.id, ...msg }));
    }
  });
});

// Detect dead peers: half-open TCP connections look alive until you write.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);

server.listen(8080);
```

And a browser client with reconnect and jittered exponential backoff:

```js
function connect(attempt = 0) {
  const ws = new WebSocket(`wss://example.com/chat?ticket=${ticket}`);
  ws.onopen = () => { attempt = 0; ws.send(JSON.stringify({ type: 'resume', lastSeenId })); };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = () => {
    const delay = Math.min(30_000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2); // jitter avoids a thundering herd
    setTimeout(() => connect(attempt + 1), delay);
  };
}
```

The `resume` message with `lastSeenId` is what makes reconnects lossless: the server replays events after that ID from a buffer or store.

## Scaling WebSockets

A WebSocket server holds a **connection per client** (memory for buffers, a file descriptor, TLS state). Node.js handles tens of thousands of idle connections per process thanks to its event loop ([thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io)), but you hit three scaling problems.

### Problem 1: routing and stickiness

The upgrade request is routed by the load balancer, then the connection lives on that one server until it drops. The LB must support WebSocket upgrades and use long idle timeouts (the default 60 s of many LBs kills quiet connections; use heartbeats shorter than the timeout). If your fallback transport is HTTP long polling (Socket.IO), consecutive requests must hit the same node: **sticky sessions** ([load balancing](/chapters/load-balancing)).

### Problem 2: fan-out across servers

User A is connected to server 1; user B to server 2. A sends a chat message to B. Server 1 does not hold B's socket. You need a backplane.

```mermaid
flowchart LR
    A[User A] <-->|WS| S1[WS server 1]
    B[User B] <-->|WS| S2[WS server 2]
    C[User C] <-->|WS| S3[WS server 3]
    S1 -->|publish room:general| R[(Redis Pub/Sub or Kafka)]
    R -->|subscribe room:general| S1
    R -->|subscribe room:general| S2
    R -->|subscribe room:general| S3
    S1 -.->|persist| DB[(Database)]
```
*Figure: every WebSocket server subscribes to the channels its local clients care about; messages published by any server reach all of them.*

Typical backplanes: Redis Pub/Sub (fire-and-forget, fast, no persistence), Redis Streams, NATS, or Kafka ([message queues and Kafka](/chapters/message-queues-kafka-basics)) when you need replay. Redis Pub/Sub loses messages for subscribers that are disconnected, so pair it with a durable store and the resume mechanism above. See [Redis basics](/chapters/redis-basics).

A per-user or per-room **presence/routing map** (`user:42 -> server-7`) lets you deliver to one user without broadcasting to everyone; keep it in Redis with a TTL refreshed by heartbeats.

### Problem 3: the thundering herd on reconnect

When a server restarts or a LB drains, tens of thousands of clients reconnect in the same second, and each reconnect does auth, DB reads and resume work. Mitigations: jittered backoff on clients, connection rate limits, **graceful shutdown** that closes sockets gradually with a `1001` and a reconnect hint ([graceful shutdown](/chapters/graceful-shutdown)), and keeping the connect path cheap.

### Capacity numbers to know

A well-tuned Node process can hold on the order of 10k to 100k mostly idle connections; the limits are memory per connection (a few KB to tens of KB), file descriptors (`ulimit -n`), kernel ephemeral ports on the *LB-to-server* leg, and CPU for broadcast fan-out and JSON encoding. Broadcasting to 100k clients means 100k sends; serialize the payload once and send the same buffer to all.

## Backpressure and slow consumers

If you `ws.send()` faster than a client reads (mobile network, background tab), data piles up in the server's memory: `ws.bufferedAmount` grows. One slow client must not take down the server ([backpressure](/chapters/backpressure)). Policies:

- Check `bufferedAmount` before sending; skip, coalesce or drop **non-critical updates** (for a price ticker only the latest value matters: **conflation**).
- Disconnect clients whose buffer exceeds a threshold.
- Bound per-connection queues; never use unbounded arrays.
- Rate-limit inbound messages per connection too ([rate limiting](/chapters/rate-limiting)).

## Security

- **Authenticate during the handshake.** Browsers cannot set an `Authorization` header on `new WebSocket()`. Options: the session cookie (then you must defend against CSWSH below), a short-lived one-time **ticket** issued over an authenticated HTTP call and passed in the query string, or an auth message as the first frame (then you hold an unauthenticated socket briefly; apply a short timeout). Avoid long-lived JWTs in URLs because URLs end up in logs ([session vs JWT](/chapters/session-vs-jwt)).
- **Cross-Site WebSocket Hijacking (CSWSH).** WebSockets are not bound by the same-origin policy and browsers send cookies on the handshake. A malicious page can open a socket to your server as the logged-in victim. **Validate the `Origin` header** on upgrade and/or use tickets/CSRF tokens ([XSS and CSRF](/chapters/xss-csrf)).
- **Authorize every message**, not just the connection: a user subscribed to room X must not be able to publish into room Y ([authentication vs authorization](/chapters/authentication-vs-authorization)).
- **Validate and size-limit input** (`maxPayload`), parse defensively and never trust client-supplied sender IDs ([request validation](/chapters/request-validation-error-handling)).
- **Token expiry** on long-lived connections: re-validate periodically or force a re-auth message before expiry.
- **Use `wss://`**; some corporate proxies break plain `ws://` upgrades.

## Choosing: WebSocket vs SSE vs long polling

```mermaid
flowchart TD
    Q1{Need the server to push updates?} -->|No, updates rare| P[Short polling or plain REST]
    Q1 -->|Yes| Q2{Does the client send frequent messages upstream?}
    Q2 -->|No, one-way feed| SSE[Server-Sent Events]
    Q2 -->|Yes, chat/games/collab| WS[WebSocket]
    SSE --> Q3{Restricted proxies or very old clients?}
    WS --> Q3
    Q3 -->|Yes| LP[Long polling fallback]
```
*Figure: a practical decision tree. Most "live dashboard" and notification cases are better served by SSE.*

| | WebSocket | [SSE](/chapters/server-sent-events) | [Long polling](/chapters/long-polling) |
|--|-----------|-----|--------------|
| Direction | Both | Server to client | Server to client (client re-requests) |
| Transport | Upgraded TCP, own framing | Plain HTTP response | Plain HTTP |
| Binary | Yes | No (text only) | Yes |
| Auto-reconnect | Manual | Built in (`EventSource`) | Manual loop |
| Works through all proxies | Mostly | Yes | Yes |
| Server cost | Stateful connection | Stateful connection | Repeated requests |
| HTTP/2 multiplexing | Separate connection (RFC 8441 exists but is rarely used) | Yes | Yes |

A note on gRPC: [gRPC streaming](/chapters/grpc) gives similar bidirectional streams between services, but browsers need gRPC-Web or Connect.

## Real-world examples

- **Slack and Discord** keep a WebSocket per client for messages, typing indicators and presence. Discord's gateway is a WebSocket with heartbeats, a resume token, and sharding of guilds across gateway nodes.
- **Trading and crypto platforms** push quotes and order books over WebSockets (Binance, Coinbase), using conflation and sequence numbers so clients can detect gaps and re-snapshot.
- **Figma and Google Docs style collaboration** send operations over a persistent connection and merge them with OT or CRDTs.
- **Multiplayer games** use WebSockets (or WebRTC/UDP for lower latency) for state updates.
- **Live dashboards and notifications** frequently use SSE instead, because they only push.
- **GraphQL subscriptions** commonly run over WebSockets ([GraphQL](/chapters/graphql)).

## Trade-offs

- **Latency vs complexity.** Push is instant, but you now operate a stateful tier: connection limits, deploy draining, backplane, presence.
- **Statefulness vs horizontal scaling.** Stateless HTTP servers can be killed and replaced freely; WebSocket servers cannot without dropping users. Design for reconnects as the normal case.
- **Efficiency vs observability.** One connection is cheap per message but harder to monitor, log and rate-limit than discrete requests. Add per-message metrics and tracing IDs ([logging, metrics, tracing](/chapters/logging-metrics-tracing)).
- **Flexibility vs guarantees.** Raw WebSockets give you nothing beyond ordered bytes per connection; reliability (acks, sequence numbers, replay) is yours to build.
- **Caching and CDNs** do not help; every connection is unique. Edge platforms often need special WebSocket support.
- **Cost**: long-lived connections hold resources while idle; serverless platforms bill or limit by connection duration ([serverless](/chapters/serverless)).

## Common pitfalls

- **No heartbeats.** Half-open connections (client vanished, no FIN) stay "open" for minutes or hours. Use ping/pong with a timeout, and make sure it is shorter than any LB idle timeout.
- **Reconnect storms** with fixed delay and no jitter, taking down the server that just came back.
- **Assuming delivery.** A message sent while the connection was dying is lost. Use per-message IDs, acks for critical events and replay from the last seen ID. Persist before you push.
- **In-memory room state only.** The moment you run two servers, rooms and presence break. Plan the backplane early.
- **Skipping Origin checks** (CSWSH) or putting long-lived secrets in the URL.
- **Unbounded buffers** and no `maxPayload`: one malicious or slow client exhausts memory.
- **Blocking the event loop** in message handlers (large JSON parse, CPU work) stalls every connection on that process. Offload to workers or queues ([async processing](/chapters/async-processing-background-jobs)).
- **Using WebSockets when SSE or a poll would do**, paying the operational price for nothing.
- **Deploys that kill all connections at once.** Drain gradually.
- **Ordering assumptions across servers.** Per-connection order is guaranteed; global order across a multi-server fan-out is not, unless you use sequence numbers or a single-partition log ([message ordering](/chapters/message-ordering)).

## Interview questions

### Q: How does a WebSocket connection get established, and why does it start as HTTP?

The client sends a normal HTTP/1.1 GET with `Upgrade: websocket`, `Connection: Upgrade`, a random `Sec-WebSocket-Key` and the protocol version. If the server agrees it replies `101 Switching Protocols` with `Sec-WebSocket-Accept` (SHA-1 of the key plus a fixed GUID, base64). From then on the same TCP connection carries WebSocket frames. Starting as HTTP lets it reuse ports 80/443, pass through existing infrastructure, and carry cookies and the Origin header for auth.

### Q: Design a chat system for 1 million concurrent users. How do you scale the WebSocket tier?

Estimate: at roughly 50k connections per node, you need 20 or more nodes plus headroom. Put an L4/L7 load balancer with long idle timeouts in front. Make gateway nodes stateless apart from their sockets; keep routing info (`user -> node`) in Redis with TTLs. Messages go to a durable store/log first (Kafka or a database), then are fanned out to the nodes holding recipients via pub/sub; offline users get push notifications and fetch history over REST on return. Clients reconnect with jittered backoff and send the last seen message ID for replay. Add per-connection rate limits, backpressure and graceful draining on deploys. Shard rooms or users across node groups if one room is huge (a million-subscriber channel needs a tree of relays or a pull model, see [fan-out push vs pull](/chapters/fan-out-push-vs-pull)).

### Q: WebSocket vs SSE: how do you choose?

If data only flows server to client (notifications, dashboards, logs, progress, AI token streaming) SSE is simpler: plain HTTP, built-in reconnect and `Last-Event-ID`, works with HTTP/2 and most proxies. If the client sends frequent messages upstream, or you need binary data, WebSocket fits. For occasional client actions with a server feed, SSE plus normal POST requests is often the better design.

### Q: How do you detect that a client is gone?

TCP does not tell you promptly when a peer disappears (power loss, NAT timeout, mobile network change); you may only learn when a write fails, which can take minutes. Use application-level or protocol ping/pong on an interval (for example 25 to 30 s), mark a connection dead when no pong arrives within a timeout, and terminate it. The heartbeat also keeps NATs and load balancers from expiring idle flows.

### Q: Two users are on different servers. How does a message get from one to the other?

Servers subscribe to a shared pub/sub backplane (Redis, NATS, Kafka) for the rooms or users that have local connections. The server that receives a message publishes it; every server with interested subscribers gets it and writes to its local sockets. For targeted delivery keep a presence map from user to server. Because Redis Pub/Sub is at-most-once, persist messages separately and let clients resume from a cursor.

### Q: What is Cross-Site WebSocket Hijacking and how do you prevent it?

Browsers attach cookies to the WebSocket handshake and the same-origin policy does not block cross-origin WebSocket connections. If you authenticate by cookie alone, a malicious site can open a socket as the victim and read or send messages. Prevent it by checking the `Origin` header against an allowlist during the upgrade, using a one-time ticket or CSRF token in the handshake, and not relying solely on ambient cookies.

### Q: How do you handle a slow client on a WebSocket?

Monitor the socket's buffered bytes. If the client falls behind, either drop or conflate non-critical updates (keep only the latest price), pause the producer for that connection, or disconnect it past a threshold so it reconnects and resyncs from a snapshot. Never let per-connection queues grow without bound, or one bad connection can cause out-of-memory crashes for everyone.

### Q: Can WebSockets guarantee message delivery and ordering?

Ordering within one connection: yes (TCP plus frame order). Delivery: only while connected. A message in flight when the connection drops is lost, and the sender gets no ack. For reliability add message IDs and sequence numbers, application acks for important messages, server-side buffering or a durable log, and a resume protocol so reconnecting clients request what they missed. This yields at-least-once delivery, so clients should dedupe by ID ([idempotency](/chapters/idempotency)).

### Q: How do you deploy new versions of a WebSocket service without a disaster?

Rolling restart with draining: stop accepting new connections on a node, send a close frame (`1001`) or a "reconnect in X ms with jitter" hint, wait for clients to move, then terminate. Limit how many nodes drain at once and keep the reconnect path cheap so the surviving nodes are not overwhelmed. Versioned message envelopes keep old clients working during rollout ([API versioning](/chapters/api-versioning)).

## Further reading

- RFC 6455, *The WebSocket Protocol* (sections on opening handshake, framing, close codes).
- MDN, "WebSockets API" and "Writing WebSocket servers".
- `ws` library documentation (github.com/websockets/ws), particularly the heartbeat and `maxPayload` notes.
- Socket.IO documentation: "How it works" and "Using multiple nodes".
- OWASP, "Testing WebSockets" and the Cross-Site WebSocket Hijacking article.
- Discord engineering blog posts on scaling real-time infrastructure.
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 11 (event streams and fan-out).

## Hands-on practice

You will build a small chat room over WebSockets with heartbeats and a slow-consumer guard, and see the client reconnect. This exercises the connection lifecycle, broadcast fan-out and backpressure.

### Setup

```bash
mkdir ws-lab && cd ws-lab && npm init -y
npm i ws
```

Node.js 24 includes a global `WebSocket` client, so the browser-style API works in test scripts.

### Steps

1. Create a `WebSocketServer` from `ws` on port 8080 that tracks sockets in a `Set` and broadcasts every received text message (JSON `{ user, text }`) to all open sockets.
2. Add a heartbeat: every 10 seconds call `ws.ping()` and mark each socket `isAlive = false`; on `pong` set it true; terminate sockets that did not answer by the next round.
3. Write `client.js` using the global `WebSocket` that sends a message on connect and prints what it receives, and reconnects with exponential backoff and jitter when closed.
4. Reject connections with a missing or wrong `?token=` query by closing with code `1008` during the upgrade check (`verifyClient` or by handling the `upgrade` event).
5. Add backpressure: before sending to a socket, skip it and log if `ws.bufferedAmount` is above 1 MB, then simulate a slow client with a paused socket and send big messages.
6. Run 3 clients in separate terminals, kill the server, restart it, and watch them reconnect.

### Done when

- [ ] A message from one client appears in all others within milliseconds.
- [ ] A client that disappears without closing (simulate with `kill -STOP`) is terminated by the heartbeat within about 20 seconds.
- [ ] A connection without the token is refused.
- [ ] Clients reconnect after a server restart without a thundering-herd burst (delays differ).

### Stretch

- Scale to two server processes and show that rooms break; then fix it with Redis pub/sub (`docker run -d -p 6379:6379 redis:7`).
- Add a max message size and a per-connection rate limit; close offenders with code `1009` or `1008`.
