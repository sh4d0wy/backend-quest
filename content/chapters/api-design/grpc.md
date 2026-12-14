---
title: gRPC
slug: grpc
category: api-design
order: 8
must: true
xp: 20
summary: A contract-first RPC framework built on HTTP/2 and Protocol Buffers, with streaming, deadlines and code generation.
readingMinutes: 20
exercises: []
---

## TL;DR

- **gRPC** is an open-source RPC framework (originally from Google). You describe services and messages in a `.proto` file, generate client and server code in any language, and call remote methods as if they were local functions.
- It runs over **HTTP/2** and encodes messages with **Protocol Buffers** (protobuf), a compact binary format. Together they give multiplexed connections, header compression and payloads that are typically much smaller and faster to (de)serialize than JSON.
- Four call types: **unary**, **server streaming**, **client streaming** and **bidirectional streaming**.
- First-class **deadlines** (a per-call timeout that propagates through the call chain), **metadata** (headers), **interceptors** (middleware) and a standard set of **status codes**.
- Best for **internal service-to-service** traffic and polyglot systems. Weaker for public APIs consumed from browsers (needs gRPC-Web or a gateway), and harder to debug by hand than REST + JSON.
- Backward compatibility is governed by protobuf rules: never reuse or renumber a field, only add new optional ones.

## The problem gRPC solves

In a microservice system ([monolith vs microservices](/chapters/monolith-vs-microservices)) a single user request can fan out to dozens of internal calls. With hand-written REST + JSON you pay for several things on every hop:

- **Text parsing.** JSON is verbose and CPU-costly to parse; field names are repeated in every message.
- **No enforced contract.** An OpenAPI file may exist, but nothing stops the client and server drifting apart. Clients are often hand-written.
- **Connection overhead.** HTTP/1.1 handles one request at a time per connection (head-of-line blocking), so clients open pools of connections.
- **No streaming story.** Streaming needs a separate technology ([WebSockets](/chapters/websockets-real-time), [SSE](/chapters/server-sent-events)).
- **Inconsistent conventions.** Every team invents its own timeout, error and retry behavior.

gRPC attacks all of these with a single, opinionated stack: a schema language (protobuf), a binary wire format, a transport (HTTP/2) and a code generator that produces typed clients and servers. The trade is that you give up the human-readable, curl-friendly simplicity of REST ([REST API design](/chapters/rest-api-design)).

## The building blocks

### Protocol Buffers (the contract)

A `.proto` file is the single source of truth for both sides:

```proto
syntax = "proto3";
package shop.v1;

service OrderService {
  rpc GetOrder (GetOrderRequest) returns (Order);                       // unary
  rpc ListOrders (ListOrdersRequest) returns (stream Order);            // server streaming
  rpc UploadItems (stream Item) returns (UploadSummary);                // client streaming
  rpc Chat (stream ChatMessage) returns (stream ChatMessage);           // bidirectional
}

message GetOrderRequest { string order_id = 1; }

message Order {
  string id = 1;
  string customer_id = 2;
  repeated LineItem items = 3;
  int64 total_cents = 4;
  OrderStatus status = 5;
  reserved 6;                 // a removed field: number can never be reused
  reserved "legacy_note";     // ...nor its name
}

enum OrderStatus {
  ORDER_STATUS_UNSPECIFIED = 0;   // proto3 requires a zero value; treat it as "unknown"
  ORDER_STATUS_PENDING = 1;
  ORDER_STATUS_PAID = 2;
}
```

The numbers (`= 1`, `= 2`) are **field tags**. On the wire a field is just `(tag, wire type, value)`; names never travel. That is why protobuf is small, and why the tag numbers are the real identity of a field. Field numbers 1 to 15 take one byte for the tag, so keep them for the most frequent fields.

Encoding details that come up in interviews:

- **Varint** encoding stores small integers in fewer bytes (the value 5 takes one byte). Negative `int32/int64` values are always 10 bytes; use `sint32/sint64` (ZigZag) if negatives are common.
- Missing fields are not sent. In proto3 scalar fields have default values (0, empty string, false), so "unset" and "zero" are indistinguishable unless you mark the field `optional` or wrap it (`google.protobuf.Int32Value`).
- Unknown fields are preserved and ignored, which is what makes adding fields backward and forward compatible.

### HTTP/2 (the transport)

gRPC maps each call to one HTTP/2 **stream** inside a long-lived TCP connection:

- **Multiplexing**: many concurrent calls share one connection with no head-of-line blocking at the HTTP layer (TCP-level blocking still exists).
- **Binary framing and HPACK header compression**: repeated headers (`:path`, `content-type`, auth tokens) cost almost nothing after the first call.
- **Flow control** per stream and per connection, which is how streaming gets backpressure ([backpressure](/chapters/backpressure)).
- **Trailers**: gRPC sends the final status (`grpc-status`, `grpc-message`) as HTTP trailers *after* the body. This is the reason a plain browser `fetch` cannot speak native gRPC: browsers do not expose trailers or fine-grained HTTP/2 framing.

A request looks like `POST /shop.v1.OrderService/GetOrder` with `content-type: application/grpc` and a body made of length-prefixed protobuf messages. Every call is a POST; the "route" is `/<package>.<Service>/<Method>`.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client stub (generated)
    participant H as HTTP/2 connection
    participant S as Server handler
    C->>C: serialize GetOrderRequest to protobuf
    C->>H: HEADERS :path=/shop.v1.OrderService/GetOrder, grpc-timeout=200m
    C->>H: DATA [5-byte prefix + protobuf bytes]
    H->>S: stream 7 opened
    S->>S: deserialize, run business logic
    S-->>H: HEADERS :status=200
    S-->>H: DATA [Order message]
    S-->>H: TRAILERS grpc-status=0 (OK)
    H-->>C: deserialize Order, return to caller
```
*Figure: a unary gRPC call on one HTTP/2 stream. The final status arrives in the trailers.*

## The four call types

| Type | Shape | Typical use |
|------|-------|-------------|
| Unary | 1 request, 1 response | Most calls: `GetOrder`, `CreatePayment` |
| Server streaming | 1 request, N responses | Large result sets, progress updates, change feeds |
| Client streaming | N requests, 1 response | Uploading chunks, batching telemetry, aggregations |
| Bidirectional | N requests and N responses, independent | Chat, live collaboration, interactive protocols |

In bidirectional streaming the two directions are independent: the server may reply after each message, after the client closes, or at any time. Ordering is guaranteed *within* a stream, not across streams.

```mermaid
flowchart LR
    subgraph Unary
      A1[Client] -->|1 req| B1[Server]
      B1 -->|1 resp| A1
    end
    subgraph ServerStream[Server streaming]
      A2[Client] -->|1 req| B2[Server]
      B2 -->|resp 1..N| A2
    end
    subgraph Bidi[Bidirectional]
      A3[Client] <-->|msgs both ways, independent| B3[Server]
    end
```
*Figure: unary, server-streaming and bidirectional shapes. Client streaming is the mirror of server streaming.*

## Using gRPC from Node.js

The common stack is `@grpc/grpc-js` (pure JS implementation) plus `@grpc/proto-loader` (loads `.proto` at runtime) or generated TypeScript code (for example with `ts-proto` or `@bufbuild/protobuf`/Connect).

```js
// server.js
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');

const def = loader.loadSync('order.proto', { keepCase: false, longs: String, defaults: true });
const pkg = grpc.loadPackageDefinition(def).shop.v1;

const server = new grpc.Server();
server.addService(pkg.OrderService.service, {
  getOrder(call, callback) {
    const { orderId } = call.request;
    if (!orderId) {
      return callback({ code: grpc.status.INVALID_ARGUMENT, message: 'order_id is required' });
    }
    // call.getDeadline() lets you stop work that nobody is waiting for any more
    callback(null, { id: orderId, customerId: 'c1', items: [], totalCents: '1999', status: 'ORDER_STATUS_PAID' });
  },
  listOrders(call) {                       // server streaming
    for (const o of fetchOrders(call.request)) call.write(o);
    call.end();
  },
});
server.bindAsync('0.0.0.0:50051', grpc.ServerCredentials.createInsecure(), () => {});
```

```js
// client.js
const client = new pkg.OrderService('orders.internal:50051', grpc.credentials.createInsecure());
const deadline = new Date(Date.now() + 300);                 // absolute deadline, 300 ms from now

client.getOrder({ orderId: 'o-42' }, { deadline }, (err, order) => {
  if (err) {
    if (err.code === grpc.status.DEADLINE_EXCEEDED) { /* handle timeout */ }
    return;
  }
  console.log(order);
});
```

Production code uses TLS credentials (or mTLS from a service mesh, see [service mesh](/chapters/service-mesh)), never `createInsecure()`.

## Deadlines, cancellation and status codes

**Deadlines, not timeouts.** A gRPC client sets a deadline (an absolute time, sent on the wire as the remaining duration in the `grpc-timeout` header). When it expires, the client call fails with `DEADLINE_EXCEEDED` and the server is told the call was cancelled. A good framework propagates the deadline: if service A has 500 ms left and calls B, B receives the *remaining* budget, not a fresh 30 seconds. This prevents "zombie" work and cascading latency ([timeouts, retries, circuit breakers](/chapters/timeouts-retries-circuit-breakers)). Always set a deadline; the default in most libraries is none, meaning wait forever.

**Cancellation.** If the client gives up or the upstream deadline expires, the cancellation propagates down the chain. Server handlers should check `call.cancelled` (or the abort signal in Connect-style libraries) and stop expensive work.

**Status codes.** gRPC has its own small set, independent of HTTP status (the HTTP status is nearly always 200):

| gRPC code | Meaning | Rough HTTP analogue | Retry? |
|-----------|---------|--------------------|--------|
| `OK` (0) | Success | 200 | n/a |
| `INVALID_ARGUMENT` (3) | Client sent a bad request regardless of system state | 400 | No |
| `DEADLINE_EXCEEDED` (4) | Deadline hit before completion | 504 | Only if idempotent |
| `NOT_FOUND` (5) | Entity missing | 404 | No |
| `ALREADY_EXISTS` (6) | Create conflicts with existing | 409 | No |
| `PERMISSION_DENIED` (7) | Authenticated but not allowed | 403 | No |
| `RESOURCE_EXHAUSTED` (8) | Quota or rate limit | 429 | After backoff |
| `FAILED_PRECONDITION` (9) | System not in a state to do this | 400/409 | No, fix state first |
| `UNIMPLEMENTED` (12) | Method not supported | 501 | No |
| `INTERNAL` (13) | Server bug / broken invariant | 500 | Usually no |
| `UNAVAILABLE` (14) | Transient: server down, connection lost | 503 | **Yes**, with backoff |
| `UNAUTHENTICATED` (16) | Missing or invalid credentials | 401 | No |

Interview favorites: `INVALID_ARGUMENT` vs `FAILED_PRECONDITION` (is it wrong *regardless* of state, or wrong *given the current state*?) and `UNAVAILABLE` being the canonical retryable code. For rich errors, attach structured details (`google.rpc.Status` with `BadRequest`, `RetryInfo`, and so on) in the trailers. See [request validation and error handling](/chapters/request-validation-error-handling) for the REST equivalent.

## Metadata and interceptors

**Metadata** is gRPC's name for headers: key-value pairs sent with the request, with the response header and with the trailers. Auth tokens (`authorization: Bearer ...`), tracing context (`traceparent`) and request IDs travel here. Keys ending in `-bin` carry binary values.

**Interceptors** are middleware around calls, on both client and server: authentication, logging, metrics, retries, tracing ([logging, metrics, tracing](/chapters/logging-metrics-tracing)). Writing them once means every method gets consistent behavior.

## Load balancing: the part people get wrong

HTTP/2 uses one long-lived connection with many multiplexed calls. A classic L4 load balancer (or a Kubernetes `ClusterIP` Service) balances **connections**, not **calls**. A client opens one connection, it lands on pod A, and every call from that client goes to pod A forever. Scale-out then does nothing for existing clients.

```mermaid
flowchart TB
    subgraph Bad[L4 balancing: connection pinned]
      C1[Client] ==>|one HTTP/2 connection, all calls| P1[Pod A busy]
      P2[Pod B idle]
      P3[Pod C idle]
    end
    subgraph Good[L7 or client-side balancing]
      C2[Client] -->|call 1| Q1[Pod A]
      C2 -->|call 2| Q2[Pod B]
      C2 -->|call 3| Q3[Pod C]
    end
```
*Figure: why gRPC needs call-level balancing. One connection per client concentrates all traffic on one pod.*

Solutions:

1. **Client-side load balancing**: the client resolves all backend addresses (DNS, or a registry, see [service discovery](/chapters/service-discovery)) and round-robins calls over several connections. Built into gRPC libraries (`round_robin` policy; headless Kubernetes Services return all pod IPs).
2. **L7 proxy** that understands HTTP/2 and balances per request: Envoy, Linkerd, Istio ([service mesh](/chapters/service-mesh)), or a managed load balancer with gRPC support ([load balancing](/chapters/load-balancing)).
3. **Max connection age** on servers, forcing clients to reconnect periodically so new pods get traffic. A band-aid, but widely used.

## Evolving a schema safely

Protobuf compatibility rules, which interviewers like:

- **Safe**: adding a new field with a new number; adding a new RPC; adding an enum value (old clients see it as an unknown number); removing a field *and reserving its number*.
- **Unsafe**: changing a field's number or type (some type changes are wire-compatible, such as `int32` to `int64`, but check carefully); reusing a removed number; renaming a field is wire-safe but breaks JSON mapping and generated code.
- Use `reserved` for retired numbers and names, and put the version in the package (`shop.v1`) so a breaking change can ship as `shop.v2` side by side ([API versioning](/chapters/api-versioning)).
- Lint and detect breaking changes in CI (`buf breaking`).
- Never treat enum `0` as a meaningful value; make it `..._UNSPECIFIED`, so a missing field is never silently interpreted as a real state.

## gRPC vs REST vs GraphQL

| Aspect | gRPC | REST + JSON | GraphQL |
|--------|------|-------------|---------|
| Contract | Required, `.proto`, code generated | Optional (OpenAPI) | Required, schema |
| Payload | Binary protobuf | Text JSON | Text JSON |
| Transport | HTTP/2 only | HTTP/1.1 or 2 | Usually HTTP POST |
| Streaming | Native, 4 modes | Not native (SSE/WebSocket) | Subscriptions (extra transport) |
| Browser support | Needs gRPC-Web + proxy | Native | Native |
| Caching | Hard (all POST) | HTTP caching works ([HTTP caching](/chapters/http-caching)) | Hard |
| Debuggability | Needs tooling (`grpcurl`, `grpcui`) | curl and browser | Playground tools |
| Best at | Internal, low latency, polyglot | Public APIs, simple CRUD | Flexible client queries ([GraphQL](/chapters/graphql)) |

A very common architecture: **gRPC between services, REST or GraphQL at the edge**, with an [API gateway](/chapters/api-gateway) or [backend-for-frontend](/chapters/backend-for-frontend) translating (gRPC-JSON transcoding in Envoy, or grpc-gateway).

## Real-world examples

- **Google** uses Stubby, the internal ancestor of gRPC, for essentially all service-to-service traffic; gRPC is the open-sourced successor.
- **Netflix, Square, Cisco and others** adopted gRPC for internal microservice calls. Square's work with Google contributed heavily to the project.
- **Kubernetes** ecosystem: etcd's client API, the Container Runtime Interface (CRI) and the Container Storage Interface (CSI) are gRPC services.
- **Envoy's xDS** control-plane APIs (used by Istio) are gRPC, streaming config updates to proxies.
- **OpenTelemetry's OTLP** exporter can use gRPC to ship traces and metrics to collectors.
- **Mobile apps** use gRPC (or Connect) to save bandwidth and battery with small binary payloads and one multiplexed connection.

## Trade-offs

**Wins**

- Smaller messages and faster serialization than JSON; lower CPU and bandwidth.
- Strongly typed generated clients in many languages; fewer integration bugs.
- Streaming, deadlines, cancellation and metadata built in, instead of ad-hoc per team.
- One multiplexed connection per client-server pair.

**Costs**

- Not human-readable: you need `grpcurl`, reflection or a UI to poke at it; logs and traces need decoding.
- Browsers cannot call it directly (gRPC-Web needs an Envoy or similar proxy and drops client/bidi streaming in the original protocol; the Connect protocol is a modern alternative that works from browsers).
- Load balancing and proxy support need care (see above); some CDNs and older proxies mishandle HTTP/2 trailers.
- HTTP caching does not apply; all calls are POST.
- Tooling and build step: code generation in CI, versioning of shared `.proto` repos.
- Public API consumers expect REST; forcing gRPC on external partners reduces adoption.

**Rule of thumb**: internal, latency-sensitive, polyglot, or streaming: gRPC. Public, browser-facing, cache-friendly: REST (or GraphQL).

## Common pitfalls

- **No deadline set.** A slow dependency pins threads and connections forever. Set a deadline on every call and propagate it.
- **Retrying non-idempotent calls on `DEADLINE_EXCEEDED`.** The server may have done the work. Combine retries with idempotency keys ([idempotency](/chapters/idempotency)).
- **Pinned connections behind L4 balancers** (see above), causing hot pods after a scale-out.
- **Reusing or renumbering field tags**, corrupting data between old and new versions.
- **Using zero values as meaning.** In proto3 `0`, `""` and `false` are indistinguishable from "not set" unless you use `optional`; a PATCH-like update that sets `quantity = 0` can be silently ignored. Use field masks (`google.protobuf.FieldMask`) for partial updates.
- **Giant messages.** The default maximum receive size is 4 MB in most libraries. Stream large payloads in chunks instead of raising the limit.
- **Unbounded streams without flow control awareness**, causing memory growth when the consumer is slower than the producer.
- **Leaking internal errors** in `INTERNAL` messages. Log details server-side, send a safe message.
- **Forgetting keepalives** through NATs and idle-timeout proxies; long-lived streams silently die. Configure keepalive pings, and handle `UNAVAILABLE` with reconnect and backoff.
- **Health checks.** Implement the standard `grpc.health.v1.Health` service so Kubernetes and load balancers can probe correctly ([health checks](/chapters/health-checks)).

## Interview questions

### Q: Why is gRPC faster than REST + JSON?

Three independent reasons. (1) Protobuf is a compact binary encoding with no field names on the wire and varint integers, so messages are smaller and cheaper to parse than JSON. (2) HTTP/2 multiplexes many calls over one connection and compresses headers with HPACK, avoiding per-request connection and header overhead. (3) Generated code avoids reflection-heavy parsing. Be honest that the gain matters most for chatty internal traffic and small messages; for large payloads dominated by network or database time, the difference is small.

### Q: Explain the four types of gRPC calls and give a use case for each.

Unary (one request, one response): a normal lookup or command. Server streaming: one request, many responses, such as streaming a large result set or a live price feed. Client streaming: many requests, one response, such as uploading a file in chunks or sending batched metrics. Bidirectional: both sides send independent streams, such as chat or interactive collaboration. All four use the same HTTP/2 stream mechanism.

### Q: Why can't a browser call a gRPC service directly?

Browser APIs (`fetch`, XHR) do not give JavaScript control over HTTP/2 framing and do not expose HTTP trailers, which gRPC needs for its final status. gRPC-Web is a modified protocol that moves the status into the body and needs a translating proxy (Envoy or a gRPC-Web library); it supports unary and server streaming but not true client/bidi streaming. The Connect protocol is an alternative that works over plain HTTP from browsers and is compatible with gRPC servers.

### Q: You scaled your gRPC service from 3 to 10 pods but the new pods get no traffic. Why?

HTTP/2 connections are long-lived and multiplexed, and an L4 load balancer or ClusterIP Service balances at connection level. Existing clients keep their single connection to the old pods. Fix with client-side load balancing over a headless Service (round robin over all addresses), an L7 proxy such as Envoy that balances per call, or `max_connection_age` on the server so clients reconnect and spread out.

### Q: How do deadlines differ from timeouts, and why do they matter in a call chain?

A timeout is a local duration per call; each hop restarts the clock, so a chain of 5 services with 5 s timeouts can take 25 s. A deadline is an absolute point in time shared by the whole chain; each service forwards the remaining time, so the entire request is bounded and downstream work stops when the caller has already given up. gRPC propagates deadlines automatically if you use the context/call options correctly.

### Q: How do you evolve a protobuf message without breaking clients?

Add new fields with new tag numbers, never change or reuse existing numbers or incompatible types, `reserve` removed numbers and names, keep the enum zero value as UNSPECIFIED, and ship breaking changes under a new package version (`v2`). Old readers ignore unknown fields and new readers see defaults for missing ones, so rolling deployments work in any order. Enforce with a breaking-change linter in CI.

### Q: When would you choose REST over gRPC?

For public APIs, browser clients, partner integrations, anything benefitting from HTTP caching and CDNs, and teams that value curl-level debuggability. Also when the extra build tooling and operational complexity are not justified by the traffic profile. Many systems use both: gRPC internally and REST at the edge.

### Q: Which gRPC status codes are safe to retry?

`UNAVAILABLE` is the canonical transient failure and is safe to retry with exponential backoff and jitter, provided the operation is idempotent or protected by an idempotency key. `DEADLINE_EXCEEDED` is ambiguous (the server may have completed the work) so retry only idempotent calls. `RESOURCE_EXHAUSTED` can be retried after a delay or server-provided `RetryInfo`. `INVALID_ARGUMENT`, `NOT_FOUND`, `PERMISSION_DENIED`, `UNAUTHENTICATED` should never be retried unchanged.

### Q: What happens to `int64` in Node.js with protobuf?

JavaScript numbers are doubles and lose precision above 2^53. Libraries therefore represent `int64` as strings, `Long` objects or `BigInt`. In `proto-loader` you choose with the `longs` option. Money should be in integer minor units (cents), carried as `int64`, and handled as `BigInt` or string, never as a float.

## Further reading

- gRPC documentation: "Core concepts", "Deadlines", "Status codes and their use" (grpc.io).
- Protocol Buffers documentation: "Language Guide (proto3)" and "Encoding" (protobuf.dev).
- gRPC blog and docs on load balancing ("gRPC Load Balancing").
- Buf documentation: breaking change detection and style guide.
- Connect protocol (connectrpc.com) for browser-friendly gRPC-compatible RPC.
- Google API Design Guide (cloud.google.com/apis/design), especially "Errors" and "Standard methods".

## Hands-on practice

You will define a service in a `.proto` file, implement a unary call and a server-streaming call in Node.js, and observe deadlines and status codes. This exercises the chapter's building blocks, call types and deadline propagation.

### Setup

```bash
mkdir grpc-lab && cd grpc-lab && npm init -y
npm i @grpc/grpc-js @grpc/proto-loader
```

### Steps

1. Write `price.proto` with `service Prices { rpc GetPrice(PriceRequest) returns (PriceReply); rpc Watch(PriceRequest) returns (stream PriceReply); }`, a `symbol` string request, and `price` double plus `ts` int64 in the reply.
2. Load it with `protoLoader.loadSync` and `grpc.loadPackageDefinition`, and write `server.js` implementing both methods on `127.0.0.1:50051` (insecure credentials are fine locally).
3. In `GetPrice`, return `NOT_FOUND` (`grpc.status.NOT_FOUND`) for unknown symbols instead of a fake value.
4. In `Watch`, write a new price every 500 ms until the client cancels, and clean up the timer on the `cancelled` event.
5. Write `client.js` that calls `GetPrice` with a 1 second deadline (`{ deadline: Date.now() + 1000 }`), then `Watch` and prints five messages before calling `call.cancel()`.
6. Add a server-side `setTimeout` of 2 s in `GetPrice` behind an env flag and confirm the client gets `DEADLINE_EXCEEDED`.
7. Compare: send the same payload as JSON and as protobuf (`Type.encode(...).finish().length`) and print both byte sizes.

### Done when

- [ ] Unary call returns a price for a known symbol and `NOT_FOUND` for an unknown one.
- [ ] The streaming call prints 5 updates, and the server stops its timer after cancel.
- [ ] The slow handler produces `DEADLINE_EXCEEDED` on the client.
- [ ] You can state the protobuf vs JSON size difference you measured.

### Stretch

- Add a client interceptor that attaches an `authorization` metadata entry and a server check that rejects calls without it with `UNAUTHENTICATED`.
- Add a field to the proto (new number) and confirm an old client still works.
