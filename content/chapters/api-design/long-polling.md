---
title: Long Polling
slug: long-polling
category: api-design
order: 11
must: false
xp: 10
summary: Simulate server push over plain HTTP by holding each request open until there is data or a timeout.
readingMinutes: 11
exercises: []
---

## TL;DR

- **Short polling**: the client asks "anything new?" every N seconds. Simple, but wasteful and laggy.
- **Long polling**: the client asks, and the **server holds the request open** until an event happens or a timeout (typically 20 to 60 seconds) expires, then answers. The client immediately sends the next request.
- It uses only ordinary HTTP, so it works through every proxy, firewall and ancient client. That is its one big advantage; it is the universal fallback behind libraries such as Socket.IO.
- Costs: one open request per client, repeated header overhead, a gap between responses where events can be missed (so you need **cursors**), and awkward ordering and retry semantics.
- Prefer [SSE](/chapters/server-sent-events) for one-way push and [WebSockets](/chapters/websockets-real-time) for two-way. Use long polling when you cannot use either, or for low-rate, simple update feeds.

## From short polling to long polling

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant S as Server
    rect rgb(245,245,245)
    Note over C,S: Short polling
    C->>S: GET /updates
    S-->>C: 200 [] (nothing)
    C->>S: GET /updates (after 5 s)
    S-->>C: 200 [] (nothing)
    C->>S: GET /updates (after 5 s)
    S-->>C: 200 [event] (up to 5 s late)
    end
    rect rgb(235,245,255)
    Note over C,S: Long polling
    C->>S: GET /updates?since=7
    Note over S: holds the request open, waiting
    S-->>C: 200 [event 8] (as soon as it exists)
    C->>S: GET /updates?since=8
    Note over S: holds again, up to 30 s
    S-->>C: 204 No Content (timeout)
    C->>S: GET /updates?since=8
    end
```
*Figure: short polling wastes requests and adds latency up to the interval; long polling delivers as soon as data exists.*

| | Short polling | Long polling |
|--|--------------|--------------|
| Latency | Up to the poll interval | Near real time |
| Requests when idle | One per interval per client | One per timeout period (e.g. every 30 s) |
| Server load | Many cheap requests, each hitting the app/DB | Fewer requests, but many parked connections |
| Complexity | Trivial | Moderate (cursors, timeouts, wake-ups) |

Short polling is perfectly fine when updates are rare and a few seconds of delay is acceptable (a job status page checked every 3 seconds, with backoff). Do not over-engineer.

## How long polling works

1. The client sends `GET /events?cursor=<last id>`.
2. The server checks for events newer than the cursor. If any exist, respond immediately.
3. Otherwise **park** the request: keep the connection open, subscribe to new events for that user or topic, and set a timer (shorter than any proxy timeout, say 25 to 30 s).
4. When an event arrives, respond with it and the new cursor. If the timer fires first, respond `204` (or `200` with an empty list).
5. The client processes the response and **immediately** issues the next request, with the new cursor.

The cursor is the crux. Between the response and the next request there is a short window where the client is not connected. Events produced in that window would be lost if the server only pushed to currently-waiting requests. Because the next request carries `cursor=N`, the server answers it instantly from stored events newer than N. So event storage (a log, a table, Redis Stream) with monotonically increasing IDs is part of the design. This is the same idea as `Last-Event-ID` in SSE.

## Node.js implementation

```js
const http = require('node:http');
const { EventEmitter } = require('node:events');

const bus = new EventEmitter();
bus.setMaxListeners(0);
const log = [];                      // [{id, data}]; use Redis Streams / DB in production
let seq = 0;

function publish(data) {
  const ev = { id: ++seq, data };
  log.push(ev);
  bus.emit('event', ev);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/events') return res.writeHead(404).end();
  const cursor = Number(url.searchParams.get('cursor') ?? 0);

  const pending = log.filter((e) => e.id > cursor);
  if (pending.length) return send(res, pending);          // data already waiting: answer right away

  const onEvent = () => finish(log.filter((e) => e.id > cursor));
  const timer = setTimeout(() => finish([]), 25_000);     // below typical 30 to 60 s proxy idle timeouts
  let done = false;

  function finish(events) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    bus.off('event', onEvent);
    send(res, events);
  }

  bus.on('event', onEvent);
  req.on('close', () => { done = true; clearTimeout(timer); bus.off('event', onEvent); }); // client left
}).listen(3000);

function send(res, events) {
  if (res.writableEnded) return;
  if (!events.length) return res.writeHead(204).end();
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ cursor: events.at(-1).id, events }));
}
```

The client loop:

```js
async function poll(cursor = 0) {
  let failures = 0;
  for (;;) {
    try {
      const res = await fetch(`/events?cursor=${cursor}`, { signal: AbortSignal.timeout(35_000) });
      if (res.status === 200) {
        const body = await res.json();
        body.events.forEach(handle);
        cursor = body.cursor;
      }
      failures = 0;                                       // 204: just loop again
    } catch {
      const delay = Math.min(30_000, 1000 * 2 ** failures++) * (0.5 + Math.random() / 2);
      await new Promise((r) => setTimeout(r, delay));     // backoff with jitter, never a tight loop
    }
  }
}
```

The client timeout must be longer than the server hold time, or the client aborts requests that would have succeeded.

## Scaling

```mermaid
flowchart LR
    P[Event producers] -->|publish| B[(Redis Pub/Sub or Streams)]
    B -->|wake waiting requests| N1[Poll node 1]
    B --> N2[Poll node 2]
    C1[Client 1] -->|GET /events?cursor=| LB[Load balancer]
    C2[Client 2] -->|GET /events?cursor=| LB
    LB --> N1
    LB --> N2
    N1 -.->|read events after cursor| E[(Event store)]
    N2 -.-> E
```
*Figure: any node can answer any poll because the cursor and event store hold the state. The backplane only wakes waiting requests.*

- **Parked requests are cheap in Node.js** (an open socket and a closure), but each holds a connection slot at the proxy and server. Tune file descriptor limits and proxy connection caps ([thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io)).
- **Thread-per-request stacks** (classic servlet containers, blocking workers) suffer: a parked request occupies a thread. Use async I/O or a dedicated push tier.
- **Stateless design**: keep cursors in the request, events in shared storage, and wake-ups via pub/sub ([pub/sub pattern](/chapters/pub-sub-pattern)). Any node can serve any client, so no sticky sessions are needed, unlike Socket.IO's polling transport, which requires them for its session state.
- **Timeouts**: hold shorter than the load balancer's idle timeout (often 60 s; AWS ALB default is 60 s). Return `204` on timeout and re-poll.
- **Thundering herd**: if one event wakes 100k parked requests which all re-poll at once, the event store gets hammered. Add jitter, batch wake-ups, and make "new events after cursor" a cheap indexed read.
- **Per-client rate limits** still apply, as a misbehaving client with a zero timeout turns into a tight polling loop ([rate limiting](/chapters/rate-limiting)).

## Delivery semantics and ordering

- **At-least-once** is natural: if the response is lost, the client re-polls with the old cursor and gets the events again. Clients should dedupe by event ID ([idempotency](/chapters/idempotency)).
- **Ordering** holds per cursor if IDs are monotonic. Parallel pollers for the same user (two tabs) each track their own cursor.
- **Multiple event types**: either one cursor over a single log with filtering, or per-topic cursors.
- **Acks**: you can treat the next request's cursor as an implicit ack and delete events older than all cursors, or keep a retention window and let cursors expire (return `410 Gone` or a "full resync required" signal if the cursor is too old).

## When long polling still makes sense

- Corporate networks and proxies that block WebSocket upgrades or buffer streaming responses.
- Very old clients, or environments where only plain request/response is available.
- Low-frequency events (a few per minute per client), where a persistent connection offers little.
- Fallback transport inside a real-time library.
- Webhook-like integrations where the consumer cannot expose an inbound endpoint ([webhooks](/chapters/webhooks)); the consumer long-polls the provider instead. Slack's older RTM alternatives, Telegram's `getUpdates`, and many device-management APIs work this way.

## Real-world examples

- **Telegram Bot API `getUpdates`** with a `timeout` parameter is long polling with an `offset` cursor; the alternative is a webhook.
- **Early Facebook chat, Gmail and Comet-style apps** used long polling (the "Comet" technique) before WebSockets were widespread.
- **Socket.IO / Engine.IO** begins with HTTP long polling and upgrades to WebSocket when possible.
- **Amazon SQS** `ReceiveMessage` with `WaitTimeSeconds` (up to 20 s) is long polling against a queue: it reduces empty responses and cost compared with short polling ([message queues](/chapters/message-queues-kafka-basics)).
- **Kubernetes watches** historically used long-lived HTTP requests streaming change events with a `resourceVersion` cursor.

## Trade-offs

- **Compatibility vs efficiency**: works everywhere, but each message costs a fresh request with headers, authentication and routing; one full round trip per batch.
- **Latency**: near real time, but with a gap while the client re-requests; events during the gap must be served from storage.
- **Server resources**: many parked requests; fewer than short polling's total request count at low event rates, but a worse request rate if events are very frequent (one request per event, per client).
- **Complexity**: cursors, retention, timeouts and wake-ups are more work than short polling, and in the end often more than SSE, which gives you reconnect and cursor semantics built in.
- **Observability**: requests that normally last 25 s distort latency dashboards. Tag them and exclude from p99 ([latency percentiles](/chapters/latency-percentiles)).

## Common pitfalls

- **Missing cursor**, so events produced between polls are lost.
- **Server hold longer than proxy or client timeout.** The proxy returns 504 and clients see errors on healthy idle connections.
- **Tight loops on error.** A server outage with clients immediately re-polling creates a self-inflicted DDoS. Always use backoff with jitter.
- **Not detecting client disconnects**, leaving listeners attached; memory leaks and `MaxListenersExceededWarning` in Node.
- **Race between check and subscribe.** If you check for pending events and then subscribe, an event can arrive in between. Subscribe first, then check, or re-check after subscribing.
- **Unbounded event log**, or replay of enormous backlogs on first connect. Cap it and send a resync signal instead.
- **Browser connection limits** (six per origin on HTTP/1.1): a long poll per tab starves other requests.
- **Caching of poll responses** by an intermediary. Send `Cache-Control: no-store`.
- **Sticky-session dependence** that quietly breaks when you scale out.

## Interview questions

### Q: What is the difference between short polling and long polling?

In short polling the server answers immediately, empty or not, and the client repeats on a timer, wasting requests and adding latency up to the interval. In long polling the server delays its response until data is available or a timeout passes, so delivery is nearly immediate and idle requests are fewer; the client re-issues the request as soon as it gets a response.

### Q: How do you guarantee a long-polling client does not miss events between two requests?

Use a monotonically increasing cursor (event ID or offset). The client sends the last cursor it processed; the server returns events after it from durable storage, or parks the request if there are none. Because events are stored rather than only pushed to waiting connections, the gap between requests is harmless. If the cursor is older than the retention window, return a resync signal.

### Q: When would you pick long polling over WebSockets or SSE?

When intermediaries or clients do not support upgrades or streaming responses, for a compatibility fallback, when events are infrequent, or when the consumer can only make outbound HTTP calls (for example, a firewalled agent that cannot accept webhooks). Otherwise SSE or WebSockets are more efficient and simpler.

### Q: What timeout should the server use when holding the request?

Shorter than every idle timeout on the path (load balancer, reverse proxy, client), commonly 20 to 30 seconds with 60-second defaults on the proxies. The client timeout should be a bit longer than the server hold time. On expiry the server returns 204 and the client re-polls with the same cursor.

### Q: What is a race condition in a naive long-polling handler?

Handler checks the store for new events (none), then subscribes to notifications. An event published between those two steps is never seen by this request, so it waits until timeout. Fix: subscribe first and then check, or check again after subscribing, and always use the cursor so the next poll picks it up.

### Q: How does SQS long polling reduce cost?

`ReceiveMessage` with `WaitTimeSeconds` up to 20 holds the call until a message arrives or time runs out, instead of returning empty immediately. Fewer empty responses means fewer billed requests and less CPU on consumers, and it queries all partitions of the queue rather than a subset, reducing false empties.

### Q: What happens to long polling when you have 100,000 clients?

100,000 parked requests means 100,000 open connections: you need event-loop-based servers, raised file-descriptor limits and proxies able to hold that many connections. When each client gets frequent events you also pay one request per event per client, which can exceed the cost of a persistent connection, so at that point move to SSE or WebSockets. Reconnect storms after a deploy require jitter.

## Further reading

- RFC 6202, *Known Issues and Best Practices for the Use of Long Polling and Streaming in Bidirectional HTTP*.
- Telegram Bot API documentation for `getUpdates` (offset and timeout).
- AWS SQS documentation: "Amazon SQS short and long polling".
- Socket.IO documentation: "How it works" (transports and upgrade mechanism).
- MDN, `AbortSignal.timeout()` and `fetch` documentation.

## Hands-on practice

You will implement long polling for a message feed: the server holds a request open until something new arrives or a timeout fires, and the client loops using a cursor so no event is lost. This exercises hold-and-respond, timeouts and cursor-based delivery.

### Setup

```bash
mkdir longpoll-lab && cd longpoll-lab && npm init -y
```

Only `node:http`, `node:events` and `fetch` are needed.

### Steps

1. Keep an in-memory array of events `{ id, text }` with an incrementing `id`, and an `EventEmitter` that fires on each append.
2. Implement `GET /poll?after=<id>`: if events with `id > after` exist, respond at once with them. Otherwise wait for the emitter, or respond `204` after 20 seconds.
3. On `req.on("close")` remove your listener, so abandoned clients do not leak.
4. Implement `POST /events` to append an event.
5. Write `client.js` that loops: call `/poll?after=<lastId>` with `AbortSignal.timeout(25000)`, print events, update `lastId`, and reconnect immediately (with a short backoff on errors).
6. Use `curl` to POST 3 events quickly while the client is mid-poll, plus one event in the gap between two polls.

### Done when

- [ ] A POST made while a poll is open reaches the client within a few milliseconds.
- [ ] An event posted between two polls is still delivered on the next call.
- [ ] After killing a client, `emitter.listenerCount("event")` returns to 0.
- [ ] An idle poll returns `204` after about 20 seconds and the client reconnects.

### Stretch

- Open 2,000 simultaneous pollers with a script and watch memory and the event loop.
- Make the server respond with all events that arrived in the first 50 ms window as one batch.
