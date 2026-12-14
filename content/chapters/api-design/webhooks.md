---
title: Webhooks
slug: webhooks
category: api-design
order: 12
must: true
xp: 20
summary: Server-to-server HTTP callbacks that notify you of events, and how to send and receive them securely and reliably.
readingMinutes: 19
exercises: []
---

## TL;DR

- A **webhook** is an HTTP callback: when something happens in system A (a payment succeeds, a PR is opened), A sends an HTTP `POST` to a URL that system B registered. It is "don't call us, we'll call you", the server-to-server counterpart of [polling](/chapters/long-polling).
- Delivery is **at-least-once**: the sender retries on failure, so receivers will see **duplicates** and **out-of-order** events. Receivers must be [idempotent](/chapters/idempotency).
- **Receiving**: verify the signature (HMAC over the raw body plus timestamp), respond `2xx` fast, persist the event, and process it **asynchronously** from a queue.
- **Sending**: sign payloads, retry with exponential backoff and jitter, cap attempts, expose delivery logs and replay, protect against SSRF, and isolate slow consumers.
- Treat the payload as a **hint** if you can: many providers send a thin event and you fetch the current state through the API, which sidesteps ordering and staleness problems.

## What a webhook is and why it exists

Without webhooks, to learn that a payment completed you would poll `GET /payments/123` every few seconds. That wastes requests, adds latency, and scales with the number of pending items rather than the number of events. A webhook inverts the flow:

```mermaid
sequenceDiagram
    autonumber
    participant M as Your app (receiver)
    participant P as Payment provider (sender)
    M->>P: POST /checkout/sessions (callback registered once: https://app.example.com/hooks/pay)
    P-->>M: 201 session created
    Note over P: customer pays, event happens
    P->>M: POST /hooks/pay, Signature header, JSON event
    M->>M: verify signature, store event, enqueue
    M-->>P: 200 OK (within a few seconds)
    M->>M: worker processes event asynchronously
    Note over P: if no 2xx, retry later with backoff
```
*Figure: the provider calls your endpoint when the event occurs. Your job is to acknowledge fast and process later.*

It is the integration style of Stripe, GitHub, Shopify, Twilio, Slack events, PayPal and most SaaS platforms. Webhooks are not a replacement for an API; they usually complement one (webhook says "something changed", API call fetches the details).

Related but different: [WebSockets](/chapters/websockets-real-time) and [SSE](/chapters/server-sent-events) push to browsers over a connection the client opened; webhooks push to servers with public endpoints. For internal events inside your own system use a broker ([pub/sub](/chapters/pub-sub-pattern), [message queues](/chapters/message-queues-kafka-basics)); webhooks are the "pub/sub across organization boundaries over HTTP" version.

## Receiving webhooks correctly

### 1. Expose a dedicated endpoint

`POST /webhooks/<provider>`. It is public, so it must not rely on your normal session auth. Authenticity comes from the signature, not from the URL being secret (a secret path is a weak extra layer, not a substitute).

### 2. Verify the signature on the raw body

Providers sign the payload with a shared secret using **HMAC-SHA256**. You recompute the HMAC over the **exact bytes received** and compare in constant time. Parsing JSON and re-serializing changes whitespace and key order and breaks the signature, so capture the raw body.

```js
const express = require('express');
const crypto = require('node:crypto');

const app = express();

// Raw body only for the webhook route; the rest of the app can use express.json().
app.post('/webhooks/pay', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  const sigHeader = req.header('X-Signature') ?? '';          // e.g. "t=1700000000,v1=ab12..."
  const parts = Object.fromEntries(sigHeader.split(',').map((kv) => kv.split('=')));
  const timestamp = Number(parts.t);

  // 1) reject stale timestamps to stop replay of captured requests
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) {
    return res.status(400).send('stale');
  }

  // 2) HMAC over "timestamp.rawBody"
  const expected = crypto
    .createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(`${timestamp}.`)
    .update(req.body)                                          // Buffer, exact bytes
    .digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');

  // 3) constant-time compare (lengths must match first or timingSafeEqual throws)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).send('bad signature');
  }

  const event = JSON.parse(req.body.toString('utf8'));

  // 4) dedupe + persist, then ack. Do NOT do the real work here.
  const inserted = await db.query(
    'INSERT INTO webhook_events (id, type, payload) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING',
    [event.id, event.type, event]
  );
  if (inserted.rowCount === 1) await queue.add('process-webhook', { eventId: event.id });
  res.sendStatus(200);
});
```

Why each step matters:

- **Raw body**: signing is over bytes.
- **Timestamp in the signed string and a tolerance window**: without it an attacker who captures one valid request can replay it forever. (The signature proves who sent it; the timestamp proves it is fresh.)
- **`timingSafeEqual`**: a naive `===` leaks, through timing, how many leading bytes matched.
- **Secret rotation**: support two active secrets during rotation ([secrets management](/chapters/secrets-management)).
- Some providers (GitHub with `X-Hub-Signature-256`, Stripe, Slack) differ in header names and signed strings; always follow their spec. Others use asymmetric signatures (public key) so you cannot forge deliveries even if you leak the verifier.

IP allow-listing can add a layer but is brittle (provider IP ranges change), and is never a replacement for signatures.

### 3. Acknowledge fast, process asynchronously

Senders typically wait 5 to 30 seconds and treat anything not `2xx` (including timeouts) as a failure and retry. If your handler sends emails, calls three APIs and updates the DB inline, you will time out, and the provider's retry will start the same work again concurrently.

```mermaid
flowchart LR
    S[Sender] -->|POST event| E[Endpoint]
    E -->|1 verify signature| E
    E -->|2 INSERT event, unique id| DB[(Events table)]
    E -->|3 enqueue job| Q[(Queue)]
    E -->|4 return 200| S
    Q --> W[Worker]
    W -->|idempotent processing| BIZ[Business logic and DB]
    W -.->|failure| R[Retry with backoff]
    R -.->|exhausted| DLQ[(Dead-letter queue)]
```
*Figure: the receiver pipeline. The HTTP request does the minimum: authenticate, durably record, enqueue, acknowledge.*

This is the same pattern as [background jobs](/chapters/async-processing-background-jobs), and failures end up in a [dead-letter queue](/chapters/dead-letter-queue) for inspection. Persist **before** acking: if you ack and then crash before saving, the event is lost forever, because the sender believes it was delivered. Persist then ack means a crash before the ack only causes a harmless retry.

### 4. Be idempotent

Retries, and sometimes the sender's own bugs, mean the same event arrives more than once. Every event has a unique ID; record it with a unique constraint (as above) and make processing safe to repeat ([idempotency](/chapters/idempotency), [idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers)). Better, make the business effect naturally idempotent (`UPDATE orders SET status='paid' WHERE id=$1`) rather than relying only on the dedupe table.

### 5. Do not trust ordering

`invoice.updated` can arrive before `invoice.created`, or an old `payment.failed` can arrive after a later `payment.succeeded`. Options:

- Use a version/sequence number or `created` timestamp in the event and ignore events older than the stored state.
- Treat the event as a **notification** and **re-fetch the resource** from the provider's API to get current state. This is what most robust integrations do, trading one extra API call for correctness.
- Make state transitions a state machine that rejects impossible ones and tolerates harmless duplicates.

### 6. Respond with meaningful status codes

- `2xx`: received (even if you chose to ignore that event type).
- `4xx` (other than 408, 429): tells many senders "do not retry", so use only for permanently invalid requests, such as a bad signature.
- `5xx` or timeout: "try again". Use when your system has a transient problem, such as the DB being down.
- Never return `200` for events you failed to persist.

### 7. Reconcile

Webhooks can be lost (sender outages, your downtime longer than the retry window, bugs). Run a periodic **reconciliation job** that lists recent resources through the provider API and fixes any drift. Production-grade integrations treat webhooks as the fast path and polling as the safety net.

## Sending webhooks (building a webhook system)

If you are the platform that notifies customers, the requirements flip.

### Design

1. **Subscriptions**: customers register an HTTPS URL, choose event types, and receive a per-endpoint signing secret. Offer a "send test event" button.
2. **Event envelope**: stable, versioned, with a unique ID, type, creation time and API version:
   ```json
   {
     "id": "evt_01HZX9...",
     "type": "invoice.paid",
     "created": 1733750000,
     "api_version": "2025-01-01",
     "data": { "object": { "id": "in_123", "status": "paid" } }
   }
   ```
3. **Outbox**: write the event to your database in the **same transaction** as the state change that caused it, and let a relay create deliveries. This avoids "state changed but event never sent" or the reverse ([transactional outbox](/chapters/transactional-outbox)).
4. **Delivery workers** pull deliveries from a queue, `POST` with a timeout (5 to 10 s), and record the response status and a truncated body.
5. **Retry schedule**: exponential backoff with jitter over hours or days, for example 1 min, 5 min, 30 min, 2 h, 8 h, 24 h, then give up. Stripe retries for up to 3 days in live mode; GitHub does not automatically redeliver but offers manual redelivery. State your policy in docs.
6. **Disable failing endpoints**: after N consecutive days of failure, pause the endpoint, notify the owner, and let them re-enable and replay.
7. **Delivery log and replay UI**: customers will debug with it; it saves you support tickets.

```mermaid
stateDiagram-v2
    [*] --> Pending: event created via outbox
    Pending --> Delivering: worker picks up
    Delivering --> Delivered: 2xx
    Delivering --> RetryScheduled: timeout, 5xx, 429, network error
    RetryScheduled --> Delivering: after backoff and jitter
    Delivering --> Failed: attempts exhausted
    Failed --> Pending: manual replay
    Delivered --> [*]
    Failed --> EndpointDisabled: many consecutive failures
```
*Figure: lifecycle of one webhook delivery.*

### Sending-side safeguards

- **Isolation**: one customer's slow endpoint must not delay everyone's deliveries. Use per-endpoint concurrency limits and queues, and circuit breakers ([timeouts, retries, circuit breakers](/chapters/timeouts-retries-circuit-breakers), [bulkhead](/chapters/bulkhead-pattern)).
- **Rate limiting** outbound per endpoint, and honor `429` / `Retry-After` ([rate limiting](/chapters/rate-limiting)).
- **SSRF protection**: customers supply the URL, so a malicious one can point to `http://169.254.169.254/` (cloud metadata) or internal services. Resolve DNS yourself, block private, loopback and link-local ranges, re-check after redirects (or do not follow redirects), require HTTPS, and send from an isolated network egress. Beware DNS rebinding: connect to the IP you validated.
- **Do not leak secrets**: unique secret per endpoint, shown once, rotatable.
- **Payload size** limits and thin payloads: include IDs, and let customers fetch details, to avoid sending sensitive data to arbitrary endpoints.
- **Ordering**: say clearly that you do not guarantee it. If you do offer ordering per resource, you must serialize deliveries per key, which makes one failing delivery block later ones.
- **Versioning**: pin each endpoint to an API version so payload shapes do not change underneath customers ([API versioning](/chapters/api-versioning)).

## Local development and testing

Your laptop has no public URL. Use a tunnel (ngrok, Cloudflare Tunnel) or the provider's CLI forwarding (for example `stripe listen --forward-to localhost:3000/webhooks/pay`). Write tests that sign fixtures with a test secret, replay duplicates, send out-of-order events and send bad signatures.

## Webhooks vs the alternatives

| | Webhooks | Polling | [SSE](/chapters/server-sent-events) / [WebSocket](/chapters/websockets-real-time) | Message broker |
|--|----------|---------|----------|----------------|
| Direction | Provider server to your server | You to provider | Server to client | Producer to consumer |
| Needs public endpoint | Yes | No | No (client connects out) | No (consumer connects out) |
| Latency | Near real time | Up to interval | Real time | Real time |
| Delivery | At-least-once, retries | Whatever you poll | Connection-bound | Configurable, durable |
| Best for | Cross-organization events | Fallback and reconciliation | Browsers and apps | Inside one organization |

## Real-world examples

- **Stripe**: events like `payment_intent.succeeded` and `invoice.payment_failed`, signed with `Stripe-Signature` (timestamp plus HMAC-SHA256), retried with exponential backoff for up to three days, with an event log and resend. Their advice: verify, return 2xx quickly, handle duplicates, do not rely on order.
- **GitHub**: repository events delivered with `X-Hub-Signature-256` and a delivery ID header (`X-GitHub-Delivery`), with a redelivery UI. Triggers CI systems and bots.
- **Shopify, Twilio, SendGrid, Slack Events API**: Slack requires responding within 3 seconds and sends a URL verification challenge on registration.
- **PayPal, Razorpay and others**: payment status callbacks, where the correct design is idempotent order fulfilment keyed on the payment ID.
- **Standard Webhooks** (standardwebhooks.com) is a community specification for signing and header naming, so consumers do not need a different scheme per provider.

## Trade-offs

- **Efficiency and latency** vs **reliability burden on the receiver**: you must expose a public, secured endpoint, handle duplicates and gaps, and keep up with the sender's rate.
- **Fat payloads** (full object) save an API round trip but go stale and can leak data. **Thin payloads** (ID only) are always correct but cost a call and tie you to the provider's API availability.
- **Retry aggressiveness**: fast retries heal transient blips quickly but can amplify an outage on the receiver; long schedules increase delivery success but delay recovery.
- **Strict ordering** vs throughput: serializing per resource gives order and head-of-line blocking.
- **Synchronous processing** is simple and loses events under load; asynchronous processing is more moving parts and robust.
- **Operational cost on the sender side**: a real webhook platform is a product (queues, logs, UI, support). Managed services (Svix, Hookdeck) exist for exactly this reason.

## Common pitfalls

- **Parsing the body before verifying** or verifying against re-serialized JSON, so valid signatures fail, or worse, the check is skipped "to make it work".
- **Using `==` to compare signatures** (timing attack) or omitting replay protection.
- **Doing the work inline** and timing out, leading to duplicate retries and concurrent double processing.
- **Ack before persist**, losing events on a crash.
- **No dedupe** (double fulfilment, double emails) or dedupe by hashing the body.
- **Assuming order** and overwriting newer state with older events.
- **Returning `200` on handler errors** to "stop the retries", which silently loses events; return 5xx or put the event in a DLQ.
- **Ignoring the endpoint's availability**: deployments that return 5xx for a minute are fine with retries; being down longer than the retry window needs reconciliation.
- **Body size and auth limits** missing on a public endpoint: apply size caps, and rate limits at the edge ([API gateway](/chapters/api-gateway)).
- **SSRF in the sender** (see above), and following redirects to internal hosts.
- **Logging full payloads or secrets**, which may contain personal data.

## Interview questions

### Q: What is a webhook and how is it different from polling?

A webhook is an HTTP request the provider makes to your registered URL when an event occurs, so you learn about it immediately without asking. Polling has you call the provider repeatedly and wastes requests and adds latency up to the interval. The price of webhooks is that you must run a public endpoint, and you must cope with duplicates, retries and out-of-order delivery. In practice robust systems combine both: webhooks for speed, periodic reconciliation polling for safety.

### Q: How do you verify that a webhook really came from the provider?

The provider signs the payload with a shared secret (HMAC-SHA256) or a private key. The receiver recomputes the HMAC over the raw request body (plus a timestamp), compares using a constant-time function, and rejects timestamps outside a tolerance window to prevent replay. IP allow-lists and secret URLs are supplemental. Using the parsed and re-serialized body or a normal string comparison are classic bugs.

### Q: A provider retries a webhook and your system charges the customer twice. What went wrong and how do you prevent it?

The handler was not idempotent. Webhooks are at-least-once, so duplicates are normal, whether from a retry after your slow response or a lost ack. Record each event ID under a unique constraint before acting (or key the business operation on the payment/order ID), process within a transaction so "effect plus dedupe record" commit atomically, and respond quickly with the work moved to a background job so timeouts do not trigger overlapping retries.

### Q: Why should the webhook handler return quickly, and what does it do before returning?

Senders enforce timeouts (often 5 to 30 seconds) and retry on timeouts, so slow inline work causes duplicate deliveries and overload. The handler should verify the signature, durably store the event (or enqueue it), and return 2xx; heavy processing happens in a worker. Storing before acking is essential, otherwise a crash after the ack loses the event.

### Q: How do you handle out-of-order webhook events?

Do not assume order. Compare an event version, sequence number or timestamp with the stored state and ignore stale events; or treat the event as a trigger and fetch the latest resource from the API; or model the entity as a state machine that only accepts valid transitions. If the sender guarantees per-resource ordering, it does so by serializing deliveries, which has head-of-line blocking costs.

### Q: You are designing a webhook delivery system for your platform. What are the main components?

Subscription management (URL, event types, per-endpoint secret); an event outbox written transactionally with the state change; a queue and worker pool that deliver with timeouts; signing; retries with exponential backoff and jitter up to a limit; per-endpoint isolation, concurrency and circuit breakers so one slow consumer cannot starve others; auto-disable plus notification for dead endpoints; delivery logs with manual replay; SSRF defenses on outbound requests; API versioning of payloads; and metrics and alerts on delivery success rate and lag.

### Q: What is SSRF in the context of webhooks and how do you defend against it?

Server-side request forgery: customers supply the callback URL, so an attacker can register a URL pointing to internal services or cloud metadata endpoints and make your servers call them. Defend by allowing only HTTPS to public addresses, resolving DNS and blocking private, loopback and link-local ranges, connecting to the validated IP (to defeat DNS rebinding), not following redirects (or re-validating each hop), limiting response size, and sending from a network segment with restricted egress.

### Q: What status code should you return for an event type you do not handle?

A `2xx`. The event was received and authentic; you simply do not care. Returning an error would cause pointless retries and might get your endpoint disabled. Reserve 4xx for invalid requests (such as a bad signature) and 5xx for transient failures on your side.

### Q: Webhook vs message queue: when would you use each?

A message queue or log is for decoupling services you control, with durable storage, consumer groups and replay. Webhooks cross trust and organizational boundaries using plain HTTP, which every customer's stack can receive without joining your infrastructure. Many platforms use a queue internally to power the webhook delivery tier.

## Further reading

- Stripe documentation: "Receive Stripe events in your webhook endpoint" and "Webhook signatures".
- GitHub documentation: "Webhooks" (validating deliveries, redelivery).
- Standard Webhooks specification (standardwebhooks.com).
- OWASP, "Server-Side Request Forgery Prevention Cheat Sheet".
- Slack API documentation: "Events API" (3-second response rule and URL verification).
- Svix and Hookdeck engineering blogs on webhook delivery architecture.
- Node.js documentation: `crypto.createHmac` and `crypto.timingSafeEqual`.

## Hands-on practice

You will build both sides of a webhook: a sender that signs payloads and retries, and a receiver that verifies the signature, rejects replays and deduplicates events. This exercises HMAC verification, idempotent handling and fast acknowledgement.

### Setup

```bash
mkdir webhook-lab && cd webhook-lab && npm init -y
```

Use `node:http`, `node:crypto`, `node:test` and `fetch`.

### Steps

1. Write the sender: `send(url, event, secret)` that signs `` `${timestamp}.${rawBody}` `` with HMAC-SHA256, and sends headers `X-Signature: sha256=<hex>`, `X-Timestamp` and `X-Event-Id`.
2. Write the receiver: read the raw body as a `Buffer` (before any JSON parsing), recompute the HMAC and compare with `crypto.timingSafeEqual` (check lengths first).
3. Reject timestamps older than 5 minutes with `400`.
4. Deduplicate by `X-Event-Id` in a `Set` (or a SQLite/Postgres unique column if you prefer): a repeat gets `200` but is not processed again.
5. Acknowledge fast: respond `202` immediately, then process from an in-memory queue.
6. Add sender retries: on non-2xx or a timeout, retry with exponential backoff and jitter (1 s, 2 s, 4 s) up to 5 attempts, making the receiver fail the first two calls via a flag.
7. Write tests: valid signature, tampered body, wrong secret, stale timestamp, duplicate delivery.

### Done when

- [ ] A tampered body or wrong secret returns `401` and is never processed.
- [ ] Delivering the same event twice processes it once.
- [ ] A receiver that fails twice is retried and eventually succeeds, with growing delays printed.
- [ ] The receiver responds in well under a second even if processing takes 3 seconds.

### Stretch

- Support secret rotation by accepting two secrets during a window.
- Add an SSRF guard to the sender that refuses URLs resolving to private IP ranges.
