---
title: Design Ticket Booking
slug: design-ticket-booking
category: system-design
order: 8
must: false
xp: 10
summary: Sell a fixed inventory of seats to a flash crowd without double-selling, using seat holds with expiry, strong consistency on inventory and a virtual waiting room.
readingMinutes: 14
exercises: []
---

## TL;DR

- Ticket booking is a **contention** problem: a small, fixed inventory (seats) and a huge burst of buyers (a blockbuster opening, IRCTC Tatkal at 10:00). The one rule that cannot break: **never sell the same seat twice**.
- Model the flow as **browse, hold, pay, confirm**. A **hold** (reservation with a TTL, usually 5 to 10 minutes) takes the seat out of circulation while the user pays; if payment fails or the timer expires, the seat is released.
- Seat state is a small state machine: `AVAILABLE -> HELD -> BOOKED`, with `HELD -> AVAILABLE` on expiry. Enforce transitions with an **atomic conditional update**, not read-then-write.
- Reads (seat maps, listings) are cached and eventually consistent; **writes on inventory are strongly consistent** and funnelled to a single authoritative store.
- To survive the stampede, add a **virtual waiting room**, rate limiting, and queue-based admission so the database sees a controlled flow.

## Step 1: Requirements

**Functional**
- Search shows and cities; view a show with its seat map and live availability.
- Select seats, hold them, pay, receive a confirmed booking and e-ticket.
- Cancel and refund; expire abandoned holds.

**Non-functional**
- **Correctness first**: zero double bookings. This is a consistency-over-availability system for the inventory path ([CAP Theorem](/chapters/cap-theorem), [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency)).
- Browsing is highly available and fast (p99 under 200 ms) and may be slightly stale.
- Handle extreme bursts: a hot show can have 1 million users fighting over 500 seats.
- Fairness: first come, first served as far as practical, and bots should not win.

Out of scope unless asked: dynamic pricing, recommendations, theatre-side seat layouts management.

## Step 2: Estimates

Say 10 million DAU, 100 theatres per city, 1,000 cities-ish. Reads dominate: for each booking maybe 100 browses. Average booking rate is tiny (a few hundred per second nationally), but the **peak on one show** is the design driver: 1 million users in 60 seconds is about 17,000 requests per second hitting a few hundred rows. Quick numbers ([Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation)):

- Inventory data: 1,000 theatres x 5 screens x 200 seats x 5 shows/day x 30 days of future shows is about 150 million seat rows, around 15 to 30 GB. It fits comfortably in a single sharded relational database. **Volume is not the problem; contention is.**
- Booking records: 1 million per day at 1 KB is 1 GB per day.

## Step 3: API

```http
GET  /v1/shows/{showId}/seats                  -> seat map + statuses (cached, a few seconds stale)
POST /v1/shows/{showId}/holds                  -> { seatIds: ["A1","A2"] }  -> 201 { holdId, expiresAt } | 409 { unavailable: ["A2"] }
POST /v1/bookings   Idempotency-Key: ...       -> { holdId, paymentMethod } -> 202/201 { bookingId, status }
DELETE /v1/holds/{holdId}                      -> release early
POST /v1/bookings/{id}/cancel
```

The hold call returns `409 Conflict` when any seat is taken; it is all-or-nothing so the user never owns half a group. Booking uses an idempotency key so a double-tap on "Pay" cannot create two bookings ([Idempotency](/chapters/idempotency)).

## Step 4: Data model

```sql
CREATE TABLE show_seat (
  show_id     BIGINT,
  seat_id     TEXT,
  status      TEXT NOT NULL,          -- AVAILABLE | HELD | BOOKED
  hold_id     UUID,
  held_until  TIMESTAMPTZ,
  booking_id  BIGINT,
  version     INT NOT NULL DEFAULT 0,
  PRIMARY KEY (show_id, seat_id)
);
CREATE TABLE booking (
  id BIGINT PRIMARY KEY, user_id BIGINT, show_id BIGINT,
  status TEXT,                         -- PENDING_PAYMENT | CONFIRMED | FAILED | CANCELLED
  amount_cents BIGINT, idempotency_key TEXT UNIQUE
);
```

The primary key `(show_id, seat_id)` means all seats of one show live together and are naturally the shard key ([Sharding & Partitioning](/chapters/sharding-partitioning)): the contention for a hot show is isolated to one shard, and other shows are unaffected.

## Step 5: High-level design

```mermaid
flowchart LR
    U["Client"] --> CDN["CDN (static, show pages)"]
    U --> WR["Waiting room / admission control"]
    WR --> GW["API gateway (rate limit, auth)"]
    GW --> SS["Search / catalog service"]
    GW --> BS["Booking service"]
    SS --> ES[("Search index + cache")]
    BS --> INV[("Inventory DB (sharded by show)")]
    BS --> R[("Redis: seat-map cache, hold TTLs")]
    BS --> PAY["Payment service"]
    PAY --> PSP["Payment provider"]
    PSP -. "webhook" .-> PAY
    PAY --> BS
    BS --> MQ["Queue"]
    MQ --> N["Notification (e-ticket)"]
    MQ --> EXP["Hold expiry worker"]
```

Separate the read path (catalog, seat map from cache) from the write path (holds and bookings against the authoritative inventory DB). See [API Gateway](/chapters/api-gateway) and [CDN & Object Storage](/chapters/cdn-object-storage).

## Step 6: Deep dives

### The core problem: two users click the same seat

The naive code is a race:

```js
// WRONG: read-then-write
const seat = await db.query('SELECT status FROM show_seat WHERE show_id=$1 AND seat_id=$2', [show, id]);
if (seat.status === 'AVAILABLE') await db.query("UPDATE show_seat SET status='HELD' ...");
```

Two requests both read `AVAILABLE` and both write `HELD`. Fix it by making the check and the write one atomic step. Three standard options (see [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking) and [ACID Transactions](/chapters/acid-transactions)):

1. **Conditional update** (simplest and usually best):
```js
const r = await db.query(
  `UPDATE show_seat SET status='HELD', hold_id=$3, held_until=now()+interval '8 minutes'
   WHERE show_id=$1 AND seat_id = ANY($2)
     AND (status='AVAILABLE' OR (status='HELD' AND held_until < now()))`,
  [showId, seatIds, holdId]);
if (r.rowCount !== seatIds.length) { await db.query('ROLLBACK'); throw new Conflict(); }
```
Run it in one transaction; the row count tells you whether you won every seat. Include the expiry clause so an expired hold is reclaimable immediately even if the cleanup worker is late.
2. **Pessimistic lock**: `SELECT ... FOR UPDATE` on the seat rows (ordered by seat id to avoid deadlocks), then update. Correct, but holds row locks during network hops, so keep the transaction short.
3. **Optimistic version check**: `UPDATE ... WHERE version = $v`; retry on zero rows. Good when conflicts are rare, bad when 10,000 users want one seat (everyone retries).

Always order multi-seat locks consistently (sort seat ids) to avoid deadlocks.

### Holds with expiry

A hold is a lease. Two things must be true: it expires on its own, and a stale hold can never block a seat forever.

- Store `held_until` in the row (authoritative) and have a periodic worker release expired holds. Check `held_until < now()` in the conditional update so correctness never depends on the worker's timeliness.
- A Redis key with a TTL (`SET hold:{show}:{seat} holdId NX EX 480`) can act as a fast front for hot shows, taking contention off the SQL database; the SQL row still records the final truth. If Redis is the lock, remember the pitfalls from [Distributed Locking](/chapters/distributed-locking) (failover can lose keys, so always do the final `BOOKED` transition in the database with a conditional write).
- Extend the hold while the user is actively on the payment page, but cap total hold time, otherwise bots can lock inventory indefinitely.

### Payment and confirmation

The sequence is a small [Saga](/chapters/saga-pattern): hold seats, charge, confirm. Failures at each step must have a defined outcome.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant B as Booking service
    participant D as Inventory DB
    participant P as Payment service
    U->>B: POST /holds (A1, A2)
    B->>D: conditional UPDATE to HELD (8 min)
    D-->>B: 2 rows
    B-->>U: holdId, expiresAt
    U->>B: POST /bookings (holdId, key)
    B->>D: create booking PENDING_PAYMENT
    B->>P: charge (idempotent on bookingId)
    P-->>B: success (webhook / response)
    B->>D: UPDATE seats to BOOKED WHERE hold_id = holdId AND status = HELD
    B-->>U: CONFIRMED + ticket
    Note over B,D: payment failed or timer expired: seats go back to AVAILABLE
```

Tricky cases:
- **Payment succeeds after the hold expired and someone else took the seat.** The final `UPDATE ... WHERE hold_id = $h AND status='HELD'` affects zero rows. You must refund automatically and tell the user. To make this rare, set the hold slightly longer than the payment timeout and do not let the payment start if less than about a minute remains.
- **Payment result is unknown** (timeout). Keep the hold alive and resolve through the provider's webhook or a status query before releasing. See [Design Payment System](/chapters/design-payment-system) and [Webhooks](/chapters/webhooks).
- **Duplicate confirmations** are harmless thanks to the idempotent state transition.

### Surviving the stampede

When 1 million people arrive at 10:00:00, no database survives if all reach it.

- **Virtual waiting room**: put users in a queue (a Redis sorted set or a managed service), issue signed tokens at a rate the backend can absorb, and show position. This is explicit [load shedding](/chapters/load-shedding) with good UX.
- **Rate limit** per user, IP and device, and require CAPTCHA or login before the sale ([Rate Limiting](/chapters/rate-limiting)), since bots drive much of the load ([Design Rate Limiter](/chapters/design-rate-limiter)).
- **Cache the seat map** for 1 to 3 seconds in Redis or at the edge; clients poll or get updates via [Server-Sent Events](/chapters/server-sent-events) or [WebSockets](/chapters/websockets-real-time). A stale map just means a user occasionally clicks a seat that is gone, and the hold call returns `409`.
- **Seat-allocation mode** for general admission or "best available": instead of letting users pick among thousands of rows, keep a counter or pre-sharded pools of seats per section and decrement atomically; far less contention than per-row fights.

### Waitlists, cancellations and overbooking

Cancelled seats re-enter `AVAILABLE` and can trigger a notification to a waitlist ([Design Notification System](/chapters/design-notification-system)). Airlines deliberately overbook by statistics; cinemas and trains do not, so treat inventory as hard.

## Step 7: Scaling and bottlenecks

- **Shard inventory by `show_id`** so each show's contention is local. Hot shows get a dedicated shard or a Redis front.
- **Replicas** serve catalog and seat-map reads; never read inventory from a replica to make a booking decision, because [replication lag](/chapters/replication) causes false "available".
- **Hold-expiry** at scale: index `(status, held_until)` and sweep in batches, or use delayed queue messages.
- **Search** is a separate read model (Elasticsearch) fed by [change data capture](/chapters/change-data-capture).
- **Multi-region**: bookings for a venue should be mastered in a single region (strong consistency), with other regions serving reads. See [Multi-Region Deployment](/chapters/multi-region-deployment).

## Real-world examples

- **IRCTC Tatkal** opens at a fixed time and sees enormous bursts; captchas, rate limits, queued payment flows and time-boxed payment sessions are all responses to the same contention problem.
- **BookMyShow** shows a seat map with a short hold timer at checkout; seats you picked are locked for the payment window and released when it ends.
- **Ticketmaster** uses a virtual waiting room ("Queue-it" style) with randomised admission for mega-events.
- **Airlines** use a PNR record and fare buckets, and hold a seat during checkout similarly.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Concurrency control | Conditional update / row lock: simple, strong | Optimistic versioning: cheap but retry storms under contention |
| Hold store | SQL only: single source of truth | Redis front + SQL: higher throughput, more failure modes |
| Hold length | Short: inventory turns over | Long: friendlier checkout, more locked-up seats |
| Admission | Waiting room: protects backend, extra UX | Open door: simpler, falls over on peak |
| Seat map freshness | Cached: cheap, occasional `409` | Real-time: costly, still racy |

## Common pitfalls

- Read-then-write availability checks.
- Relying only on a cleanup job for expiry instead of checking `held_until` in the write.
- Reading from replicas when deciding availability.
- Charging the card before holding the seat, or confirming without re-verifying the hold.
- No idempotency, so retries double-charge or double-book.
- Locking seats in inconsistent order and deadlocking group bookings.
- Letting one hot show's traffic starve the whole database (no sharding or admission control).

## Interview questions

**1. How do you guarantee a seat is never sold twice?**
Make the transition atomic in the single authoritative store: `UPDATE ... WHERE status='AVAILABLE'` and check the affected row count, or lock the rows with `FOR UPDATE`. A unique constraint on `(show_id, seat_id)` on confirmed bookings is a useful last line of defence.

**2. What if the user pays after the hold expired?**
The confirm step fails its conditional update; refund automatically. Reduce the chance by blocking payment start near expiry and keeping holds alive during an in-flight payment.

**3. Redis lock or database lock?**
Redis gives speed and TTLs for hot shows, but it is not a safe sole source of truth; do the final transition in the database. See distributed locking caveats.

**4. How do you handle a million users at the same instant?**
Waiting room, rate limiting, cached reads, sharding by show and a short critical section for writes.

**5. How do you handle group bookings of 4 seats?**
All-or-nothing in one transaction, consistent lock ordering, and a clear `409` listing which seats failed.

**6. Why not make the whole system eventually consistent?**
Because inventory is a hard invariant; stale reads are acceptable for browsing but not for allocation.

## Further reading

- [Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking), [Distributed Locking](/chapters/distributed-locking), [Saga Pattern](/chapters/saga-pattern), [Design Payment System](/chapters/design-payment-system).
- PostgreSQL docs on `SELECT ... FOR UPDATE SKIP LOCKED`; Alex Xu, *System Design Interview Vol. 2*, hotel reservation system.

## Hands-on practice

Prevent double-booking seats in Postgres under concurrent load, comparing pessimistic locking, optimistic versioning, and a hold-with-expiry. It exercises the chapter's core concurrency problem.

### Setup

```bash
docker run -d --name sd-pg -e POSTGRES_PASSWORD=pw -p 5433:5432 postgres:17
mkdir sd-lab && cd sd-lab && npm init -y && npm install pg
```

Use `postgres://postgres:pw@localhost:5433/postgres` as the connection string. Node.js 24 is assumed.

### Steps

1. Create `seats(id, event_id, status text, held_until timestamptz, version int)` and insert 100 seats as `AVAILABLE`.
2. Write `bookNaive(seatId)`: SELECT status, then UPDATE if available, in separate statements. Fire 50 concurrent bookings of the same seat with `Promise.all` and count successes (expect more than 1).
3. Fix it with `SELECT ... FOR UPDATE` in a transaction; re-run and expect exactly 1 success.
4. Implement the optimistic version: `UPDATE seats SET status='BOOKED', version=version+1 WHERE id=$1 AND status='AVAILABLE' AND version=$2`, and check `rowCount`.
5. Implement `hold(seatId, userId)` setting `status='HELD'` and `held_until=now()+interval '5 minutes'`, plus a query that treats expired holds as available.
6. Run a mini flash sale: 500 users, 100 seats; assert 100 distinct seats booked and no seat twice.
7. In `design.md` write what you would add for a waiting room (queue) in front of the database.

### Done when

- [ ] The naive version shows the race (more than one success) at least once.
- [ ] The locked and optimistic versions both allow exactly one winner per seat.
- [ ] Expired holds become bookable again without a cleanup job.
- [ ] Flash-sale test: 100 booked, 400 rejected, no duplicates.

### Stretch

- Use `SKIP LOCKED` to let users grab any available seat quickly.
- Measure throughput of the three strategies and chart them in a table.
