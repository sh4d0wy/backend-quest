---
title: Server-Sent Events (SSE)
slug: server-sent-events
category: api-design
order: 10
must: false
xp: 10
summary: One-way server-to-client streaming over a plain HTTP response, with built-in reconnection and resume.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Server-Sent Events** let a server push a stream of text events to a browser over a single, long-lived HTTP response with `Content-Type: text/event-stream`.
- It is **one-way** (server to client). The client sends normal requests when it needs to talk back.
- The browser API, `EventSource`, gives you **automatic reconnection**, event IDs and resuming through the `Last-Event-ID` header for free.
- It is plain HTTP: it works with existing auth, proxies, and HTTP/2 multiplexing, and is far simpler to operate than [WebSockets](/chapters/websockets-real-time) when you only push.
- Best for notifications, live dashboards, progress bars, log tailing and streaming LLM tokens. Limits: text only, no custom headers in `EventSource`, and a per-domain connection cap on HTTP/1.1.

## The wire format

An SSE response is just text, in UTF-8, with events separated by a blank line:

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive

retry: 5000

id: 101
event: order.updated
data: {"orderId":"o-42","status":"PAID"}

: this line is a comment, often used as a keep-alive heartbeat

id: 102
data: line one of a multi-line payload
data: line two

```

Fields:

| Field | Meaning |
|-------|---------|
| `data:` | The payload. Multiple `data:` lines are joined with `\n`. Usually a JSON string. |
| `event:` | Optional event name. Without it the browser fires the generic `message` event. |
| `id:` | Optional event ID. The browser remembers the last one and sends it back on reconnect. |
| `retry:` | Milliseconds the client should wait before reconnecting. |
| `:` comment | Ignored by the client; used for heartbeats so proxies do not close an idle connection. |

An event is dispatched when the parser sees a blank line. A reply that never ends is the point: the server keeps the response open and writes events as they happen.

## How it works end to end

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (EventSource)
    participant S as Server
    B->>S: GET /events (Accept: text/event-stream)
    S-->>B: 200 OK, Content-Type: text/event-stream
    S-->>B: id: 1, data: first
    S-->>B: id: 2, data: second
    Note over B,S: Connection drops (network, deploy, proxy timeout)
    B->>B: wait retry ms (default about 3 s)
    B->>S: GET /events with Last-Event-ID: 2
    S->>S: look up events after id 2
    S-->>B: id: 3, data: missed event
    S-->>B: id: 4, data: new event
```
*Figure: automatic reconnect with `Last-Event-ID` lets the server replay events the client missed.*

The browser side is tiny:

```js
const es = new EventSource('/events', { withCredentials: true }); // sends cookies cross-origin if CORS allows

es.onmessage = (e) => console.log('default event', e.data, e.lastEventId);
es.addEventListener('order.updated', (e) => render(JSON.parse(e.data)));
es.onerror = () => { /* the browser retries by itself; readyState is CONNECTING (0) while it does */ };

// es.close() stops it for good (the browser will not reconnect after close)
```

## A Node.js server

```js
const http = require('node:http');

const clients = new Set();
let nextId = 1;
const history = [];                         // ring buffer for replay; use Redis Streams or a DB in production

http.createServer((req, res) => {
  if (req.url !== '/events') { res.writeHead(404).end(); return; }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',              // tell nginx not to buffer this response
  });
  res.write('retry: 3000\n\n');

  const last = Number(req.headers['last-event-id'] ?? 0);
  for (const ev of history) if (ev.id > last) res.write(format(ev));   // replay what was missed

  clients.add(res);
  const hb = setInterval(() => res.write(': ping\n\n'), 25_000);       // keep proxies from timing out
  req.on('close', () => { clearInterval(hb); clients.delete(res); });  // always clean up
}).listen(3000);

function format(ev) {
  return `id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`;
}

function publish(type, data) {
  const ev = { id: nextId++, type, data };
  history.push(ev); if (history.length > 1000) history.shift();
  for (const res of clients) res.write(format(ev));                    // check res.write() return value for backpressure
}
```

Two details matter in practice. First, **do not let a proxy buffer** the response, or events arrive in bursts (set `X-Accel-Buffering: no` for nginx, disable response compression buffering). Second, handle `req.on('close')` so you stop writing to dead sockets and do not leak intervals or memory.

## Scaling and architecture

Like WebSockets, every SSE client is an open connection, so the same issues appear in lighter form: a connection per client on one node, and events that originate elsewhere.

```mermaid
flowchart LR
    W[Worker / API that creates events] -->|publish| R[(Redis Pub/Sub or Streams, Kafka)]
    R --> N1[SSE node 1]
    R --> N2[SSE node 2]
    N1 -->|text/event-stream| C1[Client A]
    N1 -->|text/event-stream| C2[Client B]
    N2 -->|text/event-stream| C3[Client C]
```
*Figure: producers publish to a shared backplane, and each SSE node forwards events to its connected clients.*

- **Fan-out**: use pub/sub ([pub/sub pattern](/chapters/pub-sub-pattern), [Redis basics](/chapters/redis-basics)). For replay, keep events in a stream with IDs that you can use as `Last-Event-ID`.
- **No sticky sessions needed**, because reconnecting to any node works if replay comes from shared storage. This is a real advantage over [long polling](/chapters/long-polling) and Socket.IO fallbacks.
- **Load balancer timeouts**: idle connections are closed (often at 60 s); send a comment heartbeat every 15 to 30 s.
- **Graceful deploys**: close connections with a `retry:` hint and let the browser reconnect to another node ([graceful shutdown](/chapters/graceful-shutdown)). Add jitter to avoid a reconnect storm.
- **HTTP/2**: many SSE streams share one TCP connection, eliminating the browser's limit of about 6 concurrent HTTP/1.1 connections per origin (which can break pages with several tabs open on HTTP/1.1).
- **Authentication**: `EventSource` cannot set custom headers. Use cookies (mind CSRF and `withCredentials`), a short-lived token in the query string, or use `fetch()` with a streaming reader (or a library like `@microsoft/fetch-event-source`) which supports headers and POST bodies. See [session vs JWT](/chapters/session-vs-jwt).

## SSE in the age of LLMs

Streaming a model's output token by token is the most visible modern use. APIs like OpenAI's and Anthropic's stream completions as SSE (`data: {...}` lines, ending with a sentinel event). Because the request there is a `POST` with an auth header, clients use `fetch` with `response.body.getReader()` and parse the `text/event-stream` format by hand or via a library, instead of `EventSource`.

```js
const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  // value may contain partial events: buffer until you see a blank line
}
```

## SSE vs WebSocket vs long polling

| | SSE | [WebSocket](/chapters/websockets-real-time) | [Long polling](/chapters/long-polling) |
|--|-----|-----------|--------------|
| Direction | Server to client | Both | Server to client |
| Protocol | HTTP, `text/event-stream` | Upgraded, own framing | HTTP, repeated |
| Data | UTF-8 text | Text or binary | Anything |
| Reconnect and resume | Built in, `Last-Event-ID` | Manual | Manual |
| Custom headers in browser API | No (`EventSource`) | No | Yes (`fetch`) |
| Proxy and firewall friendliness | High | Medium | Highest |
| Binary data | No (base64 it) | Yes | Yes |

Pick SSE when the client mostly listens. Pick WebSocket when the client sends a steady stream of messages or you need binary.

## Real-world examples

- **LLM APIs** (OpenAI, Anthropic and others) stream tokens as SSE.
- **GitHub, Twitter/X and Mastodon** style streaming timelines and event feeds; Mastodon exposes a streaming API over SSE.
- **CI/CD dashboards** stream build logs to the browser.
- **Stock tickers and sports scores** where clients only receive updates.
- **Progress reporting** for long-running jobs ([async processing](/chapters/async-processing-background-jobs)): the client starts a job via POST, then subscribes to `/jobs/123/events` for progress.
- **Hot reload dev servers** often use SSE to tell the browser to refresh.

## Trade-offs

- **Simplicity**: it is HTTP, so existing middleware (auth, logging, CORS, compression) mostly works. You lose the ability to send frequent messages upstream on the same channel.
- **Text only**: binary needs base64 (about 33 percent overhead) or a different transport.
- **Connection cost**: each client holds a socket and some memory for the whole session, the same as WebSockets. Thousands per node are fine; millions need a tiered design.
- **Delivery**: at-least-once with replay if you implement IDs and a buffer, otherwise at-most-once. The protocol itself has no acks.
- **Browser limits**: about six connections per origin on HTTP/1.1. Use HTTP/2, or share one stream across tabs with a `SharedWorker` or `BroadcastChannel`.
- **Mobile**: radios stay awake for open connections, which costs battery; background tabs may be throttled and connections killed. Push notifications are the right tool for backgrounded apps.

## Common pitfalls

- **Proxy buffering and compression** make events appear late or in chunks. Disable buffering for the route and flush after writes.
- **No heartbeat**, so intermediaries close idle connections and users silently stop receiving updates.
- **Forgetting cleanup** of intervals and subscriptions on `close`, leaking memory per disconnected client.
- **Not emitting `id:`** (so reconnects cannot resume) or emitting IDs that are not ordered or not tied to a durable store.
- **Replaying unbounded history.** Cap replay and fall back to "refetch full state" when the `Last-Event-ID` is too old.
- **Authenticating once** and never re-validating: a revoked token keeps streaming for hours. Close streams at token expiry.
- **Putting secrets in the query string**, where they end up in access logs. Use short-lived single-use tokens.
- **Compression with `gzip` middleware** that buffers until the buffer fills.
- **Treating `EventSource.onerror` as fatal.** It fires for temporary drops too; the browser retries. Only a `close()` or a non-200/wrong content type (the browser then gives up) stops it.

## Interview questions

### Q: What is SSE and how does the browser handle disconnections?

SSE is a one-way server-to-client stream over a long-lived HTTP response of type `text/event-stream`. `EventSource` parses events and, if the connection drops, automatically reconnects after the `retry` delay (default a few seconds), sending the last seen event ID in a `Last-Event-ID` request header. The server can use that ID to replay missed events, giving at-least-once delivery.

### Q: When would you choose SSE over WebSockets?

When data flows only from server to client: notifications, dashboards, progress, log streams, LLM output. SSE is simpler to run (plain HTTP, normal auth and load balancing, built-in reconnect and resume, multiplexed on HTTP/2). Choose WebSockets for bidirectional low-latency traffic like chat or games, or binary payloads.

### Q: How do you authenticate an `EventSource` connection, given it cannot set an `Authorization` header?

Use a cookie (same-site, with CSRF consideration), or exchange credentials for a short-lived one-time token over a normal authenticated request and pass it in the query string. Or skip `EventSource` and use `fetch` with a streaming body reader (or `fetch-event-source`), which can send headers and even POST bodies. Close the stream when credentials expire.

### Q: How do you scale SSE to many servers?

Each node keeps the set of local connections and subscribes to a shared channel (Redis Pub/Sub, NATS, Kafka). Producers publish once; every node forwards to its subscribers. For resume, persist events with monotonically increasing IDs in a stream or table, so any node can serve `Last-Event-ID` replay. This makes sticky sessions unnecessary.

### Q: Why might SSE events arrive in bursts instead of immediately?

A proxy or server is buffering the response. Typical causes: nginx `proxy_buffering` on, gzip middleware, or the app framework not flushing. Fix by disabling buffering for that route (`X-Accel-Buffering: no`), avoiding compression or using one that flushes, and sending periodic heartbeat comments.

### Q: What limits the number of SSE connections from one browser?

On HTTP/1.1 browsers allow roughly six concurrent connections per origin, and each SSE stream occupies one for its lifetime, so several tabs can starve normal requests. HTTP/2 multiplexes streams over a single connection (default limit of about 100 concurrent streams), which removes the problem in practice.

### Q: How would you stream an LLM response to a web page?

The server calls the model with streaming enabled and writes each token chunk as an SSE `data:` event, ending with a final event. The browser uses `fetch` with a stream reader (since the call is a POST with auth), buffers until blank-line boundaries and appends text to the UI. Handle cancellation with `AbortController`, propagate client disconnects upstream to stop generation and waste, and heartbeat during long pauses.

## Further reading

- WHATWG HTML Living Standard, section "Server-sent events".
- MDN, "Using server-sent events" and the `EventSource` API reference.
- RFC 9110 on HTTP semantics and streaming responses; RFC 9113 for HTTP/2 stream limits.
- nginx documentation on `proxy_buffering` and `X-Accel-Buffering`.
- Documentation of any streaming LLM API (its "streaming" guide) for production SSE usage.

## Hands-on practice

You will build an SSE endpoint that streams events, survives reconnects with `Last-Event-ID`, and keeps connections alive with heartbeats. This exercises the wire format and resume semantics.

### Setup

```bash
mkdir sse-lab && cd sse-lab && npm init -y
```

Use `node:http`, `fetch` and `curl`.

### Steps

1. Keep an in-memory log of events with incrementing ids and an `EventEmitter`.
2. Implement `GET /stream`: send headers `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, and flush them immediately with `res.flushHeaders()`.
3. Format each event as `id: N\nevent: tick\ndata: {...}\n\n` and write it when the emitter fires.
4. Read the `Last-Event-ID` request header and replay every event with a larger id before switching to live.
5. Send a comment line `: ping\n\n` every 15 seconds, and clean up the interval and listener on `req.on("close")`.
6. Test with `curl -N localhost:3000/stream`, then `curl -N -H "Last-Event-ID: 3" localhost:3000/stream`. Write a second small `fetch` client that reads `res.body` with a `TextDecoder` and parses events.
7. Add a `retry: 2000` field once at the start and observe it in the output.

### Done when

- [ ] `curl -N` shows events as soon as you POST them to `/events`.
- [ ] Reconnecting with `Last-Event-ID: 3` replays events 4 onward, with no duplicates and no gaps.
- [ ] Closing the client removes its listener (verify the count).
- [ ] Multi-line `data` is sent as multiple `data:` lines and reassembled by your parser.

### Stretch

- Put nginx in front with `docker run` and reproduce the buffering problem, then fix it with `X-Accel-Buffering: no`.
- Stream a fake LLM response token by token and cancel it when the client disconnects.
