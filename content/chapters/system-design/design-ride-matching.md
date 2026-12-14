---
title: Design Uber / Ride Matching
slug: design-ride-matching
category: system-design
order: 9
must: false
xp: 10
summary: Ingest millions of moving driver locations, index them geospatially, match each rider to a nearby driver, and keep trip state correct under failures.
readingMinutes: 14
exercises: []
---

## TL;DR

- Ride matching is a **geospatial, real-time** problem: drivers stream GPS updates every few seconds, riders request a ride, and the system must find nearby available drivers and assign exactly one, within seconds.
- The core data structure is a **spatial index**: geohash, S2 or H3 cells. A location maps to a cell ID; "drivers near me" becomes "drivers in my cell and the neighbouring cells".
- Driver locations are **ephemeral, write-heavy, and tolerant of loss**, so keep them in memory (Redis or a sharded in-memory service), not in the transactional database.
- Matching is a **dispatch** problem: pick a candidate, offer the trip with a timeout, handle accept/decline, and guarantee that a driver is never assigned two trips and a rider never gets two drivers.
- Trip state (requested, matched, started, completed) lives in a durable, strongly consistent store and is driven by a state machine; location streams and ETAs are separate, eventually consistent systems.

## Step 1: Requirements

**Functional**
- Rider requests a ride from A to B; sees fare estimate and ETA.
- System finds a nearby driver, offers the trip, driver accepts or declines.
- Both sides see live location during pickup and the trip; trip ends with payment.
- Drivers go online/offline and share location continuously.

**Non-functional**
- Match latency of a few seconds; location display lag under about 5 seconds.
- High availability for the request/match path; location data may be approximate and briefly stale.
- **Consistency where it matters**: a driver cannot be on two trips; a trip has one driver.
- Scale: city-level hot spots, surge during rain or concerts.

Out of scope: pricing algorithms, pooling, driver onboarding. Mention them as extensions.

## Step 2: Estimates

Use the method from [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation). Assume 1 million online drivers globally during peak and a location ping every 4 seconds.

- Location writes: 1M / 4 s = **250,000 writes per second**. Each is about 50 bytes (driver id, lat, lng, heading, timestamp), so 12.5 MB/s. Tiny in bandwidth, heavy in write rate.
- Trips: 20 million per day is about 230 per second on average, perhaps 1,000 to 2,000 at peak. A relational database handles this easily.
- Trip location history (for receipts, safety, disputes): 250,000 writes/s of pings while on trip would be archived in batches to a log or object store, not the main database.

Conclusion: location ingestion is the throughput challenge; trip management is the correctness challenge.

## Step 3: API

```http
POST /v1/drivers/me/location      { lat, lng, heading, ts }        (or a persistent WebSocket / MQTT stream)
POST /v1/drivers/me/status        { online: true }
POST /v1/rides                    { pickup, dropoff, productType }  Idempotency-Key  -> 202 { rideId }
GET  /v1/rides/{id}                -> state, driver, ETA
POST /v1/rides/{id}/offer/accept  (driver)   |  /decline
POST /v1/rides/{id}/cancel
```

For live updates use a persistent connection ([WebSockets](/chapters/websockets-real-time)) in both directions: drivers push locations and receive offers, riders receive driver position. Push notifications are the fallback when the app is backgrounded ([Design Notification System](/chapters/design-notification-system)). Requesting a ride must be idempotent: a double tap must not create two rides ([Idempotency](/chapters/idempotency)).

## Step 4: Data model

| Data | Store | Why |
|---|---|---|
| Driver live location (id, cell, lat/lng, status, ts) | In-memory: Redis or custom sharded service | Huge write rate; only the latest value matters; loss is fine, the next ping heals it |
| Trip (id, rider, driver, state, pickup, dropoff, fare) | Relational DB, sharded by trip or rider | Needs transactions, strong consistency |
| Driver/rider profiles | Relational or document DB | Normal CRUD ([SQL vs NoSQL](/chapters/sql-vs-nosql)) |
| Location history | Kafka, then object storage / columnar store | Append-only, analytics and disputes |

## Step 5: Geospatial indexing

Latitude/longitude cannot be indexed efficiently by a simple B-tree for "within 2 km" queries. Options:

- **Geohash**: interleave lat/lng bits into a base-32 string; a longer shared prefix means closer (mostly). Easy to store as a key. Weakness: cells at a boundary are neighbours in space but have unrelated prefixes, so you must query the 8 adjacent cells, and cells are rectangles whose size varies with latitude.
- **S2** (Google): maps the sphere to a hierarchy of cells via a Hilbert curve; good locality, uniform-ish cell shapes, supports covering a region with a set of cells.
- **H3** (Uber): hexagonal grid; every neighbour is equidistant, which suits "ring of cells around a point" queries and surge pricing by area.
- **Quadtree**: adaptive; subdivide dense areas more. Good in a single process but harder to distribute and update at 250k writes per second.

A practical design: pick a cell resolution of roughly 1 km edge (e.g. H3 resolution 8 or 9). Maintain `cell -> set of driver ids`. A driver ping moves the driver between sets if the cell changed. A search starts in the rider's cell and expands ring by ring until enough candidates are found or the radius cap is reached. Then compute real distance (or road ETA) for the shortlist.

## Step 6: High-level design

```mermaid
flowchart LR
    D["Driver app"] -- "location stream (WebSocket/MQTT)" --> LG["Location gateway"]
    LG --> LS["Location service (in-memory geo index, sharded by cell)"]
    LG --> K["Kafka: location events"]
    K --> HIST[("History store / analytics")]
    R["Rider app"] --> API["API gateway"]
    API --> RS["Ride service (trip state machine)"]
    RS --> TDB[("Trip DB")]
    RS --> MS["Matching / dispatch service"]
    MS --> LS
    MS --> ETA["ETA / routing service"]
    MS --> OFF["Offer delivery (push / socket)"]
    OFF --> D
    RS --> PAY["Payment service"]
```

Flow: the rider requests; Ride service creates a trip in `REQUESTED`; Matching queries the location service for nearby available drivers, ranks them (ETA, rating, acceptance rate), sends an offer to the best; if accepted the trip moves to `MATCHED`; the live location is relayed to the rider.

## Step 7: Deep dives

### Ingesting location at scale

Each driver keeps one connection to a gateway that authenticates, validates and forwards pings. The gateway writes the latest position to the location service (an in-memory map keyed by driver) and appends to a Kafka topic for history ([Kafka Basics](/chapters/message-queues-kafka-basics)). Shard the geo index by **cell prefix** (so queries for a city touch few shards) with consistent hashing of cells to nodes ([Consistent Hashing](/chapters/consistent-hashing)). Because only the latest location matters, expire entries with a TTL (say 30 seconds): a driver whose app died disappears automatically. Reduce write load by sending a ping less often when the driver is stationary, or batching on the client.

Hot cells (an airport, a stadium) concentrate load. Split dense cells into finer resolution, or shard by cell plus driver-id hash. See [Hot Keys](/chapters/hot-keys).

### Matching: assigning exactly one driver

A simple, effective protocol is **sequential offers**:

1. Candidates = available drivers in nearby cells, sorted by ETA.
2. Offer to the top candidate with a 10-second timeout. Mark that driver `OFFERED` so no other trip offers them simultaneously.
3. On accept: transition atomically. On decline or timeout: release the driver and offer to the next.

The race to prevent is two ride requests choosing the same driver. Use an **atomic claim** on the driver: for instance a Redis Lua script or conditional write `status: AVAILABLE -> OFFERED(tripId, expiresAt)`. Only one request wins; the loser moves to the next candidate. This is the same lease pattern as seat holds in [Design Ticket Booking](/chapters/design-ticket-booking), and lock caveats in [Distributed Locking](/chapters/distributed-locking) apply.

```js
// atomic claim in Redis (Lua), run via EVAL
// KEYS[1] = driver:{id}:state   ARGV[1] = tripId  ARGV[2] = ttlSeconds
// if the driver is AVAILABLE, set OFFERED with expiry, else fail
const claim = `
  if redis.call('GET', KEYS[1]) == 'AVAILABLE' then
    redis.call('SET', KEYS[1], 'OFFERED:' .. ARGV[1], 'EX', ARGV[2])
    return 1
  end
  return 0`;
```

(The `EX` expiry on an `OFFERED` key means an unanswered offer frees the driver; production code keeps the "available" set separately so expiry returns the driver to the pool.)

A global optimum is better than greedy per-rider choice: Uber and Lyft batch requests over a short window (a couple of seconds) and solve an assignment problem across all riders and drivers in an area, minimising total wait. The greedy version is the right first answer in an interview; mention batching as the improvement.

### Trip state machine

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> OFFERED: candidate selected
    OFFERED --> REQUESTED: declined / timeout
    OFFERED --> MATCHED: driver accepts
    REQUESTED --> CANCELLED: rider cancels / no drivers
    MATCHED --> CANCELLED: cancel (fee rules)
    MATCHED --> ARRIVED: driver at pickup
    ARRIVED --> IN_PROGRESS: trip starts
    IN_PROGRESS --> COMPLETED: trip ends
    COMPLETED --> [*]
    CANCELLED --> [*]
```

Persist every transition in the trip DB with a conditional update (`WHERE state = 'OFFERED'`), so concurrent or repeated events (driver double-taps accept, rider cancels at the same instant) cannot corrupt state. The outcome of conflicting events is deterministic: whichever commits first wins and the other gets a clear error. Emit each transition as an event via the [Transactional Outbox](/chapters/transactional-outbox) to drive notifications, pricing and analytics.

### ETA and routing

Straight-line distance misleads (rivers, one-way streets). Pre-filter candidates by geo distance, then call a routing service that uses a road graph with live traffic for the top 5 to 10. ETA is expensive, so rank cheaply first, then refine. Cache ETAs per cell pair for a few seconds.

### Surge pricing

Count requests and available drivers per cell in a sliding window (stream processing, see [Stream Processing](/chapters/stream-processing)); the ratio sets a multiplier that smooths across neighbouring cells. It is eventually consistent by nature.

### Failure handling

- **Driver app crash mid-trip**: heartbeats and last-known-location let the trip continue; the rider's app shows the last position. Reconnect restores state from the trip DB, which is the source of truth.
- **Matching service crash**: offers have expiries stored with the driver claim, so a restarted dispatcher recovers: stale `OFFERED` claims time out and the trip, still in `REQUESTED`, is retried by a sweeper.
- **Location service node loss**: data rebuilds within one ping interval because drivers keep sending. This is why in-memory with no persistence is fine here.
- **Payment** at the end is its own flow; see [Design Payment System](/chapters/design-payment-system).

## Step 8: Scaling and bottlenecks

- Partition everything by **geography**: a city or region is its own deployment unit (cell-based architecture), so a failure in one city does not spill over, and cross-city queries are rare.
- Location service scales by adding shards for cells; use rebalancing with consistent hashing.
- Trip DB shards by trip id; rider and driver "active trip" lookups use a small index or cache.
- Connection fan-in: millions of persistent connections need many gateway instances with a connection registry (which gateway holds which driver) so offers can be routed. See [Load Balancing](/chapters/load-balancing).
- Use [graceful degradation](/chapters/graceful-degradation): if ETA service is slow, fall back to straight-line estimates rather than failing the request.

## Real-world examples

- **Uber** publicly describes H3 hexagonal indexing for dispatch, surge and analytics, and a dispatch system (formerly "DISCO") that batches matching, built on a ring-based sharded service (Ringpop) for geo-sharding.
- **Lyft** uses S2/geohash-like indexing and a similar sequential offer flow.
- **Ola and Rapido** apply the same pattern with cost-sensitive adaptations: auto-rickshaws and bike taxis, SMS or low-bandwidth fallbacks and heavy city-level sharding for Indian traffic and network conditions.
- **Redis** `GEOADD`/`GEOSEARCH` provides a ready-made geo index (it stores coordinates in a sorted set using a geohash score), useful for a first version.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Index | Geohash/H3 grid: simple, shardable | Quadtree: adaptive, harder to distribute |
| Matching | Greedy nearest: simple, low latency | Batched global assignment: better overall wait, more complex |
| Location store | In-memory only: fast, lossy | Durable DB: expensive at 250k writes/s for little value |
| Offer style | Sequential: easy fairness | Broadcast to several: faster accept, drivers see "stolen" trips |
| Transport | WebSocket/MQTT: low latency | HTTP polling: simple, heavier on battery and servers |

## Common pitfalls

- Storing every ping in the main transactional database.
- Searching only the rider's own cell and missing a driver just across the boundary.
- Assigning a driver without an atomic claim, so two riders get the same car.
- No timeouts on offers, so one unresponsive driver stalls the match.
- Trusting GPS blindly (jumps, spoofing); smooth and validate.
- Using straight-line distance for final ranking.
- One global deployment, so a regional spike or failure becomes global.

## Interview questions

**1. How do you find the nearest drivers quickly?**
Index drivers by geospatial cell (geohash, S2, H3), query the rider's cell plus neighbouring rings, then compute precise distance or ETA on a small candidate set.

**2. Geohash vs quadtree vs S2/H3?**
Geohash is a simple string prefix but has boundary and shape issues; quadtree adapts to density but is awkward to shard; S2/H3 give better cell geometry and neighbour operations at the cost of a library.

**3. How do you prevent double assignment?**
An atomic state transition on the driver (`AVAILABLE -> OFFERED`) and on the trip (`OFFERED -> MATCHED`), each with conditional writes or a Lua script.

**4. How do you handle 250k location updates per second?**
In-memory sharded store holding only the latest position with TTL, a separate stream for history, and client-side throttling.

**5. What if the matching service dies mid-offer?**
Offers carry expiries; the trip remains `REQUESTED` in the durable store and a sweeper or retry resumes it. Driver claims expire on their own.

**6. How would you improve matching beyond nearest-driver?**
Batch requests in a short window and solve an assignment problem, factor in ETA, acceptance probability and driver idle time.

## Further reading

- [Design Ticket Booking](/chapters/design-ticket-booking) (hold pattern), [WebSockets](/chapters/websockets-real-time), [Consistent Hashing](/chapters/consistent-hashing), [Hot Keys](/chapters/hot-keys).
- Uber Engineering blog on H3 and dispatch; S2 Geometry documentation; Redis `GEOSEARCH` docs.

## Hands-on practice

Build a driver-location index using geohash-style grid cells and a nearest-driver matcher. It exercises the chapter's geospatial indexing and the matching-with-contention problem.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `match.mjs` with a function `cell(lat, lng)` that buckets coordinates into a grid (for example 0.01 degree cells, key `${x}:${y}`).
2. Keep `drivers: Map<id, {lat, lng, cell}>` and `cells: Map<cell, Set<id>>`; implement `updateLocation(id, lat, lng)` that moves the driver between cells.
3. Implement `nearby(lat, lng, radiusKm)` that checks the rider cell plus the 8 neighbors and sorts by haversine distance.
4. Generate 100000 drivers around a city and time 1000 `nearby` queries; compare with a linear scan and print both times.
5. Implement `dispatch(rider)`: offer to the nearest driver, mark the driver `reserved` with a 10 second expiry, and move to the next one on decline or timeout.
6. Simulate 50 riders requesting at once for 10 drivers; assert no driver is assigned to two riders.
7. In `design.md` explain how this partitions across servers (by city or cell range) and what location update rate means for write QPS.

### Done when

- [ ] Grid lookup returns the same top 5 as a linear scan for your test points.
- [ ] The grid query is at least 10x faster than the scan at 100k drivers.
- [ ] The contention test shows zero double assignments.
- [ ] `design.md` includes the write QPS estimate for location updates every 4 seconds.

### Stretch

- Handle cell-boundary correctness for larger radii by expanding rings.
- Replace the grid with a geohash prefix lookup.
