---
title: Design WhatsApp / Chat System
slug: design-chat-system
category: system-design
order: 5
must: false
xp: 10
summary: Design a real-time messaging system with 1:1 and group chats, delivery receipts, offline delivery and presence, built around persistent WebSocket connections.
readingMinutes: 14
exercises: []
---

## TL;DR

- Chat is a **stateful, connection-heavy** problem: millions of long-lived [WebSocket](/chapters/websockets-real-time) connections, low-latency delivery, and a **store-and-forward** guarantee for offline users.
- Core components: **chat (gateway) servers** holding connections, a **session registry** (user to server mapping, usually in Redis), a **message service**, a **durable message store** (wide-column or key-value, partitioned by conversation) and a **push notification** path for offline devices.
- Ordering is guaranteed **per conversation**, using a per-conversation sequence number, not a global clock. Clients deduplicate by message id, since delivery is at-least-once (see [Delivery Guarantees](/chapters/delivery-guarantees-idempotent-consumers)).
- Groups use **fan-out**: write once to storage, then deliver to each member's connection or inbox. Small groups fan out on write; very large channels may switch to pull (see [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull)).
- Delivery states: **sent, delivered, read**, driven by acknowledgements.

## 1. Requirements

**Functional**
1. 1:1 messaging with text (media as links to object storage).
2. Group chats (assume up to 500 members).
3. Delivery status: sent, delivered, read.
4. Online/last-seen presence.
5. Message history synced across the user's devices; offline users get messages on reconnect plus a push notification.

**Non-functional**
- Low latency (under 100 to 200 ms delivery when both online).
- **No message loss**: durable once acknowledged as sent.
- Ordered within a conversation.
- Highly available; tolerate server loss and reconnect storms.
- End-to-end encryption in WhatsApp (Signal protocol); mention it as out of scope here, noting that the server then stores ciphertext and cannot do server-side search.

## 2. Estimates

From the [estimation chapter](/chapters/back-of-the-envelope-estimation): 500M DAU, 40 messages per user per day, 100 bytes each.

| Metric | Result |
|--------|--------|
| Messages/day | 20B |
| Average send QPS | about 200K/s, peak about 500K/s |
| Storage | 2 TB/day, about 730 TB/year (plus replication, plus delivery metadata) |
| Concurrent connections | 10% of DAU online is 50M |
| Chat servers | 50M / 100K per server = 500 plus headroom |

Takeaway: the **connection tier** and a **write-optimised, partitioned message store** are the two scaling problems. See [Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling).

## 3. Protocol and API

HTTP polling wastes requests; [long polling](/chapters/long-polling) works but costs a connection per wait; [SSE](/chapters/server-sent-events) is server-to-client only. **WebSocket** is full duplex over one TCP connection, so it is the standard choice. Use plain HTTPS REST for non-real-time calls (profile, group creation, history paging, media upload URLs).

WebSocket frames (JSON for readability; production uses binary protobuf):

```json
// client -> server
{ "type": "send", "clientMsgId": "7c1e-...", "convId": "c_42", "body": "hello" }
// server -> client: ack that the server persisted it
{ "type": "ack", "clientMsgId": "7c1e-...", "msgId": "m_981", "seq": 1204 }
// server -> client: new message
{ "type": "msg", "convId": "c_42", "msgId": "m_981", "seq": 1204, "from": "u_7", "body": "hello", "ts": 1765000000 }
// client -> server
{ "type": "receipt", "convId": "c_42", "upToSeq": 1204, "status": "read" }
```

The `clientMsgId` is generated on the client so retries are **idempotent** (see [Idempotency](/chapters/idempotency)); the server dedups on `(convId, clientMsgId)`.

## 4. Data model

Access patterns: (a) append a message to a conversation, (b) fetch the latest N messages of a conversation (and page backwards), (c) list a user's conversations, (d) fetch undelivered messages for a user.

```text
messages(
  conv_id      PK partition key,
  seq          clustering key (monotonic per conversation),
  msg_id       unique,
  sender_id,
  body / media_ref,
  created_at
)
conversations(conv_id, type, members[])           -- or conv_members(conv_id, user_id)
user_conversations(user_id, last_msg_ts, conv_id)  -- inbox ordering
receipts(conv_id, user_id, delivered_seq, read_seq)
```

A wide-column store (Cassandra, HBase, DynamoDB) fits: partition by `conv_id`, sorted by `seq`, writes are append-only so an [LSM tree](/chapters/btree-vs-lsm-storage) engine is ideal; Discord and Facebook Messenger have documented Cassandra/HBase-based message storage. Receipts store **high-water marks** (`read_seq`) per user rather than a row per message. See [SQL vs NoSQL](/chapters/sql-vs-nosql) and [Sharding and Partitioning](/chapters/sharding-partitioning).

**Very large partitions:** a hugely active group would grow one partition forever; bucket by time (`conv_id, month`) to bound size.

## 5. High-level design

```mermaid
flowchart TB
    A[Client A] <-->|WebSocket| CS1[Chat server 1]
    B[Client B] <-->|WebSocket| CS2[Chat server 2]
    CS1 --> MS[Message service]
    MS --> IDG[Seq / ID generator<br/>per conversation]
    MS --> DB[(Message store<br/>partitioned by conv_id)]
    MS --> SR[(Session registry<br/>Redis: user -> chat server)]
    MS --> RQ[[Routing queue / pub-sub]]
    RQ --> CS2
    MS --> PN[Push notification service<br/>APNs / FCM]
    CS1 --> PR[(Presence: Redis TTL keys)]
    LB[Load balancer / gateway] --> CS1
    LB --> CS2
    API[REST API: groups, history, media] --> DB
    API --> OBJ[(Object storage + CDN)]
```
*Figure: connection tier (chat servers) separate from the message service; a registry tells you which server holds a recipient's socket.*

### Flow: A sends to B (both online)

```mermaid
sequenceDiagram
    participant A as Client A
    participant S1 as Chat server 1
    participant M as Message service
    participant D as Message store
    participant R as Session registry
    participant S2 as Chat server 2
    participant B as Client B
    A->>S1: send(clientMsgId, convId, body)
    S1->>M: forward
    M->>D: persist with seq (idempotent on clientMsgId)
    M-->>S1: ack(msgId, seq)
    S1-->>A: ack (single tick: sent)
    M->>R: where is B?
    R-->>M: chat server 2
    M->>S2: deliver message
    S2-->>B: msg
    B-->>S2: delivered receipt
    S2->>M: update delivered_seq
    M->>S1: notify A (double tick: delivered)
```
*Figure: persist first, then deliver; the sender's "sent" ack means durable on the server.*

### Flow: B is offline

1. Registry has no entry for B (or the connection is dead).
2. The message is already stored. A push notification is sent via APNs/FCM (carrying minimal content or just a wake-up).
3. When B reconnects, the client sends its last known `seq` per conversation (or a sync token); the server returns everything newer. **The log is the source of truth; pushes are hints.**

## 6. Deep dives

### Connection management

- A chat server holds a map `userId -> socket`. On connect, authenticate (token in the upgrade request), register `userId -> serverId` in Redis with a TTL refreshed by heartbeats (see [Redis Basics](/chapters/redis-basics)).
- Heartbeats (ping/pong every 20 to 30 s) detect dead connections through NATs and mobile networks.
- Servers are stateful, so deploys must **drain**: stop accepting, tell clients to reconnect elsewhere gradually, with jittered backoff to avoid a **thundering herd** (see [Graceful Shutdown](/chapters/graceful-shutdown)).
- Load balancing is L4 (TCP) or L7 with WebSocket support; use least-connections rather than round robin because connections are long-lived (see [Load Balancing](/chapters/load-balancing)).

```js
// Minimal chat server skeleton with the "ws" package
const { WebSocketServer } = require('ws');
const wss = new WebSocketServer({ port: 8080 });
const sockets = new Map(); // userId -> ws (per-process)

wss.on('connection', (ws, req) => {
  const userId = authenticate(req);             // reject with ws.close(4401) if invalid
  sockets.set(userId, ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async raw => {
    const m = JSON.parse(raw);
    if (m.type === 'send') {
      const { msgId, seq } = await messageService.persist(userId, m);  // idempotent on clientMsgId
      ws.send(JSON.stringify({ type: 'ack', clientMsgId: m.clientMsgId, msgId, seq }));
      await messageService.routeToRecipients(m.convId, msgId);
    }
  });
  ws.on('close', () => sockets.delete(userId));
});
setInterval(() => wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); }), 30000);
```

### Routing across servers

The recipient may be on any chat server. Options: (1) look up in the registry and send to that server over an internal RPC; (2) publish to a topic per user or per server in a [pub/sub](/chapters/pub-sub-pattern) system or Kafka partitioned by recipient, with each chat server consuming its own topic. Option 2 decouples services and gives buffering during spikes (see [Message Queues and Kafka](/chapters/message-queues-kafka-basics)).

### Ordering and ids

Wall clocks across servers are unreliable. Assign `seq` per conversation: route all writes for a conversation to the same partition or leader so a counter increments serially (see [Message Ordering](/chapters/message-ordering)). The unique `msg_id` can be a time-sortable ID ([Unique ID Generation](/chapters/unique-id-generation)). Clients render by `seq`, and fill gaps by requesting missing ranges.

### Delivery guarantees

At-least-once: if the ack to the sender is lost, the client retries with the same `clientMsgId`; the server dedups. If delivery to the recipient is unacknowledged, retry on reconnect. The client dedups by `msgId`. Together this is effectively-once display. See [Delivery Guarantees and Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

### Groups and fan-out

For a group of 500: persist **once** under the group's conversation, then fan out the delivery to each member's connection (look up each in the registry, group lookups by server to batch). For offline members, write to their inbox or rely on sync-from-seq. Per-user fan-out copies (inbox model) make per-user reads simple but multiply writes; the single log model keeps writes cheap and uses per-user cursors. Broadcast channels with millions of followers (Telegram channels) must use pull or hybrid ([Fan-out](/chapters/fan-out-push-vs-pull)).

### Presence

Store `user -> lastHeartbeat` in Redis with TTL: online if the key exists. Do **not** broadcast every status flip to all contacts (fan-out explosion); send presence only to users who currently have the contact's chat open or who subscribe on demand, and debounce flapping connections.

### Multi-device

Treat each device as a separate session with its own cursor; deliver to all of a user's devices. Under end-to-end encryption, the sender encrypts separately for each device.

### Media

Upload goes directly to object storage via pre-signed URL; the message carries only the reference, thumbnail and key. Delivery uses a [CDN](/chapters/cdn-object-storage).

## 7. Scaling and failures

| Issue | Mitigation |
|-------|-----------|
| Chat server crash | Clients auto-reconnect and resync from last `seq`; registry TTL expires stale entries |
| Registry (Redis) loss | Rebuild from reconnects; deliveries fall back to push/sync, no data loss since the store is source of truth |
| Message store hot partition | Time-bucketed partitions; separate storage for mega-groups |
| Reconnect storm | Jittered exponential backoff, connection admission limits per server |
| Slow consumer / big backlog | Bounded per-connection send buffers; drop to sync mode |
| Multi-region | Home region per user, cross-region relay; accept added latency for cross-region chats |
| Abuse and spam | [Rate limit](/chapters/design-rate-limiter) sends per user and group |

## Real-world examples

- **WhatsApp** used Erlang/FreeBSD servers, XMPP-derived protocol (FunXMPP), each server handling a very large number of connections, with end-to-end encryption through the Signal protocol.
- **Discord** stores trillions of messages; their engineering posts describe moving from Cassandra to ScyllaDB and partitioning by channel and time bucket.
- **Slack** uses WebSocket-based real-time messaging with a gateway tier distinct from its web tier.
- **Facebook Messenger** used HBase for message storage and MQTT for mobile push over lightweight connections.
- **Telegram** channels are large-audience broadcast, an example of pull-style delivery.

## Trade-offs

| Decision | Option A | Option B |
|----------|----------|----------|
| Transport | WebSocket: low latency, stateful | Long polling: simpler infra, higher overhead |
| Group delivery | Single log plus cursors: cheap writes | Per-user inbox copy: simple reads, write amplification |
| Ordering | Per-conversation seq: correct, needs routing to a single writer | Timestamp ordering: simple, wrong under clock skew |
| Storage | Wide-column: scalable writes, limited queries | SQL: flexible, sharding pain at this size |
| Presence | Accurate real-time: heavy fan-out | Lazy/on-demand: cheaper, slightly stale |
| Encryption | E2E: privacy, no server search | Server-side: features, trust burden |

## Common pitfalls

1. **Using timestamps for ordering.**
2. **Delivering before persisting**, losing messages on a crash.
3. **No idempotency on send**, producing duplicates on retries.
4. **Treating push notifications as the delivery channel** instead of a hint.
5. **Naive presence fan-out** crushing the system.
6. **Single huge partition** for busy conversations.
7. **Ignoring reconnect storms** after deploys or network blips.
8. **Unbounded per-connection buffers** consuming memory for slow clients.
9. **Round-robin balancing of long-lived connections**, causing uneven load.

## Interview questions

### Q: Why WebSockets rather than HTTP polling?

Messaging is bidirectional and latency sensitive. WebSocket keeps one TCP connection open so the server can push instantly without repeated headers or handshakes, and clients can send on the same channel. Polling creates large idle request volume and added latency; long polling is a fallback behind restrictive proxies.

### Q: How does a message reach a user connected to a different server?

The message service persists it, looks up the recipient in the session registry (Redis user to server mapping), and forwards it to that chat server via RPC or a pub/sub topic. The chat server writes to the socket. If there is no entry, store-and-forward plus a push notification.

### Q: How do you guarantee ordering?

Per conversation, using a monotonically increasing sequence assigned by a single writer or partition leader per conversation. Clients sort and gap-detect on `seq`. Global ordering is unnecessary and impossible to do cheaply.

### Q: How are sent/delivered/read implemented?

The server's ack after persisting means sent. The recipient device acks on receipt, updating `delivered_seq`; the client reports `read_seq` when the chat is viewed. Receipts are propagated to the sender as high-water marks, so one event covers many messages.

### Q: How do you scale group chat?

Persist once per conversation, fan out delivery per member grouped by chat server. For groups up to hundreds, fan-out on write is fine. For huge channels, use pull or hybrid so a single message does not cause millions of writes.

### Q: What happens when a chat server dies?

Clients detect the closed socket, reconnect (with jittered backoff) via the load balancer to another server, re-register in the registry, and send their last seq per conversation to catch up. No message is lost, because messages are stored before being acknowledged.

### Q: How would you store 700+ TB per year of messages?

A partitioned, replicated wide-column store keyed by conversation and time bucket, with LSM storage for append-heavy writes; hot recent messages cached, old data tiered to cheaper storage. Mention TTL or user-driven deletion for retention.

## Further reading

- Alex Xu, *System Design Interview Vol. 1*, "Design a chat system".
- Discord engineering blog, "How Discord stores trillions of messages".
- WhatsApp engineering talks on Erlang at scale (Rick Reed, "That's 'Billion' with a B").
- RFC 6455 (The WebSocket Protocol).
- Related: [WebSockets and Real-Time](/chapters/websockets-real-time), [Message Ordering](/chapters/message-ordering), [Design Notification System](/chapters/design-notification-system), [Design News Feed](/chapters/design-news-feed).

## Hands-on practice

Build a minimal one-to-one chat server over WebSockets-style real-time delivery using only Node.js, with per-conversation message ordering and offline catch-up. It exercises the chapter's ideas: a connection registry, sequence numbers per conversation, and sync-on-reconnect.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

Node.js 24 ships a global `WebSocket` client; for the server use Server-Sent Events over `node:http` (one stream per user) plus `POST /send`, which is enough to model fan-out.

### Steps

1. Create `chat.mjs` with `node:http`. Keep `connections: Map<userId, Set<res>>` and `messages: Map<convId, Message[]>` in memory.
2. Implement `GET /stream?user=alice` as an SSE endpoint (`content-type: text/event-stream`) that registers the response in `connections` and removes it on `close`.
3. Implement `POST /send` with body `{conv, from, to, text}`. Assign `seq = messages.get(conv).length + 1`, store it, then push `data: <json>` to every open stream of `to` and `from`.
4. Implement `GET /sync?conv=...&after=<seq>` returning stored messages with `seq > after`.
5. Write a `node:test` script that connects Bob, sends 3 messages from Alice, disconnects Bob, sends 2 more, reconnects Bob, and calls `/sync?after=<last seen seq>`.
6. Draw a Mermaid `sequenceDiagram` in `design.md` of send, fan-out, and reconnect sync, and list what would break with 2 server instances.

### Done when

- [ ] Bob receives messages live in order with strictly increasing `seq`.
- [ ] After a disconnect, `/sync` returns exactly the missed messages, with no gaps or duplicates.
- [ ] Closing a stream removes it from `connections` (no leak after 100 connect/disconnect cycles).
- [ ] `design.md` states how you would route a message to a user connected to another server.

### Stretch

- Add delivery receipts (sent, delivered, read) as per-message state.
- Make `/send` idempotent using a client-generated message id.
