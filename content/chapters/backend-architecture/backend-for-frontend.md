---
title: Backend for Frontend (BFF)
slug: backend-for-frontend
category: backend-architecture
order: 4
must: false
xp: 10
summary: A server-side layer dedicated to one client type (web, iOS, Android) that aggregates and reshapes backend calls so each frontend gets exactly the API it needs.
readingMinutes: 11
exercises: []
---

## TL;DR

- A **Backend for Frontend (BFF)** is a thin server owned by the team that builds one specific client (web app, iOS app, Android app, partner portal). It sits between that client and the downstream services, calls them, and returns data **shaped for that client's screens**.
- The pattern was named by Sam Newman (and popularised at SoundCloud) as an answer to a general-purpose API that tries to serve every client and ends up serving none well.
- A BFF **aggregates** (one round trip instead of five), **adapts** (payload shape, pagination, field selection, image sizes), and often handles **client-specific concerns** (session cookies for the browser, token handling for mobile, push registration).
- It is **not** an [API gateway](/chapters/api-gateway). A gateway is shared infrastructure that handles cross-cutting edge concerns for all traffic; a BFF is client-specific application code with a UI-driven lifecycle. They often coexist: gateway in front, BFFs behind it.
- Keep business rules in the domain services. A BFF that starts owning business logic becomes a second monolith per client.

## The problem: one API, many clients

A product usually starts with one REST API and one client. Then a mobile app arrives, then a TV app, then a partner integration. Each has different needs:

- **Screen size and bandwidth.** A phone on 3G wants a trimmed payload and small images; a desktop dashboard wants everything.
- **Interaction model.** The web page might render ten widgets from ten services; the watch app shows two fields.
- **Release cadence.** A mobile release takes days (app store review) and old versions live for years; a web deploy takes minutes.
- **Auth model.** Browsers use cookies; native apps use tokens in secure storage.

If one general API serves all of them, you get compromises: over-fetching (fields the phone never shows), under-fetching (five calls to render one screen), and endless conditionals (`if (client === 'ios')`). Every client team must negotiate with the backend team to change the shared contract, so the API becomes a bottleneck.

```mermaid
flowchart LR
    subgraph Clients
        W["Web SPA"]
        I["iOS app"]
        A["Android app"]
    end
    W --> BW["Web BFF"]
    I --> BM["Mobile BFF"]
    A --> BM
    BW --> U["User service"]
    BW --> C["Catalog service"]
    BW --> O["Orders service"]
    BM --> U
    BM --> C
    BM --> O
```
*One BFF per client experience. iOS and Android share a mobile BFF because their needs are similar; the web gets its own.*

## What a BFF actually does

1. **Aggregation / orchestration.** One request from the client fans out to several services in parallel and the results are merged. This cuts round trips, which matters most on high-latency mobile networks.
2. **Shaping.** Rename fields, flatten nested structures, drop unused data, pick the right image rendition, format currency/dates per locale if that is a presentation concern.
3. **Protocol translation.** The client speaks JSON over HTTPS; internally services may speak [gRPC](/chapters/grpc) or publish events. The BFF translates. It can also expose [GraphQL](/chapters/graphql) to the client while calling REST services behind.
4. **Client-specific auth/session.** For a browser, the BFF can hold the OAuth tokens server side and give the browser only an HttpOnly session cookie (the "token handler" pattern), so tokens never reach JavaScript. For mobile, it may validate a token and exchange it for service credentials.
5. **Resilience at the edge of the experience.** Timeouts, fallbacks and partial responses: if the recommendations service is down, return the page without that widget instead of a 500 (see [graceful degradation](/chapters/graceful-degradation) and [timeouts, retries and circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
6. **Caching and response composition** specific to the screen.

### A fan-out example

```mermaid
sequenceDiagram
    autonumber
    participant App as Mobile app
    participant BFF as Mobile BFF
    participant U as User service
    participant O as Orders service
    participant R as Recommendations
    App->>BFF: GET /home
    par in parallel
        BFF->>U: GET /users/42
        BFF->>O: GET /orders?user=42&limit=3
        BFF->>R: GET /recs?user=42
    end
    U-->>BFF: profile
    O-->>BFF: recent orders
    R--xBFF: timeout (800 ms budget)
    BFF-->>App: 200 { greeting, recentOrders, recommendations: null }
```
*Three downstream calls, one client round trip, and a partial response when one dependency is slow.*

```js
// Node.js (Express-style handler) -- the essence of a BFF endpoint
async function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch {
    return fallback; // a failed optional dependency must not fail the page
  } finally {
    clearTimeout(timer);
  }
}

app.get('/home', async (req, res) => {
  const userId = req.session.userId;
  const [user, orders, recs] = await Promise.all([
    users.get(userId),                                          // required: let it throw -> 5xx
    withTimeout(orders.recent(userId, 3), 500, []),             // optional
    withTimeout(recommendations.forUser(userId), 800, null),    // optional
  ]);
  res.json({
    greeting: `Hi ${user.firstName}`,
    recentOrders: orders.map((o) => ({ id: o.id, total: o.totalFormatted, status: o.status })),
    recommendations: recs,
  });
});
```

Note how the handler distinguishes **required** data (failure propagates) from **optional** data (fallback). That decision is a presentation decision, which is exactly why it belongs in the BFF and not in a domain service.

## BFF vs API gateway vs GraphQL

| | API gateway | BFF | GraphQL server |
|---|---|---|---|
| Purpose | Shared edge: routing, authN, rate limits, TLS | Client-specific API and aggregation | Client-driven queries over a schema |
| Owned by | Platform team | Frontend / client team | Either |
| Contains app logic? | No (policy only) | Presentation logic yes, business logic no | Resolvers, aggregation |
| Count | Usually one (or per domain) | One per client experience | One per audience, or federated |
| Change cadence | Slow, careful | Fast, with the client | Schema evolves additively |

They compose well: the [API gateway](/chapters/api-gateway) terminates TLS, authenticates and rate-limits; it routes `/web/*` to the web BFF and `/mobile/*` to the mobile BFF; each BFF calls internal services. A GraphQL layer can *be* the BFF: instead of writing endpoint per screen, expose a schema and let the client choose fields. The trade-off is query-cost control, caching complexity and the [N+1 problem](/chapters/n-plus-one-query-problem) in resolvers.

## Ownership: the real point

The BFF's biggest benefit is organisational, echoing Conway's law (see [monolith vs microservices](/chapters/monolith-vs-microservices)). The team that builds the iOS app owns the mobile BFF. When they need a new screen, they change their BFF in the same sprint without a ticket to a backend team. The domain teams expose stable, reasonably general services; the BFF absorbs UI churn.

If a separate "BFF team" owns all BFFs, you have recreated the bottleneck you tried to remove.

## When to use it, when not to

Use a BFF when:

- Clients differ materially (mobile vs web vs partner) in data needs, auth or release cadence.
- One screen needs data from many services and round trips hurt.
- Client teams are blocked by a shared API's change process.

Skip it when:

- You have one client and a monolith. Add an endpoint; do not add a tier.
- Clients are nearly identical. Use the same API; maybe add sparse fieldsets or GraphQL.
- You lack the operational maturity for another deployable per client.

## Real-world examples

- **SoundCloud** popularised the pattern (around 2013) when its single public API could not serve the web, iOS and Android apps well; Phil Calçado described their BFF approach.
- **Netflix** built device-specific API adaptation: the Netflix API originally was a single generic REST API and moved to a model where each device team writes its own server-side adapters (scripts run in the API tier) because hundreds of device types need different payloads.
- **Spotify** and other multi-platform companies commonly put a client-facing aggregation layer (often GraphQL) in front of many backends.
- **Token-handler pattern** in browser apps: a same-site BFF holds OAuth tokens and exposes a cookie session, recommended in IETF OAuth browser-based apps guidance.
- **Next.js route handlers / server components** are effectively a BFF living inside the frontend codebase: server code that fetches from many services and shapes data for the page.

## Trade-offs

| Benefit | Cost |
|---|---|
| Fewer round trips, smaller payloads, faster screens | Another service to deploy, monitor and secure per client |
| Client teams ship without waiting on backend teams | Duplicated logic across BFFs (e.g. the same aggregation in web and mobile) |
| Downstream services stay general and stable | Extra network hop adds latency to every call |
| Central place for client-specific auth/session | Risk of business logic leaking into the BFF |
| Isolated blast radius per client | Ownership blur if no team clearly owns it |

Mitigations for duplication: push shared logic into the domain services or a shared client library; accept some duplication as the price of independence; merge BFFs whose clients are nearly identical.

## Common pitfalls

- **Business logic in the BFF.** Pricing, eligibility and validation rules belong in domain services. If two BFFs reimplement the same rule, they will drift and you get bugs only on one platform.
- **The BFF becomes a mini-monolith** with its own database and many responsibilities. A BFF should be stateless (apart from caches/sessions) and thin.
- **Unbounded fan-out without timeouts.** One slow dependency stalls every request and exhausts the BFF's connection pool. Set per-call timeouts and use a [bulkhead](/chapters/bulkhead-pattern).
- **Sequential awaits** where parallel would do. `await a(); await b();` doubles latency; use `Promise.all` for independent calls.
- **One BFF for all clients** under another name: you rebuilt the general-purpose API.
- **Forgetting authorization.** The BFF authenticates the user, but each downstream service should still authorise; do not assume the BFF is trusted forever.
- **Versioning blindness.** Old mobile versions live for years. The mobile BFF must keep serving old app versions' contracts, so version the client-facing API.

## Interview questions

### Q: What is a Backend for Frontend and what problem does it solve?

A server-side layer dedicated to one client type that calls downstream services and returns data shaped for that client. It solves the mismatch of a single general-purpose API serving clients with different data needs, network conditions, auth models and release cadences: over-fetching, chatty multi-call screens, and cross-team coordination for every UI change.

### Q: How is a BFF different from an API gateway?

A gateway is shared edge infrastructure handling cross-cutting policy (routing, authentication, rate limiting, TLS, observability) for all clients, generally with no application logic. A BFF is application code specific to a client that aggregates and reshapes data. Typical setups place a gateway in front of several BFFs.

### Q: Should a BFF contain business logic?

No. Presentation logic (which fields, how to merge, what to show when an optional dependency fails) belongs there; business rules (pricing, permissions, validation invariants) stay in domain services so every client gets the same behaviour. Duplicated business rules across BFFs drift apart.

### Q: Who should own a BFF?

The team that owns the client it serves. That keeps the feedback loop short and removes the shared-API bottleneck. A central team owning all BFFs defeats the purpose.

### Q: How do you handle failures when a BFF aggregates several services?

Classify dependencies as required or optional. Call them in parallel with per-call timeouts; for optional ones return a fallback (empty list, null, cached data) and mark the response as partial; for required ones fail fast with a clear error. Add circuit breakers and bulkheads so a degraded dependency does not exhaust the BFF.

### Q: Could GraphQL replace a BFF?

It can replace a hand-written BFF's endpoint-per-screen layer, since clients choose fields and one query spans services. You still need a server owning the schema and resolvers, so it is effectively a BFF with a different interface. You also take on query complexity limits, caching (POST bodies, no URL caching) and N+1 handling with batching such as DataLoader.

### Q: How does a BFF help browser security?

It can implement the token-handler pattern: perform the OAuth flow server side, keep access and refresh tokens on the server, and give the browser only an HttpOnly, Secure, SameSite cookie. Tokens are then not reachable from JavaScript, reducing the impact of XSS. You must then protect the cookie session against CSRF.

### Q: When would you not introduce a BFF?

With a single client or near-identical clients, or when the team cannot afford another deployable. Adding a tier adds latency and operations cost; first try sparse fieldsets, a composite endpoint, or GraphQL on the existing API.

## Further reading

- Sam Newman, "Pattern: Backends For Frontends" (samnewman.io, 2015) and *Building Microservices* (2nd ed.), chapter on UI composition.
- Phil Calçado, "The Back-end for Front-end Pattern (BFF)" (philcalcado.com, 2015).
- Microsoft Azure Architecture Center, "Backends for Frontends pattern".
- IETF draft "OAuth 2.0 for Browser-Based Applications" (token mediating backend / BFF).
- Netflix Tech Blog, "Embracing the Differences: Inside the Netflix API Redesign" (2012).

## Hands-on practice

Build two thin BFFs (web and mobile) over the same fixed "core" data and see why one generic API serves neither well. Each BFF reshapes, aggregates and trims the core responses for its client.

### Setup

```bash
mkdir bff-lab && cd bff-lab && node --version   # Node.js 24
touch core.js bff-web.js bff-mobile.js
```

### Steps

1. In `core.js` (port 4000), expose `GET /users/:id`, `GET /users/:id/orders` and `GET /orders/:id/items` returning verbose JSON (many fields, deliberately bloated) with a 100 ms artificial delay each.
2. In `bff-web.js` (port 4001), implement `GET /home/:id` that calls the core endpoints in parallel with `Promise.all` and returns a rich payload: profile, last 10 orders with items.
3. In `bff-mobile.js` (port 4002), implement the same `GET /home/:id` but return only name, the last 3 orders and a total count. Drop every field the small screen does not render.
4. Measure the payload size of each response (`curl -s ... | wc -c`) and the latency (`curl -w '%{time_total}\n' -o /dev/null -s ...`).
5. Compare against a naive client that calls the three core endpoints sequentially: count round trips and total time.
6. Add a fallback in each BFF: if the orders call fails, still return the profile with `orders: null` and a `degraded: true` flag.

### Done when

- [ ] The mobile response is clearly smaller than the web response for the same user.
- [ ] A single BFF call takes about one core round of latency (parallel), not three (sequential).
- [ ] Stopping the orders endpoint still returns 200 with `degraded: true`.
- [ ] You can say which team owns which file and why that is the real point of the pattern.

### Stretch

- Add a response-shape contract test (`node:test`) per BFF so a core field rename fails loudly.
- Add a third BFF for a partner API and note what logic you were tempted to duplicate.
