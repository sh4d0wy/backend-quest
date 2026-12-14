---
title: Design Food Delivery (Swiggy, Zomato)
slug: design-food-delivery
category: system-design
order: 16
must: false
xp: 10
summary: "Design a three-sided food delivery marketplace: restaurant search, order lifecycle, delivery partner dispatch, live tracking and ETA."
readingMinutes: 15
exercises: []
---

## TL;DR

- Food delivery is a **three-sided marketplace**: customers, restaurants and delivery partners. Unlike a ride app, an order has a **long, multi-actor lifecycle** (placed, paid, accepted, prepared, picked up, delivered) that is best modelled as a **state machine** with events.
- Four subsystems carry the design: **discovery** (geo-aware restaurant search and menus, read-heavy and cacheable), **ordering and payment** (transactional, idempotent), **dispatch** (assign a partner, often batching orders), and **tracking and ETA** (high-frequency location streams).
- Use **database transactions** where money and inventory change, **events** (Kafka) to fan the order lifecycle out to notifications, dispatch, analytics and billing, and a **sagas / outbox** approach for cross-service steps.
- Location is handled with a **geospatial index** (geohash, S2 or H3 cells) held in memory plus a stream of partner pings; customer tracking uses push (WebSocket or SSE).
- Peak-hour load is extremely spiky (lunch, dinner, rain, match nights). Plan for **load shedding, autoscaling, and graceful degradation**.

## 1. Requirements

Walk through the [System Design Interview Framework](/chapters/system-design-interview-framework): clarify scope first, then the numbers, API, data, design, deep dives.

**Functional**
- Customers search or browse **nearby restaurants** and view menus, with live availability and price.
- Place an order (cart, address, payment), see status, and **track the delivery partner live**.
- Restaurants receive, accept or reject orders, and mark them ready.
- Delivery partners go online, receive offers, accept, pick up and deliver.
- Notifications at each step; ratings; refunds and cancellations.

**Non-functional**
- **Low-latency discovery** (under 300 ms) since it is the browse-heavy part.
- **Order placement must be correct**: no double charge, no lost order, no duplicate order on retry.
- **High availability** at meal-time peaks, with a **consistency** requirement on the order and payment path.
- Accurate **ETAs** (a core product feature).
- Scale across many cities; data is naturally partitioned by geography.

**Out of scope here**: restaurant onboarding, ads, loyalty, grocery/quick commerce (similar with stocked inventory), detailed routing algorithms.

## 2. Estimates

Back-of-the-envelope ([Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation)):

- 20 million orders/day nationally. Average 230 orders/s, but demand is concentrated in two peaks (say 3 hours each carrying 60 % of orders): peak is about 20 M x 0.6 / 10,800 s, about **1,100 orders/s**; plan for 2-3x headroom.
- Browse to order ratio about 50:1, so discovery is roughly **50,000 read QPS** at peak.
- 500,000 active delivery partners at peak, pinging location every 4 seconds: about **125,000 location writes/s**. That is the largest write stream by far, but each is a tiny, overwritable record (about 50 bytes), so about 6 MB/s.
- Storage: an order is about 2-5 KB with line items; 20 M/day x 3 KB = 60 GB/day, about 22 TB/year. Fits a sharded relational database plus archival to cheaper storage.
- Menus: 500,000 restaurants x 100 items x 1 KB = 50 GB. Small enough to cache almost entirely.

## 3. API

```
GET  /v1/restaurants?lat=..&lng=..&cuisine=..&cursor=..     // nearby, filtered, ranked
GET  /v1/restaurants/{id}/menu
POST /v1/orders                         // Idempotency-Key header required
     { "restaurantId", "items":[{"itemId","qty","options"}], "addressId", "paymentMethodId" }
GET  /v1/orders/{id}                    // state + ETA + partner info
POST /v1/orders/{id}/cancel
GET  /v1/orders/{id}/track              // SSE or WebSocket stream of partner location + status

// Restaurant app
POST /v1/restaurant/orders/{id}/accept | reject | ready

// Partner app
PUT  /v1/partners/{id}/location         { "lat", "lng", "ts" }   // batched, high rate
POST /v1/partner/offers/{offerId}/accept
POST /v1/partner/orders/{id}/pickup | deliver
```

`POST /v1/orders` must be idempotent: mobile networks retry, and a double-tap must not create two orders or two charges ([Idempotency](/chapters/idempotency)). Pagination of the restaurant list uses cursors ([Pagination](/chapters/pagination)).

## 4. Data model

Relational for the transactional core ([SQL vs NoSQL](/chapters/sql-vs-nosql), [Data Modeling and Schema Design](/chapters/data-modeling-schema-design)):

| Table | Key fields |
|---|---|
| `restaurants` | id, name, lat, lng, cuisines, open_hours, status, rating |
| `menu_items` | id, restaurant_id, name, price, available, options |
| `orders` | id, customer_id, restaurant_id, partner_id, status, total, payment_status, placed_at, version |
| `order_items` | order_id, item_id, name_snapshot, price_snapshot, qty |
| `order_events` | order_id, from_status, to_status, actor, at (append-only history) |
| `partners` | id, status (offline/idle/busy), vehicle, current_zone |
| `payments` | id, order_id, idempotency_key, amount, status, provider_ref |

Notes: **snapshot the price and name** into `order_items`, so later menu edits do not change past orders. Shard `orders` by customer or by city+time, depending on dominant access ([Sharding and Partitioning](/chapters/sharding-partitioning)). **Live partner locations are not stored in the database as rows to update**: keep the latest position in an in-memory store (Redis geo or a purpose-built service) with a TTL, and archive a sampled trail to a log or time-series store for analytics.

## 5. High-level design

```mermaid
flowchart TB
    CA[Customer app] --> GW[API gateway]
    RA[Restaurant app] --> GW
    PA[Partner app] --> GW
    GW --> Disc[Discovery service]
    GW --> Ord[Order service]
    GW --> Track[Tracking service]
    GW --> Loc[Location service]
    Disc --> ES[(Search index<br/>Elasticsearch)]
    Disc --> MenuC[(Menu cache)]
    Ord --> ODB[(Orders DB<br/>sharded SQL)]
    Ord --> Pay[Payment service]
    Ord --> Bus[[Event bus<br/>Kafka]]
    Loc --> Geo[(In-memory geo index<br/>cells + TTL)]
    Bus --> Disp[Dispatch service]
    Bus --> Notif[Notification service]
    Bus --> Eta[ETA service]
    Bus --> DW[(Analytics / billing)]
    Disp --> Geo
    Disp --> Bus
    Track --> Geo
    Track --> CA
```
*Figure: synchronous services for browse and order placement; an event bus carries the order lifecycle to dispatch, notifications, ETA and analytics.*

The [API gateway](/chapters/api-gateway) handles auth and routing. Services are separated along ownership lines (see [Monolith vs Microservices](/chapters/monolith-vs-microservices); a modular monolith is a fine starting point). The [event-driven](/chapters/event-driven-architecture) backbone decouples the order from everything that reacts to it.

## 6. Deep dives

### 6.1 Restaurant discovery

Query: "restaurants within about 5 km delivering to my address that are open, ranked." Combine:

1. **Geo filter**: index restaurants by cell (geohash/S2/H3). A query computes the cells covering the delivery radius and gathers candidates. Better than "distance from restaurant to user", model **serviceability**: each restaurant has a delivery polygon or radius that shrinks when partner supply is low or the kitchen is busy.
2. **Search and filter**: Elasticsearch (or similar) for text, cuisine and filters; ranking blends rating, delivery time, popularity, price and personalization.
3. **Dynamic state** (open, busy, paused, item out of stock) changes often. Keep it in a fast store and overlay it on the (slowly changing) search result, rather than reindexing on each change.
4. **Caching**: menus and static restaurant data cache well ([Caching Strategies](/chapters/caching-strategies), [Distributed Caching](/chapters/distributed-caching)); results can be cached per geo-cell and cuisine for a short TTL, since many users in one neighborhood issue the same query. Invalidate menu caches on change ([Cache Invalidation and TTL](/chapters/cache-invalidation-ttl)).

### 6.2 Placing an order: the critical path

Steps: validate cart (items available, prices current, restaurant open and in range), compute total (taxes, fees, discounts), create the order, authorize payment, notify the restaurant.

```mermaid
sequenceDiagram
    participant C as Customer
    participant O as Order service
    participant P as Payment service
    participant R as Restaurant app
    participant B as Event bus
    C->>O: POST /orders (Idempotency-Key)
    O->>O: validate cart, price, serviceability
    O->>O: insert order PENDING_PAYMENT
    O->>P: authorize(amount, key)
    P-->>O: authorized
    O->>O: order -> PLACED (same tx writes outbox row)
    O-->>C: 201 order id, status
    O->>B: OrderPlaced (via outbox relay)
    B->>R: push new order
    R->>O: accept (within SLA window)
    O->>B: OrderAccepted
```
*Figure: the order is persisted first, payment authorized, and the event published reliably through an outbox.*

- **Idempotency**: key stored with the order; a retry returns the existing order ([Idempotency](/chapters/idempotency)).
- **Payment**: authorize (hold) at order time, **capture** at delivery or when the restaurant accepts; refunds if rejected. A failure between steps is a classic distributed-transaction problem, solved with a **saga** with compensations (void the authorization, cancel the order) rather than 2PC ([Saga Pattern](/chapters/saga-pattern), [Two-Phase Commit](/chapters/two-phase-commit)). Details in [Design Payment System](/chapters/design-payment-system).
- **Publishing the event**: write the `OrderPlaced` event to an outbox table in the same DB transaction as the order, and let a relay publish to Kafka ([Transactional Outbox](/chapters/transactional-outbox)). Otherwise a crash between commit and publish loses the restaurant notification.
- **Restaurant timeout**: if the restaurant does not accept within N minutes, auto-cancel and refund, driven by a delayed job or timer queue ([Async Processing and Background Jobs](/chapters/async-processing-background-jobs)).

### 6.3 The order state machine

```mermaid
stateDiagram-v2
    [*] --> PendingPayment
    PendingPayment --> Placed: payment authorized
    PendingPayment --> Cancelled: payment failed
    Placed --> Accepted: restaurant accepts
    Placed --> Cancelled: rejected / timeout
    Accepted --> Preparing
    Preparing --> Ready
    Ready --> PickedUp: partner collects
    PickedUp --> Delivered
    Accepted --> Cancelled: customer cancel (fees)
    Delivered --> [*]
    Cancelled --> [*]
```
*Figure: legal transitions only; anything else is rejected.*

Enforce transitions in one place, with **optimistic locking** (`UPDATE orders SET status=$new, version=version+1 WHERE id=$id AND status=$expected`), so a late "rider delivered" event cannot overwrite a cancellation ([Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking)). Append each transition to `order_events` for audit and for support tooling. Concurrency matters: customer cancel, restaurant accept and partner events arrive from different devices at nearly the same time.

```js
const NEXT = {
  PENDING_PAYMENT: ["PLACED", "CANCELLED"],
  PLACED: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["PREPARING", "CANCELLED"],
  PREPARING: ["READY"],
  READY: ["PICKED_UP"],
  PICKED_UP: ["DELIVERED"],
};

// Compare-and-set style transition; `db.update` returns affected row count.
async function transition(db, orderId, from, to) {
  if (!(NEXT[from] || []).includes(to)) throw new Error(`illegal ${from} -> ${to}`);
  const n = await db.update(
    "UPDATE orders SET status=$1, version=version+1 WHERE id=$2 AND status=$3",
    [to, orderId, from]
  );
  if (n === 0) throw new Error("conflict: order changed concurrently");
}
```

### 6.4 Dispatch: assigning a delivery partner

When the order is accepted (or slightly before, based on prep time), find a partner so that arrival at the restaurant coincides with the food being ready.

- **Candidates**: query the in-memory geo index for idle (or nearly-finished) partners in cells near the restaurant. Partner state (`idle`, `busy`, `offline`) comes from the location service.
- **Scoring**: pickup distance and ETA, partner's current load, rating, fairness (spread earnings), and the customer's drop-off location.
- **Offer protocol**: send the offer to the best partner with a short timeout (10-20 s); on decline or timeout, offer to the next. Avoid sending the same order to many partners at once (race for acceptance) unless the market is thin; use an **atomic claim** (compare-and-set on the order's `partner_id`) so only one wins.
- **Batching and global optimization**: rather than greedily matching each order, collect orders for a short window (for example 10-30 s) and solve an **assignment problem** across all open orders and available partners, possibly bundling two orders from nearby restaurants to the same area. This improves cost, at the price of added latency.
- Comparison with ride-hailing, which is simpler because there is no prep time: [Design Uber / Ride Matching](/chapters/design-ride-matching).

### 6.5 Live location and tracking

Partner apps send a ping every 3-5 seconds (adaptive: slower when stationary, battery-aware). The location service:

1. Receives batched pings via a lightweight endpoint (or MQTT/gRPC stream, see [gRPC](/chapters/grpc)).
2. Updates the **latest position** in an in-memory geo structure keyed by partner ID and cell, with a TTL so crashed apps disappear.
3. Appends the ping to a Kafka topic for trails, ETA models and fraud checks ([Message Queues and Kafka Basics](/chapters/message-queues-kafka-basics)).

The customer's tracking screen subscribes to **push**: [WebSocket](/chapters/websockets-real-time) or [Server-Sent Events](/chapters/server-sent-events) are the standard choices, with [long polling](/chapters/long-polling) as the fallback. Fan-out is tiny (one partner to one customer), so the tracking service can be a simple stateful gateway that maps `orderId -> connection` and subscribes to that partner's updates; sticky routing or a pub/sub layer (Redis, Kafka) delivers messages to whichever gateway holds the connection ([Pub-Sub Pattern](/chapters/pub-sub-pattern)). Throttle updates to the client (every 5 s, and snap to route on the map client-side).

### 6.6 ETA estimation

Total ETA = time for restaurant to prepare (or remaining) + partner travel to restaurant + wait + travel to customer. Components:

- **Prep time**: learned per restaurant, per time of day, and per order size, from history; updated by the "ready" signal.
- **Travel time**: map routing with live traffic (a third-party or in-house routing engine) plus a correction model from historical actual delivery times.
- **Queueing**: if no partner is free, add expected wait.
Surface it as a range, recompute on state changes, and monitor ETA error (predicted minus actual) as a core product metric. The ML detail is beyond a typical interview; stating the decomposition and feedback loop is enough.

### 6.7 Notifications

Every transition publishes an event; a notification service consumes it and sends push, SMS or WhatsApp per user preference, with dedup and rate limits ([Design Notification System](/chapters/design-notification-system)). Consumers must be idempotent because the bus is at-least-once ([Delivery Guarantees and Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers)).

## 7. Scaling and bottlenecks

- **Geographic partitioning**: a Mumbai order never needs Delhi data. Partition databases, geo indexes and dispatch workers by city or zone; this contains hotspots and failures ([Sharding and Partitioning](/chapters/sharding-partitioning)).
- **Peak load**: queue-based absorption for non-critical work; autoscale stateless tiers ([Autoscaling](/chapters/autoscaling)); shed low-priority traffic first (recommendations, ads) and keep the order path alive ([Load Shedding](/chapters/load-shedding), [Graceful Degradation](/chapters/graceful-degradation)). If supply is low, **dynamically pause** restaurants or raise fees (surge pricing) to balance the marketplace.
- **Hot restaurants**: a viral restaurant creates a burst on one menu key and one kitchen. Cache the menu aggressively; throttle order intake per restaurant (a capacity limit), consistent with [Rate Limiting](/chapters/rate-limiting).
- **Location write volume**: in-memory store, sharded by cell/city, with batching.
- **Failures**: Payment provider down -> allow cash-on-delivery or retry; restaurant app offline -> fall back to phone call or auto-cancel; partner app drops -> reassign. Protect downstream calls with timeouts and circuit breakers ([Timeouts, Retries and Circuit Breakers](/chapters/timeouts-retries-circuit-breakers)).
- **Observability**: order funnel conversion, time-in-state, offer acceptance rate, ETA error, and p99 latencies, with alerts on SLOs ([SLOs, SLAs and Alerting](/chapters/slos-slas-alerting)).

## Real-world examples

- **Swiggy and Zomato** (India), **DoorDash** and **Uber Eats** (global) run this model; DoorDash has published detailed engineering posts on its dispatch optimization (batched assignment solved as an optimization problem) and ETA modelling.
- **Uber** open-sourced **H3**, a hexagonal geospatial index, used for supply/demand and surge pricing zones.
- Many of these companies started as a monolith and moved to services by domain (orders, payments, dispatch, search) as teams grew.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Dispatch | Greedy per-order matching: low latency, simple | Batched global assignment: lower total cost, small added delay |
| Offers | One partner at a time: no races, slower | Broadcast to several: faster, needs atomic claim and wasted offers |
| Cross-service order flow | Saga with compensations: available, eventually consistent | 2PC: atomic, blocking and fragile |
| Tracking transport | WebSocket: bidirectional, more connection state | SSE or polling: simpler, one-way or less real time |
| Location store | In-memory with TTL: fast, may lose last seconds on crash | Durable DB: safe, far too slow and costly per write |
| Menu freshness | Long cache TTL: cheap | Event-driven invalidation: fresh, more plumbing |

## Common pitfalls

- Not making order creation idempotent: double orders and double charges on flaky mobile networks.
- Publishing events outside the DB transaction (dual write) and losing them.
- Updating partner location rows in the main SQL database at 100k+ writes per second.
- Letting any event set any state; a delayed "delivered" event overrides a refund.
- Using current menu prices when displaying past orders; snapshot at order time.
- Ignoring the supply side: matching logic that starves partners or leaves orders unassigned at peak.
- Computing distance as a straight line instead of road distance and serviceability.
- Treating the restaurant as always reliable; build timeouts, auto-reject and capacity controls.

## Interview questions

### Q: How do you make sure an order is not created twice?

An idempotency key sent by the client on `POST /orders`, stored with a unique constraint alongside the order. A retry with the same key returns the original order; payment calls also carry a key derived from it so the provider does not double-charge.

### Q: How do you coordinate order, payment and restaurant notification without distributed transactions?

A saga. The order service persists the order (`PENDING_PAYMENT`), calls payment, then moves to `PLACED` and writes an outbox event in the same transaction. A relay publishes it; the restaurant service consumes it. If a later step fails (restaurant rejects), a compensating action voids the payment and cancels the order.

### Q: How would you store and query live partner locations?

Keep the latest position per partner in an in-memory geo index (cells via geohash/S2/H3, or Redis GEO) sharded by city, with a TTL. Queries for nearby idle partners use the cell and its neighbors. Stream all pings to Kafka for analytics. Do not write each ping to a relational table.

### Q: How does dispatch pick a partner?

Find idle or soon-free partners near the restaurant via the geo index, score by pickup ETA, load, rating and fairness, and offer sequentially with short timeouts, claiming atomically. At scale, batch orders in short windows and solve an assignment problem across the whole pool, possibly bundling orders.

### Q: How do customers see live tracking?

The tracking service holds a WebSocket or SSE connection per active order and forwards partner location updates received through a pub/sub layer keyed by order or partner. Updates are throttled to a few seconds, and the client animates between points.

### Q: How do you handle the dinner-time spike?

Autoscale stateless services, absorb non-critical work in queues, cache discovery and menus, rate limit per restaurant, shed low-priority features first, and manage supply and demand through dynamic radius, fees, and restaurant pausing. Partition by city so a hot city does not affect others.

### Q: What if a partner cancels after pickup, or the restaurant marks an order ready but no partner exists?

Both are state-machine events with policy. Partner drops: reassign (from the last known location, expediting priority) and notify the customer of the delay. No partner: widen the search radius, increase incentive, extend the ETA, and ultimately cancel with refund after a threshold. Each outcome is a defined transition, logged in `order_events`.

### Q: Which consistency does each part need?

Order and payment state: strong consistency within the order's shard (single-row transactions, optimistic locking). Menus and discovery: eventual consistency is fine, with short cache TTLs. Locations: best effort, latest-wins. See [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency).

## Further reading

- DoorDash Engineering Blog, posts on dispatch ("DeepRed"), ETA prediction and the marketplace architecture.
- Uber Engineering, "H3: Uber's Hexagonal Hierarchical Spatial Index".
- Swiggy Bytes (Swiggy engineering blog), posts on order management, delivery partner assignment and ETA.
- Chris Richardson, *Microservices Patterns*, saga and transactional outbox chapters.
- Alex Xu, *System Design Interview Vol. 2*, chapters on proximity service and nearby friends.

## Hands-on practice

Model the order lifecycle of a food-delivery platform as an explicit state machine with Postgres, so illegal transitions are rejected and every transition is recorded. It exercises the chapter's order state machine, idempotent status updates, and the audit trail.

### Setup

```bash
docker run -d --name sd-pg -e POSTGRES_PASSWORD=pw -p 5433:5432 postgres:17
mkdir sd-lab && cd sd-lab && npm init -y && npm install pg
```

Use `postgres://postgres:pw@localhost:5433/postgres` as the connection string. Node.js 24 is assumed.

### Steps

1. Create tables `orders(id, status, version)` and `order_events(id, order_id, from_status, to_status, created_at)`.
2. Define the allowed transitions as a JS object: `PLACED -> ACCEPTED|REJECTED`, `ACCEPTED -> PREPARING -> READY -> PICKED_UP -> DELIVERED`, with `CANCELLED` allowed from early states.
3. Write `transition(orderId, to, expectedVersion)` that runs `UPDATE orders SET status=$1, version=version+1 WHERE id=$2 AND version=$3 AND status = ANY($4)` and inserts the event in the same transaction.
4. Throw a distinct error when zero rows are updated (stale version or illegal transition).
5. Write a `node:test` that fires `ACCEPTED` from two concurrent callers with the same expected version and asserts exactly one succeeds.
6. Add a naive dispatcher: pick the nearest of 5 hard-coded couriers by Euclidean distance and note in `design.md` what a geospatial index would replace.

### Done when

- [ ] Illegal jumps (for example `PLACED -> DELIVERED`) are rejected.
- [ ] The concurrent-update test passes every run (run it 20 times).
- [ ] `order_events` contains one row per successful transition, in order.
- [ ] `design.md` lists what happens if the courier app retries a request after a timeout.

### Stretch

- Add an `Idempotency-Key` column on events so retries are no-ops.
- Add an ETA estimator and list its inputs.
