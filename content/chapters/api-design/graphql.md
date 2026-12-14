---
title: GraphQL
slug: graphql
category: api-design
order: 7
must: true
xp: 20
summary: A typed query language where clients ask for exactly the fields they need from one endpoint, trading REST's simplicity and caching for flexibility and a self-describing schema.
readingMinutes: 17
exercises: []
---

## TL;DR

- **GraphQL** is a query language and runtime for APIs, open-sourced by Facebook in 2015. Clients send a **query** describing the exact shape of data they want; the server returns JSON in that shape, from typically **one endpoint** (`POST /graphql`).
- It fixes REST's **over-fetching** (too many fields), **under-fetching** (needing several round trips), and gives a **strongly typed, introspectable schema** that drives tooling and docs.
- Three operation types: **query** (read), **mutation** (write), **subscription** (push updates, usually over WebSockets).
- Execution is by **resolvers**, one function per field. Naive resolvers cause the **N+1 problem**; the standard fix is **batching with DataLoader**. See [N+1 Query Problem](/chapters/n-plus-one-query-problem).
- Costs: HTTP caching is hard (everything is a POST to one URL), **query cost/depth control** is mandatory (or one query can DoS you), authorization must be per field/object, errors are returned with HTTP `200`, and observability needs extra work.
- Use it for many diverse clients (web, mobile, partners) over a graph of data, or when a [Backend for Frontend](/chapters/backend-for-frontend) role is needed. Prefer [REST](/chapters/rest-api-design) for simple public CRUD APIs and [gRPC](/chapters/grpc) for internal service-to-service calls.

## The problem GraphQL addresses

A mobile profile screen needs a user's name, avatar, their last 3 posts (title only) and the count of followers. With REST resources:

```text
GET /users/7                 -> 40 fields, we need 2   (over-fetching)
GET /users/7/posts?limit=3   -> second round trip      (under-fetching)
GET /users/7/followers/count -> third round trip
```

On a slow mobile network, three sequential round trips hurt. REST workarounds exist (`fields=`, `expand=`, composite endpoints, a BFF per client), but each new screen tends to need a new endpoint or parameter. With GraphQL the client states the need once:

```graphql
query Profile($id: ID!) {
  user(id: $id) {
    name
    avatarUrl
    followerCount
    posts(first: 3) { edges { node { title } } }
  }
}
```

One request, one response with exactly those fields. The frontend team changes the query without waiting for backend changes.

```mermaid
flowchart LR
    subgraph REST
        M1[Mobile app] -->|"GET /users/7"| R1[Users]
        M1 -->|"GET /users/7/posts"| R2[Posts]
        M1 -->|"GET /users/7/followers/count"| R3[Social]
    end
    subgraph GraphQL
        M2[Mobile app] -->|"one query"| G["GraphQL server<br/>(gateway)"]
        G --> U[Users service]
        G --> P[Posts service]
        G --> S[Social service]
    end
```
*Figure: REST needs several round trips from the client; GraphQL moves the fan-out to the server, which sits near the data.*

## Core concepts

### Schema and types (SDL)

The schema is a contract written in the Schema Definition Language:

```graphql
type User {
  id: ID!                    # ! = non-null
  name: String!
  email: String              # nullable
  followerCount: Int!
  posts(first: Int = 10, after: String): PostConnection!
}

type Post {
  id: ID!
  title: String!
  author: User!
  status: PostStatus!
}

enum PostStatus { DRAFT PUBLISHED }

input CreatePostInput { title: String!, body: String! }

type Query {
  user(id: ID!): User
  feed(first: Int!, after: String): PostConnection!
}

type Mutation {
  createPost(input: CreatePostInput!): CreatePostPayload!
}

type Subscription {
  postPublished: Post!
}
```

Types: scalars (`Int`, `Float`, `String`, `Boolean`, `ID`, plus custom ones like `DateTime`), objects, enums, interfaces, unions, and **input** types (used only for arguments). Nullability is part of the type system and is explicit; it determines how errors propagate (see below).

### Operations

- **Query**: reads; the server may run top-level fields in parallel.
- **Mutation**: writes; top-level mutation fields execute **serially, in order**, so side effects are predictable. Return the changed object so clients can update their cache.
- **Subscription**: a long-lived stream of events (`postPublished`), delivered over WebSocket (graphql-ws) or SSE. See [WebSockets & Real-Time Updates](/chapters/websockets-real-time) and [Server-Sent Events](/chapters/server-sent-events).

### Introspection

Clients can query the schema itself (`__schema`, `__type`), enabling GraphiQL/Apollo Sandbox, code generation (typed TypeScript clients from queries) and automatic docs. In production, many teams disable introspection for public endpoints or allow it only to authenticated users, since it eases reconnaissance, though real security must not depend on hiding the schema.

### Resolvers and the execution model

Each field has a **resolver** `(parent, args, context, info) => value`. The engine walks the query tree, calling resolvers; if a field returns an object, its sub-selection resolvers run on that object.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as GraphQL server
    participant DB as Data sources
    C->>S: POST /graphql { query }
    S->>S: parse, validate against schema
    S->>S: execute resolvers (Query.feed)
    S->>DB: load posts
    DB-->>S: 10 posts
    loop each post
        S->>DB: Post.author resolver: load user (N+1!)
    end
    S-->>C: 200 { "data": {...}, "errors": [...] }
```
*Figure: request lifecycle. Per-item resolvers calling the database one by one is how N+1 sneaks in.*

```js
// Minimal server with graphql-js (the reference implementation)
const { graphql, buildSchema } = require('graphql');

const schema = buildSchema(`
  type Author { id: ID!, name: String! }
  type Post { id: ID!, title: String!, author: Author! }
  type Query { posts: [Post!]! }
`);

const db = {
  posts: [{ id: '1', title: 'A', authorId: 'u1' }, { id: '2', title: 'B', authorId: 'u1' }],
  users: { u1: { id: 'u1', name: 'Ada' } },
};

const rootValue = {
  posts: () => db.posts.map((p) => ({
    ...p,
    author: () => db.users[p.authorId],     // field resolver: runs once per post (N+1 risk with a real DB)
  })),
};

graphql({ schema, rootValue, source: '{ posts { title author { name } } }' })
  .then((r) => console.log(JSON.stringify(r)));
// {"data":{"posts":[{"title":"A","author":{"name":"Ada"}},{"title":"B","author":{"name":"Ada"}}]}}
```

In production you would use a server such as Apollo Server, GraphQL Yoga, Mercurius or Pothos/Nexus on top of Express/Fastify, with generated types.

## The N+1 problem and DataLoader

Query: 20 posts, each with `author`. A naive `Post.author` resolver runs `SELECT * FROM users WHERE id = ?` 20 times: **1 + N** queries. This is the classic GraphQL performance trap, and it is worse than in REST because the shape of the data is decided by the client at runtime.

**DataLoader** (Facebook's utility) fixes it with two ideas: **batching** (collect all `load(key)` calls made in the same tick of the event loop and call your batch function once with all keys) and **per-request caching** (same key returns the same promise).

```js
const DataLoader = require('dataloader');

// batch function: receives keys, MUST return values in the same order and length as keys
const makeUserLoader = (db) => new DataLoader(async (ids) => {
  const rows = await db.query('SELECT * FROM users WHERE id = ANY($1)', [ids]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id) ?? new Error(`User ${id} not found`));
});

// build loaders PER REQUEST (they cache), and put them on the context
const context = ({ req }) => ({ user: req.user, loaders: { user: makeUserLoader(db) } });

const resolvers = {
  Post: { author: (post, _args, ctx) => ctx.loaders.user.load(post.authorId) },
};
// 20 posts -> 20 load() calls in one tick -> ONE query with 20 ids
```

Rules: create loaders **per request** (a global loader would cache stale data and leak data across users), keep result ordering correct, and batch by the same key space. Other options: join-aware resolvers that look ahead at the requested fields (`info`) and build one SQL query, or ORMs/tools that generate efficient queries from the selection set. See [Query Optimization](/chapters/query-optimization) and [Connection Pooling](/chapters/connection-pooling) (batched queries also keep pool pressure down).

## Pagination

The community standard is the **Relay Cursor Connections** spec: a field returns a `Connection` with `edges { cursor node }` and `pageInfo { hasNextPage endCursor }`, taking `first`/`after` (and `last`/`before`). Cursors are opaque strings. See [Pagination](/chapters/pagination) for how to build them with keyset queries. Plain offset arguments also work for simple cases.

## Errors

GraphQL commonly returns **HTTP 200** even when something failed, with an `errors` array in the body, and possibly **partial data**:

```json
{
  "data": { "user": { "name": "Ada", "email": null } },
  "errors": [{
    "message": "Not authorized to read email",
    "path": ["user", "email"],
    "extensions": { "code": "FORBIDDEN" }
  }]
}
```

- If a **nullable** field's resolver throws, that field becomes `null` and an error is listed. If a **non-null** (`!`) field throws, the null **propagates up** to the nearest nullable parent, which can wipe out large parts of the response. Choose nullability deliberately: non-null is a strong promise, so only use it when failure is truly impossible or should fail the parent.
- Request-level problems (syntax error, validation failure) return no `data` and often `400` (the newer GraphQL-over-HTTP spec recommends `application/graphql-response+json` with `4xx` for these).
- For expected business errors in mutations, many teams model them as **data** (a union such as `CreatePostResult = Post | ValidationError | RateLimited`) rather than top-level errors, so clients get typed handling.
- Monitoring must not rely on HTTP status alone. See [HTTP Methods & Status Codes](/chapters/http-methods-status-codes) and [Request Validation & Error Handling](/chapters/request-validation-error-handling): count `errors` by `extensions.code`, and track per-operation latency using operation names.

## Security and performance controls

An open GraphQL endpoint lets clients compose expensive queries. Protect it:

```graphql
# a "query bomb": exponential work from one small request
query { user(id: 1) { friends { friends { friends { friends { name } } } } } }
```

| Control | Purpose |
|---------|---------|
| **Depth limit** | Reject queries nested deeper than N |
| **Complexity / cost analysis** | Assign cost per field (list fields multiply by `first`), reject over a budget. GitHub's API computes "node limits" and rate-limit points per query |
| **Pagination limits** | Require `first` and cap it (e.g. max 100) |
| **Timeouts** | Per-operation execution deadline |
| **Persisted queries / allowlist** | Only pre-registered query hashes are accepted in production (smaller requests, GET-cacheable, blocks arbitrary queries). Automatic Persisted Queries (APQ) is Apollo's variant |
| **Rate limiting by cost** | Request-count limits are meaningless when one request can cost 1 or 100,000. See [Rate Limiting](/chapters/rate-limiting) |
| **Disable introspection** in production for non-public schemas | Reduces recon |
| **Batching limits** | Arrays of operations in one HTTP request enable brute-force (e.g. 1,000 login attempts in one request bypassing per-request limits) |
| **Input validation** | Types check shape only, not business rules; see [Request Validation & Error Handling](/chapters/request-validation-error-handling) |

**Authorization:** do not enforce it only at the top-level query. The same `User` object can be reached by many paths (`post.author`, `comment.author`, `friends`), so put checks **in the data/domain layer** or per-field (directives, middleware like graphql-shield), not only at the entry point. See [Authentication vs Authorization](/chapters/authentication-vs-authorization) and [RBAC](/chapters/rbac). Authenticate once per HTTP request and pass the identity through `context`.

**Injection:** GraphQL variables are typed, but resolvers that concatenate arguments into SQL are still injectable: always use parameterized queries ([SQL Injection](/chapters/sql-injection)).

## Caching

REST caches by URL with `GET` and `Cache-Control` at CDNs and browsers ([HTTP Caching](/chapters/http-caching)). GraphQL typically uses `POST /graphql` with a body, so intermediaries cannot cache it. Options:

- **Client-side normalized cache** (Apollo Client, Relay, urql): stores entities by `__typename + id`, so a mutation result updates every view that shows that object.
- **Persisted queries over GET** so a CDN can cache by query hash and variables, with `Cache-Control` hints per field (`@cacheControl`).
- **Server-side caching** in resolvers/DataLoader and in [Redis](/chapters/redis-basics), at the data source layer rather than the HTTP layer. See [Caching Strategies](/chapters/caching-strategies).
- **Response caching** keyed by query + variables + user scope (careful about per-user data).

## GraphQL in a microservices world: federation

With many services, a single GraphQL **gateway** composes a **supergraph** from subgraphs. **Apollo Federation** (and alternatives like schema stitching, GraphQL Mesh, or Hasura remote joins) lets each team own part of the schema and extend shared types across services (for example `Order.customer` resolved by the Users subgraph).

```mermaid
flowchart TB
    C[Clients] --> GW["Router / gateway<br/>query planner"]
    GW --> A["Users subgraph"]
    GW --> B["Orders subgraph"]
    GW --> D["Catalog subgraph"]
    A --> DBA[(Users DB)]
    B --> DBB[(Orders DB)]
    D --> DBD[(Catalog DB)]
```
*Figure: federated GraphQL. The router plans a query across subgraphs and merges results; each team owns its subgraph. It plays a role similar to an [API gateway](/chapters/api-gateway) or [BFF](/chapters/backend-for-frontend).*

Federation brings the usual distributed-systems costs: the gateway is a critical dependency and latency amplifier, cross-subgraph queries need careful batching (entity lookups), and the schema is shared organization-wide, so governance and breaking-change checks (schema registry, CI composition checks) are mandatory.

## Versioning and evolution

GraphQL discourages explicit versions. Evolve additively: new fields and types are non-breaking because clients only receive what they ask for; mark old fields `@deprecated(reason: "Use fullName")`, monitor per-field usage (Apollo Studio, Hive, custom metrics) and remove when unused. Renaming or retyping a field, making an argument required or making a nullable field non-null in *inputs* are breaking. See [API Versioning](/chapters/api-versioning).

## GraphQL vs REST vs gRPC

| | REST | GraphQL | gRPC |
|---|------|---------|------|
| Endpoints | Many, one per resource | Usually one | Many RPC methods |
| Data shape | Server decides | Client decides | Server decides (protobuf) |
| Over/under-fetching | Common | Eliminated | N/A, fixed messages |
| HTTP caching | Excellent | Poor (needs persisted queries/client cache) | Not HTTP-cache friendly |
| Typing/contract | Optional (OpenAPI) | Built-in schema | Built-in `.proto` |
| Real-time | SSE/WebSocket add-ons | Subscriptions | Native streaming |
| Error model | HTTP status codes | 200 + `errors` array | gRPC status codes |
| File upload | Native multipart | Awkward (multipart spec extension) | Streaming |
| Operational maturity | Highest | Needs cost control, tracing per field | Strong internal tooling |
| Best for | Public CRUD, caching, simplicity | Varied clients, graph data, rapid UI iteration | Internal low-latency services |

See [REST API Design](/chapters/rest-api-design) and [gRPC](/chapters/grpc). Many architectures combine them: gRPC between services, a GraphQL gateway for client apps, REST for webhooks and partner integrations ([Webhooks](/chapters/webhooks)).

## Real-world examples

- **Facebook** created it in 2012 for the news feed on mobile (slow networks, many data shapes per screen) and open-sourced it in 2015. Relay, the connection spec and DataLoader came from this work.
- **GitHub** offers a public GraphQL API (v4) alongside REST: a single query fetches repository, issues and reviewers, and it rate-limits by computed node cost rather than request count.
- **Shopify** has Storefront and Admin GraphQL APIs with cost-based throttling (a leaky bucket measured in query-cost points, restoring at a fixed rate per second).
- **Netflix** uses federated GraphQL (DGS framework) to give studio and consumer apps a unified graph over many services. **Airbnb** and **Twitter** have also published their gateway journeys.
- **Hasura / PostGraphile** auto-generate GraphQL from a PostgreSQL schema, fast for internal tools, but require care with authorization rules and exposing storage shape.

## Trade-offs

- **Flexibility vs predictability**: clients can ask for anything, so performance is harder to predict and test than a fixed set of REST endpoints. You need query cost analysis and observability by operation name.
- **Fewer round trips vs server complexity**: complexity moves to the server (resolvers, batching, authorization per field, query planner).
- **Strong schema vs rigidity**: great tooling, codegen and docs; schema design mistakes (nullability, naming) are costly to reverse because clients depend on them.
- **Caching**: loses free HTTP caching; gains normalized client caches. Teams that care about CDN caching of public read-heavy data often keep REST for that.
- **Single endpoint vs generic tooling**: WAFs, API gateways, logs and dashboards keyed on URL and status lose resolution (everything is `POST /graphql` and `200`). You must parse operation names.
- **Error semantics**: partial success is expressive but easy to mishandle; clients must check `errors` even on `200`.
- **Learning curve**: both teams must learn schema design, resolvers, DataLoader, and client caching.
- **File upload, binary and streaming**: awkward compared with REST or gRPC.
- **Federation**: organizational scalability vs a central dependency and added hop.
- **Not always faster**: a naive GraphQL server doing N+1 queries is slower than a hand-tuned REST endpoint; the gain is mostly in network round trips and developer productivity.

## Common pitfalls

1. **N+1 queries** from per-field resolvers without DataLoader or look-ahead.
2. **A global (shared) DataLoader** across requests: leaks one user's data to another and serves stale cache. Create per request.
3. **No depth/complexity limits**: a single request can melt the database.
4. **Authorization only at the root**: sensitive fields reachable through another path.
5. **Exposing the database schema 1:1** (auto-generated CRUD), coupling clients to storage and leaking internals; design the schema around client use cases.
6. **Overusing non-null `!`**: one failing field nulls out its parent and may erase the whole payload.
7. **Mutations that return nothing**, forcing clients to refetch; return the updated object and changed fields.
8. **Ignoring `errors` on HTTP 200** in clients, and monitoring only HTTP statuses so outages look like 100% success.
9. **Unbounded list fields**: always paginate with `first` and a cap.
10. **Leaving introspection and GraphiQL on** for private APIs in production.
11. **Allowing query batching with no limits**, bypassing per-request rate limits and login throttling.
12. **Breaking changes by renaming or removing fields** without a deprecation period and usage data.
13. **Returning 200 with `data: null`** for authentication failures instead of a clear unauthenticated error (clients cannot tell if they need to log in again). Use `extensions.code: UNAUTHENTICATED` and, at the HTTP layer where appropriate, `401`.
14. **Treating GraphQL as a database query language**: it is not; resolvers can fetch from anything, and exposing arbitrary filters/joins invites expensive queries.

## Interview questions

**1. What problems does GraphQL solve compared to REST?**
Over-fetching, under-fetching (multiple round trips), and rigid per-screen endpoints. It provides a typed schema, introspection and one flexible endpoint, so clients can evolve independently. It does not remove backend work; it relocates it to resolvers.

**2. What is the N+1 problem in GraphQL and how do you fix it?**
A list of N items where each item's field resolver runs its own query, giving 1 + N database calls. Fix with DataLoader (batch per tick plus per-request cache), joins or look-ahead on the selection set, or specialized SQL generation. Always create loaders per request.

**3. How do you handle errors in GraphQL?**
Responses can be `200` with `data` and `errors`; nullable fields become `null` on error, non-null errors propagate to the nearest nullable parent. Model expected domain errors as union types; use `extensions.code` for machine handling; monitor error counts by code and operation since HTTP status cannot be used.

**4. How would you secure a GraphQL API against expensive queries?**
Depth limits, query cost analysis with pagination caps, timeouts, persisted-query allowlists, cost-based rate limiting ([Rate Limiting](/chapters/rate-limiting)), disabling batching abuse, and limiting introspection in production.

**5. How do you cache GraphQL?**
Client normalized caches (Apollo/Relay), persisted queries via GET for CDN caching, per-field cache hints, server-side caching at resolver or data-source level, and DataLoader for per-request dedup. HTTP-level caching is limited because requests are `POST` to one URL.

**6. Query vs mutation vs subscription?**
Query reads (top-level fields may run in parallel). Mutation writes (top-level fields run serially). Subscription opens a stream of events, usually over WebSockets.

**7. How do you do pagination in GraphQL?**
Relay connections: `first/after`, `edges { cursor node }`, `pageInfo { hasNextPage endCursor }`, with opaque cursors backed by keyset queries. See [Pagination](/chapters/pagination).

**8. How does GraphQL deal with versioning?**
By evolving the schema additively, deprecating fields with `@deprecated`, tracking field usage, and removing unused fields later. Breaking changes need coordination or a new field/type. See [API Versioning](/chapters/api-versioning).

**9. When would you not use GraphQL?**
Simple CRUD APIs, public cache-heavy read APIs that benefit from CDNs, file transfer, internal service-to-service calls (gRPC is a better fit), small teams where the added complexity is not justified.

**10. What is federation?**
Composing multiple GraphQL services (subgraphs) into one supergraph behind a router that plans queries across them, letting teams own parts of the schema. The cost: a critical gateway, cross-service latency, and governance of a shared schema.

**11. Where do you put authorization logic?**
In the domain/service layer or per-field, not only at the root resolver, because objects are reachable through many paths. Authenticate at the HTTP layer and propagate identity via the context object.

**12. Is GraphQL always one request per query? Does it replace a BFF?**
Usually one HTTP request per operation (batching is optional). A GraphQL gateway can fulfil the role of a BFF by shaping data for clients, but per-client orchestration logic can still live in a BFF or in resolvers. See [Backend for Frontend](/chapters/backend-for-frontend).

## Further reading

- GraphQL Specification and graphql.org "Learn" (including "Best Practices").
- GraphQL over HTTP specification (graphql.github.io/graphql-over-http).
- Relay Cursor Connections Specification.
- DataLoader README (github.com/graphql/dataloader).
- Apollo Federation docs and Production Ready GraphQL by Marc-Andre Giroux.
- GitHub docs: "Rate limits and node limits for the GraphQL API".
- OWASP GraphQL Cheat Sheet.

## Hands-on practice

You will reproduce the N+1 problem in a GraphQL schema, count the backend calls, and fix it with DataLoader. This exercises the chapter's section on resolvers, N+1 and batching.

### Setup

```bash
mkdir graphql-lab && cd graphql-lab && npm init -y
npm i graphql dataloader
```

### Steps

1. Create fake data access functions that increment a counter: `getPosts()` and `getAuthorById(id)` (use an in-memory array, and `await` a short `setTimeout` to mimic latency).
2. Build a schema with `graphql`'s `buildSchema`: `type Query { posts: [Post!]! }`, `type Post { id: ID!, title: String!, author: User! }`, `type User { id: ID!, name: String! }` with 50 posts by 5 authors.
3. Execute `{ posts { title author { name } } }` with `graphql({ schema, source, rootValue })` (no HTTP server needed) and print the counter. You should see 1 + 50 calls.
4. Add `getAuthorsByIds(ids)` that costs one counted call, create a per-request `DataLoader` that uses it, and put the loader in the `contextValue`.
5. Re-run the query and confirm the counter drops to 2 (or 1 + 1).
6. Add a depth limit: write a small check on the parsed query AST (`parse` from `graphql`) that rejects queries nested deeper than 5, and test it with `{ posts { author { posts { author { posts { title } } } } } }`.

### Done when

- [ ] Before the fix the counter shows about 51 calls; after it shows 2.
- [ ] The loader is created per request, not at module level (explain why in a code comment).
- [ ] The deep query is rejected before any resolver runs.
- [ ] Results are returned in the same order as the requested ids.

### Stretch

- Add a query cost estimate (list fields multiply) and reject queries over a budget.
- Make `author` nullable and show what a failed batch item does to the response `errors` array.
