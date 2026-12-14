---
title: Design Payment System
slug: design-payment-system
category: system-design
order: 11
must: false
xp: 10
summary: Move money correctly through an unreliable network of banks and providers, using idempotency, a payment state machine, a double-entry ledger and reconciliation.
readingMinutes: 15
exercises: []
---

## TL;DR

- A payment system's job is not speed, it is **correctness**: never charge twice, never lose a payment, and always be able to explain where every rupee went.
- Because networks fail ambiguously, every call to a payment provider or bank must be **idempotent**, and the system must handle the "unknown" outcome by querying status, not by guessing.
- Model each payment as an explicit **state machine** (`CREATED -> PENDING -> SUCCEEDED | FAILED`, then `REFUNDED`), persisted before any external call and advanced with conditional updates.
- Record money movement in an **append-only double-entry ledger** (debits equal credits), never by mutating a balance column alone.
- Providers confirm asynchronously via **webhooks**. Trust but verify: validate signatures, de-duplicate events, and run daily **reconciliation** against provider settlement files to catch anything missed.
- Do not store card numbers yourself. Use a PCI-compliant vault or tokenisation provider.

## Step 1: Requirements

Clarify scope first. "Payment system" can mean being the **merchant-side checkout** (integrating Stripe, Razorpay, UPI PSPs) or building the **payment provider** itself (like Stripe or a UPI app). This chapter designs the merchant/platform payment service, which is the common interview version, and notes the provider side where it differs.

**Functional**
- Pay-in: customer pays for an order via card, UPI, net banking or wallet.
- Pay-out: send money to sellers or drivers (marketplace).
- Refunds (full and partial), and status queries.
- Receipts, invoices, and an auditable history.

**Non-functional**
- **Exactly-once effect** on money (at-least-once processing with idempotency).
- Strong consistency for the ledger and payment state ([ACID Transactions](/chapters/acid-transactions)).
- High availability for checkout, but **never trade correctness for availability**: when unsure, show "pending", do not retry blindly.
- Durable, auditable and secure (PCI DSS, encryption, least privilege).
- Moderate throughput: payments are low volume compared with feed or video traffic.

## Step 2: Estimates

Say 10 million orders per day: about 115 per second average, perhaps 1,000 per second at peak sales. This is a modest load for a sharded relational database. Each payment generates roughly 10 ledger entries and events over its life, so about 100 million ledger rows per day at 200 bytes is 20 GB per day, a few TB per year, retained for years for compliance. The design constraint is not scale, it is **correctness under failure**. See [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

## Step 3: API

```http
POST /v1/payments
Idempotency-Key: ord_8841_attempt_1
{ "orderId": "ord_8841", "amount": 49900, "currency": "INR", "method": { "type": "upi", "vpa": "a@bank" } }
-> 201 { "paymentId": "pay_7f", "status": "PENDING", "nextAction": { "type": "redirect", "url": "..." } }

GET  /v1/payments/{id}               -> status
POST /v1/payments/{id}/refunds       Idempotency-Key  { amount }
POST /webhooks/provider              (provider -> us, signed)
```

Amounts are **integers in the smallest currency unit** (paise, cents), never floats. The client generates the idempotency key before the first attempt and reuses it on every retry; see [Idempotency](/chapters/idempotency) for the full key-store design including payload hashing and concurrent duplicates.

## Step 4: Data model

```sql
CREATE TABLE payment (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount          BIGINT NOT NULL,
  currency        CHAR(3) NOT NULL,
  status          TEXT NOT NULL,      -- CREATED | PENDING | SUCCEEDED | FAILED | REFUND_PENDING | REFUNDED
  provider        TEXT, provider_ref TEXT UNIQUE,
  version         INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE TABLE ledger_entry (            -- append-only
  id BIGSERIAL PRIMARY KEY, txn_id TEXT NOT NULL, account TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT','CREDIT')),
  amount BIGINT NOT NULL CHECK (amount > 0), created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE webhook_event (provider_event_id TEXT PRIMARY KEY, payload JSONB, processed_at TIMESTAMPTZ);
```

**Double-entry bookkeeping**: every money movement is a transaction with at least two entries that sum to zero (debit customer-receivable, credit merchant-payable, credit fees). Balances are derived (or cached and verifiable) from entries; entries are never updated or deleted, only compensated by new entries. This gives an audit trail and a built-in invariant check: the sum of all entries must be zero. See [Data Modeling](/chapters/data-modeling-schema-design).

## Step 5: High-level design

```mermaid
flowchart LR
    C["Client (app / web)"] --> GW["API gateway"]
    GW --> PS["Payment service"]
    PS --> DB[("Payment DB: payments, idempotency keys, ledger")]
    PS --> R["Router / provider adapters"]
    R --> P1["Provider A (cards)"]
    R --> P2["Provider B (UPI)"]
    P1 -. "webhook" .-> WH["Webhook receiver (verify signature, dedupe)"]
    P2 -. "webhook" .-> WH
    WH --> Q["Queue"]
    Q --> PS
    PS --> OB["Outbox"] --> EV["Events: order service, notifications"]
    REC["Reconciliation job"] --> DB
    REC --> SETTLE[("Provider settlement files")]
    PS --> VAULT["Token vault (PCI scope)"]
```

The payment service is the only component allowed to talk to providers; the order service asks it for a payment and listens for outcomes. Keep PCI scope small by letting the provider's hosted fields or SDK collect card data, so raw card numbers never touch your servers.

## Step 6: Deep dives

### The payment lifecycle and the unknown outcome

The golden rule: **persist intent before calling out, and treat every external call as possibly succeeded.**

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant S as Payment service
    participant D as DB
    participant P as Provider
    C->>S: POST /payments (Idempotency-Key K)
    S->>D: INSERT payment CREATED (unique K)
    S->>P: create charge (idempotency key = paymentId)
    P--xS: timeout (unknown)
    S->>D: status = PENDING
    S-->>C: 202 PENDING
    P-->>S: webhook payment.succeeded (id e1)
    S->>D: dedupe e1, UPDATE status=SUCCEEDED WHERE status=PENDING, write ledger entries (one transaction)
    S->>D: insert outbox event
    Note over S,P: if the webhook never comes, a poller calls GET charge by paymentId
```

Points to defend:
- **Pass your own idempotency key to the provider** (Stripe, Razorpay and others support it). If your request times out and you retry, the provider returns the original result rather than a second charge.
- On a timeout you do **not** mark `FAILED`. You mark `PENDING` and resolve it via webhook, or by a **status-polling worker** that queries the provider for payments stuck in `PENDING` past a threshold.
- State transitions are conditional (`WHERE status = 'PENDING'`), so duplicate or out-of-order webhooks are harmless. A `SUCCEEDED` payment never reverts to `FAILED` because a late event arrives.
- Updating the payment status and writing ledger entries happen in **one database transaction**. Emit the "payment succeeded" event through the [Transactional Outbox](/chapters/transactional-outbox) so the order service is told exactly once-effectively; consumers must be idempotent ([Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers)).

```js
// webhook handler: verify, dedupe, apply, all idempotent
async function onWebhook(req, res) {
  if (!verifyHmac(req.rawBody, req.headers['x-signature'], SECRET)) return res.sendStatus(400);
  const ev = JSON.parse(req.rawBody);
  await db.tx(async (t) => {
    const fresh = await t.insertIgnore('webhook_event', { provider_event_id: ev.id, payload: ev });
    if (!fresh) return;                                   // duplicate delivery
    const n = await t.exec(
      "UPDATE payment SET status='SUCCEEDED', version=version+1 WHERE provider_ref=$1 AND status='PENDING'",
      [ev.data.id]);
    if (n === 1) await postLedger(t, ev.data);            // debit/credit entries
  });
  res.sendStatus(200); // ack fast; heavy work belongs on a queue
}
```

Return `2xx` quickly; providers retry on non-2xx, which is why the handler must be idempotent. See [Webhooks](/chapters/webhooks).

### Multi-step flows: order, payment and inventory

Checkout spans several services: reserve inventory, charge, confirm the order. A distributed transaction ([Two-Phase Commit](/chapters/two-phase-commit)) across a provider is impossible. Use a [Saga](/chapters/saga-pattern): each step has a **compensation** (release stock, refund). Orchestrate with a durable workflow or event choreography. A pattern that works well: create the order `PENDING_PAYMENT`, hold inventory (see [Design Ticket Booking](/chapters/design-ticket-booking)), create the payment, and on `payment.succeeded` confirm the order; on failure or timeout release the hold.

### Authorisation vs capture, and refunds

Card payments have two phases: **authorise** (reserve funds) and **capture** (actually take them), useful for hotels and delivery where the final amount is known later. Refunds are their own idempotent operation with their own state machine and ledger entries (a refund cannot exceed the captured amount; check inside a transaction that sums prior refunds). Chargebacks are disputes initiated by the cardholder's bank; model them as another state with deadlines.

### Reconciliation: the safety net

Even with perfect code, webhooks get lost, providers have bugs and humans make manual adjustments. Each day, compare your records against the provider's settlement report (and the bank statement): every provider transaction should match a payment of equal amount and status. Mismatches are classified (missing on our side, missing on theirs, amount differs) and routed to a queue for automated repair or human review. Reconciliation is what turns "we think it's right" into "we can prove it".

### UPI-style flows

UPI is push-based: the merchant creates a **collect request** or shows a QR; the customer approves in their own app with a PIN; the PSP calls a callback. The final status can arrive minutes later or never, and the standard handling is to keep the order `PENDING`, show a timer, poll the transaction status API at increasing intervals and treat the callback as an optimisation. The same state machine and reconciliation apply. (If you were building the UPI app or PSP itself, add: VPA resolution, bank switch integration through NPCI, and device binding.)

### Security and compliance

- **Tokenisation**: store provider tokens, not PANs; encrypt everything at rest ([Encryption at Rest](/chapters/encryption-at-rest)), TLS in transit ([HTTPS & TLS](/chapters/https-tls)), secrets in a manager ([Secrets Management](/chapters/secrets-management)).
- **Webhook authentication** via HMAC signatures and timestamp checks against replay.
- **Fraud and risk**: velocity limits ([Rate Limiting](/chapters/rate-limiting)), device and geo signals, 3-D Secure / OTP for card-not-present, and manual review queues.
- **Audit log** for every state change and access to sensitive data; strict RBAC ([RBAC](/chapters/rbac)).

### Currency and precision

Use integer minor units and an explicit currency. Never use floating point for money. For conversions store the rate and rounding rule used with the transaction, and make rounding deterministic (for example round half to even), because totals must reconcile to the unit.

## Step 7: Scaling and bottlenecks

- Shard the payment DB by merchant or payment id ([Sharding](/chapters/sharding-partitioning)); keep a payment and its ledger entries on the same shard so the transaction stays local. Cross-shard transfers (wallet to wallet) require a saga or a single ledger service.
- Read replicas serve history and dashboards; decisions about state use the primary ([Replication](/chapters/replication)).
- The provider is the bottleneck and the main failure source: wrap calls with timeouts, retries with jitter and [circuit breakers](/chapters/timeouts-retries-circuit-breakers), and route to a backup provider when one degrades. Only fail over for **new** payments; never re-send an in-flight payment to a second provider, which could double charge.
- Hot merchants (big sales) get isolated queues and rate budgets ([Bulkhead](/chapters/bulkhead-pattern)).
- Keep the ledger append-only and partition by time; archive old partitions.
- Disaster recovery needs a recovery point of zero for the ledger: synchronous replication across zones ([Disaster Recovery](/chapters/disaster-recovery)).

## Real-world examples

- **Stripe** popularised the `Idempotency-Key` header, a payment-intent state machine (`requires_action`, `processing`, `succeeded`, ...) and signed webhooks with retries for days; its internal ledger is double-entry.
- **Razorpay and other Indian gateways** expose order IDs plus payment IDs, webhooks, and status APIs because UPI callbacks are unreliable; merchants are told to poll and reconcile.
- **UPI** by NPCI processes billions of transactions per month, with strict transaction status codes and a "deemed success / pending" concept that forces clients to treat unknown outcomes carefully.
- **Banks and fintechs** use double-entry ledgers (and increasingly purpose-built ledger databases such as TigerBeetle or Amazon QLDB's successors) to keep money movements provable.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Consistency | Single strongly consistent DB per shard: simple correctness | Eventual consistency across services: must add sagas and reconciliation |
| Provider confirmation | Webhook only: low latency | Webhook + polling + reconciliation: more moving parts, no lost payments |
| Retry on timeout | Retry with provider idempotency key: safe | Mark failed and let the user retry: risk of double charge |
| Sync vs async API | Sync wait for result: simple client | Return `PENDING` and notify: realistic for UPI/3DS |
| Ledger | Double-entry append-only: auditable | Balance column only: simpler but unprovable |
| Provider strategy | One: cheaper, simple | Multiple with routing: resilient, complex reconciliation |

## Common pitfalls

- Storing money as floats.
- Calling the provider before persisting the payment row, so a crash loses the link.
- Treating a timeout as failure and charging again.
- Updating balances with read-modify-write instead of atomic, auditable ledger entries.
- Processing webhooks without signature checks or de-duplication, or assuming order.
- No reconciliation, so silent discrepancies pile up.
- Doing slow work inside the webhook handler, causing provider timeouts and retry storms.
- Reusing an idempotency key with a different amount without rejecting it.
- Logging card data or secrets.

## Interview questions

**1. How do you prevent a double charge when the user taps Pay twice or the request is retried?**
Client-generated idempotency key with a unique constraint, a payment row created before the provider call, and the same key forwarded to the provider. Concurrent duplicates get `409` or the stored result.

**2. The provider call timed out. What now?**
Mark `PENDING`, never `FAILED`. Resolve through the webhook or a poller that queries the provider by our reference. Only after a definitive answer do we move on.

**3. Why a double-entry ledger?**
Every movement has equal debits and credits, so totals are checkable, history is immutable and corrections are new entries, giving auditability that a mutable balance cannot.

**4. How do you keep order and payment consistent without 2PC?**
A saga with compensations, outbox events, idempotent consumers, and a reconciliation job as backstop.

**5. How do you handle duplicate or out-of-order webhooks?**
Store processed event IDs, apply transitions conditionally on the current state, and prefer fetching the authoritative status from the provider when in doubt.

**6. How would you refund safely?**
Separate idempotent refund request, check cumulative refunds against the captured amount in a transaction, post compensating ledger entries, and track provider confirmation.

**7. What would you monitor?**
Success rate per provider and method, p99 latency, count and age of `PENDING` payments, webhook lag, reconciliation mismatches, ledger imbalance (should be exactly zero).

## Further reading

- [Idempotency](/chapters/idempotency), [Saga Pattern](/chapters/saga-pattern), [Transactional Outbox](/chapters/transactional-outbox), [Webhooks](/chapters/webhooks), [Design Notification System](/chapters/design-notification-system).
- Stripe docs on idempotent requests, PaymentIntents and webhooks; Pat Helland, "Life beyond Distributed Transactions"; Alex Xu, *System Design Interview Vol. 2*, payment system.

## Hands-on practice

Build a double-entry ledger and an idempotent charge endpoint on Postgres. It exercises the chapter's core ideas: idempotency keys, atomic balanced entries, and reconciliation.

### Setup

```bash
docker run -d --name sd-pg -e POSTGRES_PASSWORD=pw -p 5433:5432 postgres:17
mkdir sd-lab && cd sd-lab && npm init -y && npm install pg
```

Use `postgres://postgres:pw@localhost:5433/postgres` as the connection string. Node.js 24 is assumed.

### Steps

1. Create `accounts(id, name)`, `ledger_entries(id, txn_id, account_id, amount_cents, created_at)` and `payments(idempotency_key text primary key, txn_id, status, response jsonb)`.
2. Write `charge(key, fromAcct, toAcct, cents)` in a transaction: `INSERT INTO payments ... ON CONFLICT (idempotency_key) DO NOTHING`; if it already existed, return the stored response.
3. Otherwise insert two ledger rows (debit negative, credit positive) with the same `txn_id`, and store the response.
4. Add a `node:http` endpoint `POST /charge` reading an `Idempotency-Key` header.
5. Test: send the same request 10 times concurrently with `Promise.all(fetch(...))` and assert one transaction and ten identical responses.
6. Write a reconciliation query `SELECT txn_id FROM ledger_entries GROUP BY txn_id HAVING SUM(amount_cents) <> 0` and assert it returns zero rows; then insert an unbalanced row by hand and watch it appear.
7. In `design.md` list the states of a payment (created, authorized, captured, refunded) and what you do on a timeout from the external PSP.

### Done when

- [ ] Ten concurrent identical requests produce exactly one set of ledger rows.
- [ ] The sum of all ledger amounts is always 0.
- [ ] Reusing a key with a different amount returns an error (add a request hash to detect this).
- [ ] The reconciliation query catches a deliberately broken transaction.

### Stretch

- Add refunds as new compensating entries, never updates.
- Simulate a PSP that times out and show your recovery path.
