---
title: API Gateway
slug: api-gateway
category: backend-architecture
order: 3
must: true
xp: 20
summary: A single entry point in front of your services that handles routing, authentication, rate limiting and other cross-cutting concerns so each service doesn't have to.
readingMinutes: 25
exercises: [api-gateway-router]
---

## TL;DR

- An **API gateway** is a reverse proxy that sits between clients and your backend services and is the **single entry point** for external traffic. Clients call `api.example.com`; the gateway decides which service handles each request.
- It centralizes **cross-cutting concerns**: routing, TLS termination, authentication, rate limiting, request/response transformation, CORS, caching, request IDs, logging and metrics. Each service then focuses on business logic.
- It also **decouples clients from the internal topology**: you can split, merge, move or re-version services without changing the mobile app.
- It can **aggregate** several backend calls into one response, cutting round trips for mobile clients. If this gets client-specific, it's a [Backend for Frontend](/chapters/backend-for-frontend).
- The risks: it's on the **critical path** of every request (run it highly available and keep it fast), and it tends to attract **business logic** until it becomes a bottleneck owned by one team. Keep it thin: policy and plumbing, not domain rules.

## Why you need one

Without a gateway, every client talks to every service directly:

```mermaid
flowchart LR
    subgraph WITHOUT["Without a gateway"]
        direction LR
        M1["Mobile app"] --> U1["users.internal:8081"]
        M1 --> O1["orders.internal:8082"]
        M1 --> C1["catalog.internal:8083"]
        W1["Web app"] --> U1
        W1 --> O1
        W1 --> C1
    end
    subgraph WITH["With a gateway"]
        direction LR
        M2["Mobile app"] --> G["API gateway: api.example.com"]
        W2["Web app"] --> G
        P2["Partner API client"] --> G
        G --> U2["Users service"]
        G --> O2["Orders service"]
        G --> C2["Catalog service"]
    end
```
*Figure: without a gateway, clients know every service; with one, they know one host and the gateway routes.*

Problems with direct access:
- Clients are **coupled to the internal layout**. Splitting the orders service in two means shipping a new app version and waiting for users to update.
- Every service re-implements **auth, rate limiting, CORS, TLS, logging**, each slightly differently, each with its own bugs.
- Every service must be **exposed publicly**, which multiplies the attack surface.
- A mobile screen needing data from five services makes **five round trips** over a slow network.
- Internal protocols (gRPC, AMQP) may not be usable from browsers.

## What a gateway does

| Concern | What it means at the gateway |
|---------|------------------------------|
| Routing | Map `GET /api/users/42` to the users service, by path, host, header or method. Often with path rewriting (strip `/api/users`). |
| TLS termination | Handle HTTPS and certificates at the edge; talk to services over internal TLS or mTLS. See [HTTPS / TLS](/chapters/https-tls). |
| Authentication | Validate JWTs, API keys or session cookies once; forward the verified identity (`x-user-id`, claims) to services. See [Authentication vs Authorization](/chapters/authentication-vs-authorization). |
| Rate limiting and quotas | Per API key, user, IP or route; return `429 Too Many Requests` with `Retry-After`. See [Rate Limiting](/chapters/rate-limiting). |
| Request validation | Reject oversized bodies, malformed JSON or schema-invalid requests early. |
| Transformation | Add/remove headers, rewrite paths, translate REST to gRPC, map old API versions to new ones. |
| Aggregation | Fan out to several services and combine the results into one response. |
| Caching | Cache idempotent `GET` responses (honoring `Cache-Control`). See [HTTP Caching](/chapters/http-caching). |
| Resilience | Timeouts, retries for idempotent requests, circuit breaking, load shedding. |
| Observability | Assign or propagate a request ID and trace context; access logs; per-route latency and error metrics. |
| Traffic management | Canary or weighted routing, blue-green switches, A/B tests by header. See [Canary Releases](/chapters/canary-releases). |
| Security edge | CORS, IP allow/deny lists, WAF rules, bot protection, request size limits. |

### The request pipeline

A gateway is a chain of filters (also called plugins, policies or middleware) applied to every request, in a deliberate order:

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant G as API gateway
    participant A as Auth provider JWKS cache
    participant S as Orders service
    C->>G: GET /api/orders/7 with Authorization Bearer token
    G->>G: TLS termination, assign request id, start trace span
    G->>G: route match: /api/orders/:id to orders service
    G->>A: verify JWT signature with cached public key
    A-->>G: valid, sub = user_123, scope = orders.read
    G->>G: rate limit check for user_123: 41 of 100 per minute
    G->>S: GET /orders/7 with x-user-id user_123, x-request-id, traceparent
    S->>S: authorize: does user_123 own order 7?
    S-->>G: 200 order JSON
    G->>G: add CORS and security headers, log, record latency
    G-->>C: 200 order JSON
```
*Figure: the gateway authenticates and rate-limits once; the service still makes its own authorization decision.*

The order matters. Cheap rejections go first: route not found (`404`), method not allowed (`405`), body too large (`413`), then authentication (`401`), then rate limiting (`429`), then the expensive upstream call. Rate limiting before auth protects the auth step from floods; rate limiting after auth allows per-user limits. Many gateways do both: a coarse per-IP limit early and a per-user/per-key limit after auth.

## Building blocks in code

A gateway's core is small. Here is a minimal one in Node.js (no framework) to make the moving parts concrete. Production gateways add connection pooling, streaming bodies, hot-reloaded config and much more.

```js
// Minimal API gateway: route table, API-key auth, header hygiene, timeout, request id.
const http = require('node:http');
const { randomUUID } = require('node:crypto');

const routes = [
  { prefix: '/api/users',  upstream: 'http://users:8080',  auth: true },
  { prefix: '/api/orders', upstream: 'http://orders:8080', auth: true },
  { prefix: '/api/public', upstream: 'http://catalog:8080', auth: false },
];
const apiKeys = new Map([['k-123', 'mobile-app']]);

// Match on whole segments: "/api/users" must not match "/api/usersettings".
const findRoute = (path) => routes.find((r) => path === r.prefix || path.startsWith(r.prefix + '/'));

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://gateway');     // also resolves "." and ".." segments
  const route = findRoute(url.pathname);
  if (!route) return send(res, 404, { error: 'not_found' });

  const headers = { ...req.headers };
  delete headers['x-consumer'];                       // never trust identity headers from the client
  for (const h of ['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade']) delete headers[h]; // hop-by-hop
  if (route.auth) {
    const consumer = apiKeys.get(req.headers['x-api-key']);
    if (!consumer) return send(res, 401, { error: 'unauthorized' });
    headers['x-consumer'] = consumer;
  }
  delete headers['x-api-key'];                        // the service doesn't need the secret
  headers['x-request-id'] ??= randomUUID();

  const target = route.upstream + url.pathname.slice(route.prefix.length) + url.search;
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : req,
      duplex: 'half',
      signal: AbortSignal.timeout(2000),             // always bound the upstream call
    });
    const out = Object.fromEntries(upstream.headers);
    delete out['content-encoding'];                   // fetch already decompressed the body,
    delete out['content-length'];                     // so these would no longer be true
    res.writeHead(upstream.status, out);
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    send(res, err.name === 'TimeoutError' ? 504 : 502, { error: 'bad_gateway' });
  }
}).listen(8000);

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
```

Three details in this snippet are classic interview follow-ups:
1. **Segment-aware matching.** A naive `startsWith('/api/users')` also matches `/api/usersettings`, which can route traffic to the wrong service or skip auth.
2. **Path normalization before matching.** If the gateway matches the raw path `/api/public/../users/42` against a public route but the service resolves it to `/api/users/42`, the gateway's auth check is bypassed. Normalize (and reject ambiguous encodings like `%2e%2e` or `%2f`) before routing. Several real gateway and proxy CVEs are exactly this.
3. **Strip client-supplied identity headers.** If the gateway forwards `x-user-id` and the services trust it, a client that sends its own `x-user-id: admin` must not get it through. Strip and re-set.

The exercise for this chapter implements this pipeline precisely: segment patterns with params and wildcards, most-specific-route selection, `404`/`405`/`401`, header hygiene and path rewriting.

### Route matching and precedence

Real gateways support exact paths, prefixes, path parameters, wildcards and sometimes regexes, plus matching on host, method and headers. When several routes match, a gateway needs a deterministic rule. Common ones:
- **Most specific wins** (trie-based routers such as `find-my-way` behind Fastify, httprouter in Go): at each segment, static beats parameter beats wildcard.
- **Longest prefix wins** (NGINX `location` prefixes, Envoy prefix routes are first-match but conventionally ordered longest first).
- **First match in config order** (Envoy route tables, many simple gateways). Simple, but reordering config can silently change behavior.

Be explicit about which one you use; ambiguous routing is a frequent production incident.

### Aggregation (API composition)

For screens that need data from several services, the gateway (or a BFF) can call them in parallel and merge the results:

```mermaid
sequenceDiagram
    autonumber
    participant C as Mobile app
    participant G as Gateway or BFF
    participant U as Users service
    participant O as Orders service
    participant R as Recommendations service
    C->>G: GET /home
    par in parallel
        G->>U: GET /users/me
        U-->>G: profile
    and
        G->>O: GET /orders?user=me&limit=3
        O-->>G: recent orders
    and
        G->>R: GET /recommendations?user=me
        R--xG: timeout after 300 ms
    end
    G-->>C: 200 with profile, orders, recommendations = [] and partial = true
```
*Figure: parallel fan-out with a per-call timeout; an optional section degrades to a default instead of failing the whole page.*

```js
async function homeScreen(userId) {
  const call = (url, ms) => fetch(url, { signal: AbortSignal.timeout(ms) }).then((r) => {
    if (!r.ok) throw new Error(`${url} -> ${r.status}`);
    return r.json();
  });
  const [profile, orders, recs] = await Promise.allSettled([
    call(`http://users/users/${userId}`, 500),
    call(`http://orders/orders?user=${userId}&limit=3`, 500),
    call(`http://recs/recommendations?user=${userId}`, 300),
  ]);
  if (profile.status === 'rejected') throw profile.reason;          // required: fail the request
  return {
    profile: profile.value,
    orders: orders.status === 'fulfilled' ? orders.value : [],      // optional: degrade
    recommendations: recs.status === 'fulfilled' ? recs.value : [],
    partial: orders.status === 'rejected' || recs.status === 'rejected',
  };
}
```

Rules for aggregation: call in **parallel**, give each call its own **timeout** shorter than the client's, decide per call whether it's **required or optional** ([Graceful Degradation](/chapters/graceful-degradation)), and keep the logic to composition only. Once aggregation becomes client-specific (the iOS home screen vs the web dashboard), move it into a BFF owned by that client's team.

## Gateway vs load balancer vs reverse proxy vs service mesh vs BFF

These overlap and are often the same software (Envoy and NGINX play all of these roles), so interviewers ask you to separate the **roles**:

| Component | Traffic | Main job | Knows about |
|-----------|---------|----------|-------------|
| Load balancer (L4/L7) | Into one service's instances | Spread load across healthy replicas | Hosts and health, not APIs. See [Load Balancing](/chapters/load-balancing) |
| Reverse proxy | Into a set of servers | TLS, compression, caching, routing by host/path | HTTP, not consumers |
| API gateway | North-south (external clients to services) | API management: routing, authn, rate limits, keys, transformation, aggregation | Consumers, API products, plans |
| Service mesh | East-west (service to service) | mTLS, retries, timeouts, traffic shifting, telemetry via sidecars or node proxies | Services and their identities. See [Service Mesh](/chapters/service-mesh) |
| BFF | One client type to services | Client-specific aggregation and shaping | One frontend's needs. See [Backend for Frontend](/chapters/backend-for-frontend) |

```mermaid
flowchart LR
    CL["Clients: web, mobile, partners"] --> LB["Cloud load balancer"]
    LB --> GW1["Gateway replica 1"]
    LB --> GW2["Gateway replica 2"]
    GW1 & GW2 --> BFFW["Web BFF"]
    GW1 & GW2 --> BFFM["Mobile BFF"]
    GW1 & GW2 --> S1["Orders service"]
    BFFW & BFFM --> S1
    BFFW & BFFM --> S2["Users service"]
    S1 <-- "east-west via mesh sidecars, mTLS" --> S2
```
*Figure: a typical layering: L4/L7 load balancer, stateless gateway replicas for north-south traffic, optional BFFs, and a mesh for service-to-service traffic.*

## Designing for production

### Availability and scaling

The gateway is on every request's path, so its availability caps the whole API's availability.
- Run **multiple stateless replicas** behind a load balancer, across availability zones. Autoscale on CPU and connection count.
- Keep **state out** of gateway instances. Rate-limit counters and token revocation lists live in a shared store (usually Redis) or use approximate local limits. Per-instance counters mean the real limit is `limit × replicas`.
- **Cache** what you can: JWKS public keys for JWT verification (verify locally instead of calling the identity provider on each request), route config, API key lookups with a short TTL.
- Make **config changes safe**: version it, validate it before applying, roll it out gradually. A bad route table is a total outage.
- Consider **cell-based or per-domain gateways** at large scale so one misconfiguration or noisy tenant can't take down everything (Uber's DOMA puts a gateway in front of each domain).

### Timeouts and retries

- Every upstream call needs a **timeout** shorter than the client's timeout; otherwise the gateway keeps working on requests the client has abandoned.
- **Retry only idempotent requests** (`GET`, `PUT`, `DELETE`, or `POST` with an [idempotency key](/chapters/idempotency)), with backoff, a small cap, and a retry budget; otherwise a struggling service gets amplified load.
- **Circuit breakers** per upstream stop sending traffic to a failing service and return a fast `503`. See [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).
- Map failures to the right status: upstream unreachable or invalid response `502`, upstream timeout `504`, shed load or open circuit `503`.

### Authentication at the gateway, authorization in the service

The gateway answers "**who** is this?" once (verify the JWT signature and expiry, check the API key) and forwards a trusted identity. The service answers "**may** this identity do **this** to **this** resource?", because only it knows that order 7 belongs to user 123. Putting resource-level authorization in the gateway duplicates domain knowledge and breaks the moment a service is called another way. Services should also not be reachable without passing through the gateway (network policy, mTLS), or must verify the token themselves (zero trust).

## Real-world examples

- **Netflix Zuul.** Netflix's edge gateway routed all streaming API traffic to backend services, with dynamic filters for auth, routing, load shedding and canary testing. Zuul 2 (2018) moved from blocking servlets to asynchronous Netty to handle many more concurrent connections per instance. Netflix later moved much of the client-facing API layer to a federated GraphQL gateway.
- **Amazon API Gateway.** Managed gateway with REST, HTTP and WebSocket APIs; integrates with Lambda and other AWS services, usage plans with API keys and throttling, JWT/Cognito authorizers. Known constraints include an integration timeout that defaults to 29 seconds and payload size limits, which shape how long-running work is designed (return `202` and poll, or use async jobs).
- **Kong** (built on NGINX/OpenResty) and **Apache APISIX**: open-source gateways with plugin ecosystems for auth, rate limiting, transformations and logging; common in self-hosted and Kubernetes setups.
- **Envoy-based gateways** (Envoy Gateway, Emissary-ingress, Gloo) and the Kubernetes **Gateway API** (`Gateway`, `HTTPRoute` resources), the successor to `Ingress` for richer routing in Kubernetes.
- **Spring Cloud Gateway**: Java gateway common in Spring microservice stacks, the successor to Zuul 1 there.
- **Apigee, Azure API Management, Kong Konnect**: "API management" products that add developer portals, API products and monetization plans, analytics and partner onboarding on top of a gateway.
- **Stripe, GitHub, Twilio public APIs**: one public host with API keys or tokens, per-key rate limits and consistent errors, while many internal services sit behind it. The consistency of a public API across hundreds of internal services is largely a gateway responsibility.

## Trade-offs

| Benefit | Cost |
|---------|------|
| One entry point; clients decoupled from internal topology | Extra network hop: typically a millisecond or two of added latency |
| Cross-cutting concerns implemented once, consistently | Critical-path component: needs HA, capacity planning, careful config rollout |
| Smaller attack surface; services stay private | Can become a bottleneck for teams if one team must change gateway config for every new endpoint |
| Aggregation reduces client round trips | Aggregation logic tends to grow into business logic |
| Central place for metrics, tracing, rate limits | Central place for misconfiguration: a bad route table breaks everything |
| Enables canaries, versioning, protocol translation | Another technology to operate, upgrade and secure |

Managed gateway (AWS API Gateway, Apigee) versus self-hosted (Kong, Envoy, NGINX): managed means less operational work and built-in scaling, but per-request pricing, hard limits (timeouts, payload size) and vendor lock-in. Self-hosted means full control and lower cost at high volume, but you run it.

## Common pitfalls

1. **Business logic in the gateway.** Pricing rules, order validation and data joins in gateway scripts create a distributed monolith whose center is a proxy. Keep the gateway to policy and routing; put domain logic in services.
2. **A single gateway owned by one team** that every other team must ask for changes. Use self-service, declarative route config per team (e.g. Kubernetes `HTTPRoute` objects in each team's repo).
3. **Single point of failure.** One instance, or all instances in one zone, or a shared config with no validation.
4. **No timeouts, or retries on non-idempotent requests.** Leads to hung connections, thread exhaustion, and duplicated payments.
5. **Trusting client-supplied identity headers.** Always strip `x-user-id`-style headers from incoming requests before setting your own.
6. **Prefix matching without segment boundaries and without path normalization.** `/admin` matching `/administrator`, or `/public/../admin` bypassing auth.
7. **Per-instance rate limiting presented as a global limit.** With 10 replicas, "100 per minute" is really up to 1,000.
8. **Doing all authorization at the gateway.** Services must still check resource ownership; otherwise any authenticated user can read anyone's order (an IDOR bug).
9. **Aggregation without per-call timeouts and partial results.** The slowest optional service sets the latency of the whole screen, and one failure fails everything.
10. **Huge request/response transformations** at the gateway (buffering large bodies, heavy JSON rewriting). Adds latency and memory pressure; stream where possible.

## Interview questions

### Q: What is an API gateway and why would you use one?

A reverse proxy that is the single entry point for external clients into a set of backend services. It routes requests to the right service and centralizes cross-cutting concerns: TLS termination, authentication, rate limiting, request validation, CORS, logging, metrics and tracing, sometimes caching and response aggregation. It decouples clients from the internal service layout, shrinks the attack surface, and avoids re-implementing the same concerns in every service.

### Q: How is an API gateway different from a load balancer and from a service mesh?

A load balancer spreads traffic across instances of one service and knows about hosts and health, not APIs or consumers. An API gateway handles north-south traffic and API concerns: routing across many services, auth, per-consumer rate limits and keys, transformation, aggregation. A service mesh handles east-west, service-to-service traffic with sidecars or node proxies: mTLS, retries, timeouts, traffic shifting, telemetry. The same software (Envoy) can play all three roles; the distinction is the role and the traffic direction.

### Q: Isn't the gateway a single point of failure? How do you make it highly available?

It is on the critical path, so you run several stateless replicas behind a load balancer across availability zones, autoscale them, keep state (rate-limit counters, sessions) in a shared store, cache auth keys locally so the identity provider isn't on the hot path, set timeouts and circuit breakers so slow upstreams can't exhaust gateway resources, and roll out config changes gradually with validation. At large scale you split into multiple gateways per domain or per cell to limit blast radius.

### Q: Where should authentication and authorization happen?

Authentication at the gateway: validate the token or API key once and forward a trusted identity (user ID, scopes) to services, after stripping any client-supplied versions of those headers. Coarse authorization (scope `orders.read` required for this route) can also be at the gateway. Fine-grained authorization (does this user own this order?) belongs in the service, which owns the data. Services should only be reachable through the gateway or via mTLS, or verify tokens themselves.

### Q: How would you implement rate limiting in a gateway with 20 replicas?

Per-instance counters would allow 20 times the limit. Use a shared store such as Redis with an atomic algorithm (token bucket or sliding window via a Lua script or `INCR` with expiry) keyed by API key or user and route; or use local limits of `limit / replicas` with consistent load balancing when approximate is fine; or a hybrid with local buckets periodically synced. Return `429` with `Retry-After` and rate-limit headers. Decide whether to fail open or closed if Redis is down. Details in [Rate Limiting](/chapters/rate-limiting).

### Q: A mobile screen needs data from five services. How do you handle it?

Aggregate server-side so the app makes one request: the gateway or, better if it's screen-specific, a mobile BFF calls the five services in parallel with individual timeouts, marks which data is required versus optional, returns partial results with defaults for optional failures, and caches what's cacheable. Alternatively a GraphQL layer lets the client ask for exactly the fields it needs while the server resolves them from the services.

### Q: What should a gateway return when an upstream service is slow or down?

Timeout below the client's timeout; on timeout return `504 Gateway Timeout`; on connection failure or invalid upstream response `502 Bad Gateway`; when a circuit is open or the gateway is shedding load, a fast `503 Service Unavailable` with `Retry-After`. Retry only idempotent requests, with backoff and a cap. For aggregated responses, degrade optional parts instead of failing.

### Q: What are the risks of putting too much into the gateway?

It becomes a bottleneck in two ways: technically (more CPU and latency per request, bigger blast radius for bugs) and organizationally (every team waits on the gateway team). Business logic there couples all services to one deployable. Keep it to routing and policy, make route config self-service per team, and push client-specific composition to BFFs and domain logic to services.

### Q: How do you version APIs at the gateway?

Route by version in the path (`/v1/`, `/v2/`), a header, or media type to different upstreams or service versions; transform old-version requests to the new format for a deprecation period; add `Deprecation` and `Sunset` headers; and track per-version usage per consumer to know when a version can be removed. See [API Versioning](/chapters/api-versioning).

## Further reading

- Chris Richardson, "Pattern: API Gateway / Backends for Frontends" (microservices.io).
- Sam Newman, *Building Microservices* (2nd ed.), chapters on communication styles and edge security.
- Netflix Technology Blog, "Open Sourcing Zuul 2" (2018).
- AWS documentation, "Amazon API Gateway quotas and important notes".
- Kubernetes Gateway API documentation (gateway-api.sigs.k8s.io).
- Envoy proxy documentation, "HTTP routing" and "Rate limiting".
- OWASP API Security Top 10 (broken object level authorization, unrestricted resource consumption).

## Hands-on practice

Build a tiny API gateway with only `node:http` and `fetch`. It sits in front of two stub upstream services and does the cross-cutting work the chapter describes: path-based routing, API-key authentication, a per-client rate limit, and a request ID that is forwarded downstream.

### Setup

```bash
mkdir gw-lab && cd gw-lab && node --version   # Node.js 24
touch gateway.js users.js orders.js
```

No dependencies and no Docker are needed.

### Steps

1. In `users.js` and `orders.js`, start two `node:http` servers on ports 4001 and 4002 that echo back JSON including the incoming `x-request-id` header.
2. In `gateway.js`, listen on 3000 and keep a route table such as `{ '/users': 'http://localhost:4001', '/orders': 'http://localhost:4002' }`. Match by path prefix and return 404 for unknown prefixes.
3. Add an auth step before routing: require an `x-api-key` header that exists in an in-memory map of key to client name; otherwise return 401.
4. Add a fixed-window or token-bucket limiter keyed by client name (for example 5 requests per 10 seconds). Return 429 with a `Retry-After` header when exceeded.
5. Generate `crypto.randomUUID()` as the request ID, set it on the upstream request, and log one line per request (client, route, status, latency).
6. Forward with `fetch(upstreamUrl, { method, headers, body })` and use `AbortSignal.timeout(1000)`. Map an upstream timeout to 504 and a connection error to 502.
7. Kill `orders.js` and hit `/orders` to observe the 502, while `/users` keeps working.

### Done when

- [ ] A request without a valid key gets 401 and never reaches an upstream (check upstream logs).
- [ ] The sixth request within the window from one client gets 429, while a second client is unaffected.
- [ ] Both upstreams log the same `x-request-id` that the gateway logged.
- [ ] A stopped upstream yields 502 (or 504 if you add an artificial delay) without crashing the gateway.

### Stretch

- Add response aggregation: `GET /dashboard` calls both upstreams in parallel and merges the results, returning partial data if one fails.
- Add a simple circuit breaker per upstream that fails fast after 3 consecutive errors.
