---
title: REST API Design
slug: rest-api-design
category: api-design
order: 1
must: true
xp: 20
summary: Model your API as resources with uniform HTTP semantics, so clients, caches and proxies can all work with it without custom knowledge.
readingMinutes: 18
exercises: []
---

## TL;DR

- **REST** (Representational State Transfer) is an architectural style from Roy Fielding's 2000 dissertation. A "REST API" in everyday talk means: resources identified by URLs, manipulated through the standard HTTP methods, with representations (usually JSON) going over the wire.
- Design around **nouns (resources)**, not verbs: `GET /orders/42`, not `GET /getOrder?id=42`. The HTTP method is the verb. See [HTTP Methods & Status Codes](/chapters/http-methods-status-codes).
- The constraints that matter in practice: **client-server**, **stateless** requests, **cacheable** responses, a **uniform interface**, and a **layered system** (gateways, proxies, CDNs in between).
- A good API is **predictable**: consistent naming, consistent errors, consistent pagination and filtering, explicit versioning, and safe retries.
- Pure REST also asks for hypermedia (HATEOAS). Almost nobody ships that; most "REST" APIs are really *resource-oriented HTTP+JSON APIs*. Know the difference, because interviewers like to ask.
- REST is not always the right tool. Reach for [GraphQL](/chapters/graphql) when clients need flexible shapes, or [gRPC](/chapters/grpc) for internal low-latency service calls.

## What REST actually is

REST is a set of **constraints** that, applied to a networked system, give you scalability, simplicity and evolvability. The constraints:

| Constraint | Meaning | What you get |
|------------|---------|--------------|
| Client-server | UI and data storage are separate concerns | Each side evolves independently |
| Stateless | Every request carries everything the server needs; the server keeps no *session* state between requests | Any server instance can handle any request, so you scale horizontally behind a [load balancer](/chapters/load-balancing) |
| Cacheable | Responses declare whether they may be reused | Fewer requests, see [HTTP Caching](/chapters/http-caching) |
| Uniform interface | Resources identified by URI, manipulated via representations, self-descriptive messages, hypermedia | One generic client (the browser, `curl`) can talk to any server |
| Layered system | A client can't tell if it talks to the origin or an intermediary | CDNs, gateways, [API gateways](/chapters/api-gateway), WAFs slot in transparently |
| Code on demand (optional) | Server may send executable code | JavaScript in browsers |

**Stateless does not mean the server has no state.** The database is state. It means the *conversation* has no server-side memory: the server does not remember "this client is on page 3 of a wizard". Authentication is carried in each request (a bearer token or signed cookie), see [Session vs JWT](/chapters/session-vs-jwt).

### The Richardson Maturity Model

A common way to talk about "how RESTful" an API is:

```mermaid
flowchart TB
    L0["Level 0: one endpoint, one method<br/>POST /api with an action in the body (RPC / SOAP style)"]
    L1["Level 1: resources<br/>/orders/42, /customers/7, but often still POST everywhere"]
    L2["Level 2: HTTP verbs and status codes<br/>GET reads, POST creates, 404 not found, 409 conflict"]
    L3["Level 3: hypermedia (HATEOAS)<br/>responses include links to the next valid actions"]
    L0 --> L1 --> L2 --> L3
```
*Figure: the Richardson Maturity Model. Most production APIs live at Level 2.*

Level 2 is the practical target. Level 3 is "true" REST per Fielding, and it is genuinely useful when clients should not hard-code URLs or business rules (for example, a payment object whose `links` only include `refund` when a refund is currently allowed), but it costs complexity most teams do not want to pay.

## Resource modeling

A **resource** is any concept your API exposes that you could name: an order, a user, a shipment, a search result. A URL identifies it; a **representation** (JSON) describes its current state.

### Naming rules that keep APIs predictable

1. **Plural nouns for collections**: `/orders`, `/orders/42`. Pick plural and never mix.
2. **Lowercase, hyphen-separated** path segments: `/purchase-orders`. URLs are case-sensitive in the path; avoid underscores and camelCase in paths.
3. **No verbs in the path** for CRUD. The method carries that.
4. **Nest only to express ownership, and only one or two levels**: `/customers/7/orders` is fine. `/customers/7/orders/42/items/3/discounts/1` is a trap; once an item has a globally unique ID, expose `/order-items/3` directly.
5. **Use query parameters for filtering, sorting, field selection and pagination**: `GET /orders?status=paid&sort=-createdAt&limit=20`.
6. **IDs are opaque**. Do not promise sequential integers; they leak business volume and enable enumeration. UUIDs, ULIDs or other [unique IDs](/chapters/unique-id-generation) work. Authorization must still be checked per resource (see [Authentication vs Authorization](/chapters/authentication-vs-authorization)).

### What about actions that are not CRUD?

Real systems have "cancel the order", "publish the article", "transfer money". Options, in order of preference:

| Approach | Example | Use when |
|----------|---------|----------|
| Model it as state | `PATCH /orders/42 {"status": "cancelled"}` | The action is just a state change with simple rules |
| Model the action as a sub-resource that gets created | `POST /orders/42/cancellations` | The action has its own data, history or can fail (a refund, a transfer) |
| Controller-style verb endpoint | `POST /orders/42/cancel` | Pragmatic fallback; widely used (Stripe uses `POST /v1/payment_intents/{id}/cancel`) |

Don't be dogmatic. The goal is a predictable, discoverable API, not a purity score.

### Collections, items and the standard CRUD mapping

```mermaid
flowchart LR
    subgraph Collection["/orders (collection)"]
        GL["GET: list (filter, sort, paginate)"]
        PO["POST: create, returns 201 + Location"]
    end
    subgraph Item["/orders/{id} (item)"]
        GI["GET: read"]
        PU["PUT: replace whole resource"]
        PA["PATCH: partial update"]
        DE["DELETE: remove"]
    end
    Collection --> Item
```
*Figure: the canonical resource layout. The collection URL lists and creates; the item URL reads, replaces, patches and deletes.*

Key response conventions:

- `POST /orders` returns **`201 Created`** with a `Location: /orders/42` header and usually the created representation.
- `PUT` replaces the whole resource, so it is idempotent. `PATCH` applies a partial change (JSON Merge Patch, RFC 7396, or JSON Patch, RFC 6902). See [Idempotency](/chapters/idempotency).
- `DELETE` returns `204 No Content` (or `200` with a body). Deleting an absent resource returning `404` is fine; it is still idempotent in effect.
- Return the representation after writes when clients commonly need it; it saves a round trip.

## Designing the request/response contract

### Representations

JSON is the default. Be consistent about:

- **Field naming**: `camelCase` (JavaScript-friendly) or `snake_case` (Stripe, GitHub), but one choice everywhere.
- **Dates**: ISO 8601 / RFC 3339 in UTC: `"2026-12-09T10:15:30Z"`. Never ambiguous local formats or epoch seconds mixed with strings.
- **Money**: integer minor units plus currency (`{"amount": 1999, "currency": "USD"}`), never floats, because `0.1 + 0.2 !== 0.3`.
- **Enums**: stable lowercase strings (`"status": "paid"`), not integers. Tell clients to tolerate unknown values so you can add new ones without a breaking change.
- **Null vs absent**: decide and document it. For PATCH, the difference is meaningful (absent = leave alone, `null` = clear).
- **Envelope or not**: either return the bare resource and put pagination info in headers/links, or wrap collections as `{ "data": [...], "nextCursor": "..." }`. Collections should always be an object at the top level (not a bare array), so you can add fields later without breaking clients.

### Errors

Use one error shape across the whole API. The standard is **RFC 9457 Problem Details** (obsoletes RFC 7807), media type `application/problem+json`:

```json
{
  "type": "https://api.example.com/problems/insufficient-funds",
  "title": "Insufficient funds",
  "status": 422,
  "detail": "Balance is 30.00, charge is 50.00.",
  "instance": "/payments/abc123",
  "errors": [{ "field": "amount", "message": "exceeds balance" }]
}
```

Rules: the HTTP status must match the body, machine-readable `type`/`code` for programs, human-readable `detail` for developers, and never leak stack traces or SQL. Validation details live in [Request Validation & Error Handling](/chapters/request-validation-error-handling).

### Filtering, sorting, searching

```text
GET /orders?status=paid&createdAfter=2026-01-01&sort=-createdAt,total&fields=id,total&limit=50
```

- Whitelist filterable and sortable fields; every one must be backed by an [index](/chapters/indexing) or you invite slow queries and abuse.
- Express sort direction with `-` prefix or `sort=createdAt:desc`; be consistent.
- Complex search that doesn't fit query strings can be `POST /orders/search`; this is an accepted escape hatch even though it isn't a "create".
- Lists must be paginated by default. See [Pagination](/chapters/pagination).

## A minimal Express implementation

```js
const express = require('express');
const { randomUUID } = require('node:crypto');
const app = express();
app.use(express.json());

const orders = new Map(); // stand-in for a real database

app.post('/orders', (req, res) => {
  const { customerId, items } = req.body ?? {};
  if (!customerId || !Array.isArray(items) || items.length === 0) {
    return res.status(422).type('application/problem+json').json({
      type: 'https://api.example.com/problems/validation',
      title: 'Validation failed', status: 422,
      errors: [{ field: 'items', message: 'must be a non-empty array' }],
    });
  }
  const order = { id: randomUUID(), customerId, items, status: 'pending',
                  createdAt: new Date().toISOString() };
  orders.set(order.id, order);
  res.status(201).location(`/orders/${order.id}`).json(order);
});

app.get('/orders/:id', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.status(404).type('application/problem+json')
    .json({ title: 'Order not found', status: 404 });
  res.set('Cache-Control', 'private, max-age=5').json(order);
});

app.patch('/orders/:id', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) return res.sendStatus(404);
  if (req.body.status === 'cancelled' && order.status === 'shipped') {
    return res.status(409).json({ title: 'Cannot cancel a shipped order', status: 409 });
  }
  Object.assign(order, req.body); // real code: whitelist the fields!
  res.json(order);
});

app.delete('/orders/:id', (req, res) => { orders.delete(req.params.id); res.sendStatus(204); });
app.listen(3000);
```

Notes: the `PATCH` handler's `Object.assign(order, req.body)` is a mass-assignment vulnerability if left as is; always whitelist writable fields. Return `409` for state conflicts and `422` (or `400`) for malformed input.

## Concurrency control with ETags

Two clients read the same resource, both edit, the second `PUT` silently overwrites the first (lost update). REST's built-in answer is **conditional requests**:

```mermaid
sequenceDiagram
    participant A as Client A
    participant B as Client B
    participant S as Server
    A->>S: GET /orders/42
    S-->>A: 200, ETag "v7"
    B->>S: GET /orders/42
    S-->>B: 200, ETag "v7"
    A->>S: PUT /orders/42 If-Match "v7"
    S-->>A: 200, ETag "v8"
    B->>S: PUT /orders/42 If-Match "v7"
    S-->>B: 412 Precondition Failed
    Note over B: B re-reads, merges, retries
```
*Figure: optimistic concurrency via ETag and If-Match. The stale writer is rejected instead of overwriting.*

This is [optimistic locking](/chapters/optimistic-vs-pessimistic-locking) at the HTTP layer: the ETag usually maps to a `version` column. Return `428 Precondition Required` if you require clients to send `If-Match`. The same ETag mechanism with `If-None-Match` gives cheap `304 Not Modified` revalidation for reads.

## Cross-cutting concerns

- **Authentication**: `Authorization: Bearer <token>` (OAuth2 access token or JWT) or API keys for server-to-server. See [OAuth2 & OpenID Connect](/chapters/oauth2-openid-connect) and [API Keys](/chapters/api-keys). Always over [HTTPS](/chapters/https-tls).
- **Idempotency for POST**: accept an `Idempotency-Key` header on non-idempotent creates so retries are safe. See [Idempotency](/chapters/idempotency).
- **Rate limiting**: return `429` with `Retry-After`. See [Rate Limiting](/chapters/rate-limiting).
- **Versioning**: decide on day one how you will break things. See [API Versioning](/chapters/api-versioning).
- **Caching**: `Cache-Control`, `ETag`, `Vary`. See [HTTP Caching](/chapters/http-caching).
- **Documentation**: an OpenAPI description as the contract. See [API Documentation (OpenAPI)](/chapters/api-documentation-openapi).
- **Long-running operations**: return `202 Accepted` with a `Location` to a status resource the client polls (or a [webhook](/chapters/webhooks) on completion), see [Async Processing & Background Jobs](/chapters/async-processing-background-jobs).
- **Observability**: return a request ID header (`X-Request-Id`) and log it; see [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing).

```mermaid
flowchart LR
    C[Client] --> GW["API gateway<br/>TLS, auth, rate limit"]
    GW --> S1["Orders service<br/>stateless instances"]
    GW --> S2["Users service"]
    S1 --> DB[(Database)]
    S1 -.->|"Cache-Control / ETag"| CDN[CDN / cache]
```
*Figure: where REST's constraints pay off. Stateless services scale behind a gateway; cacheable responses are served by intermediaries.*

## REST vs the alternatives

| | REST/JSON | GraphQL | gRPC |
|---|-----------|---------|------|
| Shape of response | Fixed by server | Chosen by client | Fixed by `.proto` |
| Caching | Native HTTP caching | Hard (single POST endpoint) | Manual |
| Over/under-fetching | Common problem | Solved | Not a concern (internal) |
| Browser support | Native | Native | Needs gRPC-Web |
| Typing | OpenAPI optional | Schema built in | `.proto` built in |
| Best for | Public APIs, CRUD, broad compatibility | Many clients with varied needs | Service-to-service, streaming |

## Real-world examples

- **Stripe** is the gold standard of pragmatic REST: plural nouns (`/v1/customers`), `Idempotency-Key` on POSTs, cursor pagination (`starting_after`), expandable nested objects (`expand[]`), dated API versions pinned per account, consistent error objects with a `type` and `code`, and verb sub-endpoints (`/cancel`, `/capture`) where state transitions are not CRUD.
- **GitHub's REST API** uses `Link` headers for pagination, `ETag` plus conditional requests so a `304` does not count against your rate limit, and `X-RateLimit-*` headers. It also ships a GraphQL API alongside because REST made some client queries too chatty.
- **Twilio and Slack** show the less-pure side: many RPC-style methods (`chat.postMessage`) over HTTP. Both work fine, which is the point: consistency beats purity.
- **Hypermedia in the wild**: PayPal's older APIs and many banking APIs (Open Banking) return `links` arrays. It remains rare for public APIs.

## Trade-offs

- **Resource model vs real use cases**: a clean resource model can force many round trips for one screen (the over/under-fetching problem). Mitigate with `fields`/`expand` parameters, composite endpoints, a [Backend for Frontend](/chapters/backend-for-frontend), or GraphQL.
- **Statelessness vs efficiency**: sending credentials and context in every request costs bytes and re-verification CPU, but buys effortless horizontal scaling and resilience.
- **Strictness vs pragmatism**: verb endpoints (`/cancel`) are less "pure" but often clearer. Choose clarity, document the rule, apply it consistently.
- **PUT vs PATCH**: PUT is simple and idempotent but forces clients to send the whole object (and risks clobbering new fields they don't know about). PATCH is flexible but needs a defined merge semantics.
- **Hypermedia**: decoupled clients and self-describing workflows vs extra payload, tooling gaps and developer unfamiliarity.
- **Chatty fine-grained resources vs coarse aggregates**: fine-grained is cache-friendly and flexible; coarse is fewer round trips. Pick aggregates that match transaction boundaries (see [Domain-Driven Design](/chapters/domain-driven-design)).
- **Public contract rigidity**: once published, URLs and field names are a promise. Every field you expose is a field you must support. Expose less.

## Common pitfalls

1. **Verbs in URLs and `POST` for everything** (`/getUsers`, `/deleteOrder`). Breaks caching and tooling; this is Level 0 RPC wearing a REST costume.
2. **Wrong status codes**: `200 OK` with `{"error": ...}` in the body confuses clients, monitoring and retries. Use the 4xx/5xx classes properly.
3. **Unbounded lists**: `GET /orders` that returns a million rows. Always paginate and cap `limit`.
4. **Leaking the database schema**: exposing internal column names and join tables couples clients to storage. Version your representation, not your tables.
5. **Mass assignment**: copying the request body straight into the model lets clients set `isAdmin` or `price`.
6. **Missing authorization on object IDs (BOLA/IDOR)**: `GET /orders/43` returns someone else's order because you only checked "is logged in". The top issue in OWASP's API Security Top 10.
7. **Non-idempotent PUT/DELETE** or side effects in GET (a "delete link" crawled by a prefetcher wipes data).
8. **Inconsistent conventions**: some endpoints paginate with `page`, others with `offset`; some error shapes differ. Consistency is the main usability feature of an API.
9. **Breaking changes without versioning**: renaming a field or changing a type breaks clients you can't see. Additive changes are safe; removals and semantic changes are not.
10. **Ignoring unknown enum/field handling**: clients that crash on a new enum value make every addition breaking. Document "tolerant reader".
11. **Sequential IDs as the only protection**: obscurity is not authorization.
12. **Treating REST as a religion in an interview**: say "Level 2, pragmatic REST, with these deliberate deviations" rather than reciting Fielding.

## Interview questions

**1. What makes an API RESTful? What does stateless mean?**
It follows the constraints: client-server, stateless, cacheable, uniform interface, layered system. Stateless means each request is self-contained; the server stores no per-client conversation state, so any instance can serve any request. Persistent data (the database) is still state; session state is what is excluded. The payoff is horizontal scaling and failure tolerance.

**2. PUT vs PATCH vs POST?**
`POST` creates a resource in a collection (server picks the ID) or triggers a non-idempotent action. `PUT` replaces a resource at a known URL with the full representation; idempotent; can also create if the client chooses the ID. `PATCH` applies a partial modification; idempotent only if the patch is (set vs increment).

**3. How would you design `cancel order`?**
Prefer state modeling (`PATCH /orders/42 {"status":"cancelled"}`) when simple; use a sub-resource (`POST /orders/42/cancellations`) when cancellation has its own data/audit; `POST /orders/42/cancel` is an acceptable pragmatic choice. Return `409` if the order's state does not allow it. Make it idempotent so a retried cancel on an already cancelled order is a no-op success.

**4. How do you prevent lost updates in a REST API?**
Optimistic concurrency with `ETag` + `If-Match`: the server compares the version, returns `412 Precondition Failed` on mismatch. Alternatively an explicit `version` field in the body and a `409`. Pessimistic locks across HTTP calls are fragile because clients vanish.

**5. How do you design pagination, filtering and sorting?**
Cap and default `limit`, prefer cursor pagination for large or changing data, whitelist filter/sort fields backed by indexes, keep the syntax uniform. See [Pagination](/chapters/pagination).

**6. How do you make POST safe to retry?**
Client-generated `Idempotency-Key`; server stores the key with the response and replays it. See [Idempotency](/chapters/idempotency).

**7. REST vs GraphQL vs gRPC: how do you choose?**
REST for public, cache-friendly, broadly compatible APIs; GraphQL when many clients with different data needs hit a graph of data and over/under-fetching hurts; gRPC for internal service-to-service calls with strong typing, streaming and low latency. Many companies run all three at different layers.

**8. What is HATEOAS and do you use it?**
Responses embed links describing valid next actions so clients navigate instead of hard-coding URLs. It is Level 3 of the maturity model and the thing that makes REST "REST" in Fielding's view. In practice I would use it selectively (links for pagination, or workflow actions in a state machine) but not as a blanket rule, because tooling and client habits make the cost higher than the benefit for most teams.

**9. What status code for a validation error: 400 or 422? A missing auth token: 401 or 403?**
Both 400 and 422 are defensible; choose one and be consistent (422 when the syntax is fine but semantics are not). 401 means "not authenticated" (missing/invalid credentials, despite its name), 403 means "authenticated but not allowed". Details in [HTTP Methods & Status Codes](/chapters/http-methods-status-codes).

**10. How do you handle a long-running operation?**
Return `202 Accepted` and a `Location` header pointing at an operation resource (`/jobs/9`). The client polls it, or you call a [webhook](/chapters/webhooks). Completed jobs link to the result resource.

**11. What are the main API security risks you design against?**
Broken object-level authorization, mass assignment, excessive data exposure, missing rate limits, injection. Authorize per object, whitelist fields, return only needed fields, rate-limit ([Rate Limiting](/chapters/rate-limiting)), validate input.

## Further reading

- Roy Fielding, "Architectural Styles and the Design of Network-based Software Architectures", chapter 5 (REST).
- RFC 9110 (HTTP Semantics) and RFC 9457 (Problem Details for HTTP APIs).
- Microsoft REST API Guidelines and Google API Improvement Proposals (aip.dev), two excellent real-world style guides.
- Stripe API reference and "Designing robust and predictable APIs with idempotency" (Stripe blog).
- OWASP API Security Top 10.
- Martin Fowler, "Richardson Maturity Model".

## Hands-on practice

You will design and build a small `/notes` REST API with proper resource modeling and optimistic concurrency using ETags and `If-Match`. This exercises resource naming, the request/response contract and the lost-update problem.

### Setup

```bash
mkdir rest-lab && cd rest-lab && npm init -y
```

Use `node:http`, `node:crypto`, `node:test` and `fetch`.

### Steps

1. First write down the design in `DESIGN.md`: the resources (`/notes`, `/notes/{id}`, `/notes/{id}/tags`), allowed methods, status codes, and the JSON shape, before any code.
2. Implement the routes in memory, with `POST /notes` returning `201` and `Location`, and `GET /notes?tag=x&limit=10` filtering and limiting.
3. Include a `version` integer per note and send `ETag: "<version>"` on `GET` and `PUT`.
4. Require `If-Match` on `PUT` and `DELETE`: respond `428` if it is missing and `412` if it does not match the current ETag.
5. Write a test where two clients read the same note, both edit, and the second `PUT` gets `412`, then re-reads and succeeds.
6. Add `GET` caching: honor `If-None-Match` with `304`.

### Done when

- [ ] `DESIGN.md` uses plural nouns, no verbs in paths, and justifies each status code.
- [ ] The lost-update test fails without `If-Match` support and passes with it.
- [ ] `PUT` without `If-Match` returns `428`.
- [ ] `GET` with a matching `If-None-Match` returns `304` with no body.

### Stretch

- Add `Link` headers for next and previous pages.
- Describe in `DESIGN.md` how you would model a non-CRUD action such as "archive a note" and compare two options.
