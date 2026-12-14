---
title: Load Balancing
slug: load-balancing
category: distributed-systems
order: 2
must: true
xp: 20
summary: Spread requests across many servers with the right algorithm, layer (L4 or L7) and health checks, without turning the balancer itself into a bottleneck.
readingMinutes: 17
exercises: []
---

## TL;DR

- A **load balancer (LB)** accepts traffic on one address and distributes it across a pool of backend servers. It gives you horizontal scale ([scale out](/chapters/horizontal-vs-vertical-scaling)), availability (dead backends are skipped) and a single place for TLS, routing and limits.
- **L4** balancers work on TCP/UDP connections (IP and port) and are fast and protocol-agnostic. **L7** balancers understand HTTP, so they can route by path, host or header, terminate TLS, retry, and balance per request.
- **Algorithms**: round robin, weighted round robin, least connections, least response time, IP hash, and **consistent hashing** when requests must stick to a node (caches, sharded data). "Power of two choices" gets near-optimal balance with little state.
- **Health checks** remove unhealthy backends: passive (observe real traffic errors) and active (probe an endpoint). See [health checks](/chapters/health-checks).
- The LB is itself a single point of failure unless it is redundant (active-passive pair with a floating IP, anycast, DNS across several LBs, or a managed cloud LB). **Sticky sessions** are a smell: prefer stateless backends.

## Why load balancers exist

One server cannot serve all your traffic, and one server dying should not mean an outage. Clients should not know how many servers exist. The load balancer provides:

1. **Distribution**: no single server is overloaded while others sit idle.
2. **Availability**: stop sending traffic to servers that fail health checks.
3. **A stable endpoint**: backends come and go (deploys, autoscaling) behind one DNS name.
4. **Offloading**: TLS termination ([HTTPS and TLS](/chapters/https-tls)), compression, connection reuse, basic DDoS absorption.
5. **Traffic control**: canary and blue/green rollouts ([canary releases](/chapters/canary-releases), [blue-green deployment](/chapters/blue-green-deployment)) are a matter of changing weights.

```mermaid
flowchart LR
    C1["Client A"] --> LB
    C2["Client B"] --> LB
    C3["Client C"] --> LB
    LB(("Load<br/>balancer")) -->|health OK| S1["Server 1"]
    LB -->|health OK| S2["Server 2"]
    LB -. "health check failed:<br/>no traffic" .-> S3["Server 3 (down)"]
```
*Figure: the balancer skips the server that fails its health check.*

## Layer 4 vs Layer 7

The "layer" refers to the OSI model layer at which the balancer makes decisions.

| | L4 (transport) | L7 (application) |
|---|---|---|
| Sees | IP addresses, ports, TCP/UDP | Full HTTP: method, path, host, headers, cookies |
| Decision unit | A connection | A request |
| Speed | Very fast, little CPU, no payload parsing | Slower per request, but still very fast in practice |
| TLS | Passes through (or terminates in some products) | Usually terminates and re-encrypts if needed |
| Routing | By address/port only | Path routing (`/api` vs `/static`), host routing, header and cookie rules, rewrites |
| Extras | Preserves client protocol, any TCP service (databases, MQTT) | Retries, rate limiting, auth, WAF, gRPC and WebSocket awareness |
| Examples | AWS NLB, HAProxy in TCP mode, IPVS, Maglev | AWS ALB, NGINX, Envoy, HAProxy in HTTP mode |

Important consequence: with **HTTP/2 or gRPC**, a client opens one long-lived connection and multiplexes thousands of requests over it. An L4 balancer balances *connections*, so one connection pins all that traffic to one backend. For gRPC you need an L7 balancer (or client-side balancing) that spreads individual requests. See [gRPC](/chapters/grpc).

```mermaid
flowchart TB
    U["Client"] --> E["Internet-facing L4 LB<br/>(TCP, millions of conns)"]
    E --> P1["L7 proxy / ingress 1"]
    E --> P2["L7 proxy / ingress 2"]
    P1 -->|"/api/*"| API["API pool"]
    P1 -->|"/static/*"| ST["Static pool"]
    P2 -->|"/api/*"| API
    P2 -->|"/ws/*"| WS["WebSocket pool"]
```
*Figure: a common layering. A fast L4 tier fans out to a fleet of L7 proxies that apply HTTP routing rules. Large companies do this at scale.*

## Balancing algorithms

### Static algorithms (ignore server state)

- **Round robin**: server 1, 2, 3, 1, 2, 3... Perfect when requests cost the same and servers are identical. Bad when requests vary wildly (one 5-second report and a hundred 5 ms calls count equally).
- **Weighted round robin**: servers get shares proportional to weights, for mixed instance sizes or for canarying (95/5).
- **IP hash / source hash**: hash the client address to pick the backend, so the same client tends to reach the same server. Simple stickiness, but uneven if many clients share an IP (NAT, proxies), and adding or removing a server reshuffles most clients. This is the problem [consistent hashing](/chapters/consistent-hashing) solves.
- **Random**: surprisingly decent at large scale and trivial to implement stateless.

### Dynamic algorithms (use live state)

- **Least connections**: send to the server with the fewest active connections. Handles uneven request durations much better, as long as connection count approximates load. Weighted variants exist.
- **Least response time** (or EWMA latency): prefer the server answering fastest. Reacts to slow nodes but can oscillate and can send *more* traffic to a server that fails fast with errors (a broken server that returns 500 instantly looks very responsive). Combine with outlier detection.
- **Power of two random choices**: pick two backends at random, send to the less loaded of the two. This needs only a tiny amount of state and gives dramatically better balance than pure random (the maximum load drops from roughly log n / log log n to log log n in the classic balls-into-bins analysis). It also avoids the herd effect where every balancer picks the same "least loaded" node at the same instant. Envoy and NGINX offer it.
- **Consistent hashing / hash on key**: route by a request attribute (user id, cache key, URL) so the same key hits the same backend. Needed for caches and sharded stateful services, and it keeps most keys in place when the pool changes. See [consistent hashing](/chapters/consistent-hashing) and [distributed caching](/chapters/distributed-caching).

A small Node.js sketch showing two of these:

```js
class RoundRobin {
  constructor(servers) { this.servers = servers; this.i = 0; }
  pick() { return this.servers[this.i++ % this.servers.length]; }
}

class LeastConnections {
  constructor(servers) { this.active = new Map(servers.map((s) => [s, 0])); }
  acquire() {
    let best = null;
    for (const [s, n] of this.active) if (best === null || n < this.active.get(best)) best = s;
    this.active.set(best, this.active.get(best) + 1);
    return best;
  }
  release(s) { this.active.set(s, this.active.get(s) - 1); }
}

class PowerOfTwo {
  constructor(servers) { this.active = new Map(servers.map((s) => [s, 0])); this.list = servers; }
  acquire() {
    const a = this.list[Math.floor(Math.random() * this.list.length)];
    const b = this.list[Math.floor(Math.random() * this.list.length)];
    const pick = this.active.get(a) <= this.active.get(b) ? a : b;
    this.active.set(pick, this.active.get(pick) + 1);
    return pick;
  }
  release(s) { this.active.set(s, this.active.get(s) - 1); }
}
```

Note that `release` must always run (in a `finally`), or the counts leak and the balancer slowly starves a server.

## Health checks and failure handling

A balancer is only as good as its knowledge of which backends are alive. Details in [health checks](/chapters/health-checks).

- **Active checks**: the LB periodically calls `GET /healthz` on each backend. Mark unhealthy after K consecutive failures, healthy again after M successes (hysteresis prevents flapping).
- **Passive checks (outlier detection)**: watch real traffic; eject a backend that returns many 5xx or times out, and retry it later.
- **Shallow vs deep checks**: a shallow check says "process is up". A deep check also touches dependencies (database). Deep checks are dangerous: if the shared database is slow, *every* backend fails its check, the LB drains the whole pool, and a partial slowdown becomes a total outage. Prefer a shallow liveness check for the LB and handle dependency failure with [graceful degradation](/chapters/graceful-degradation).
- **Connection draining**: during deploys and scale-in, stop sending *new* requests to a backend but let in-flight ones finish. Pairs with [graceful shutdown](/chapters/graceful-shutdown).
- **Retries**: an L7 LB can retry a failed idempotent request on another backend. Only retry safe or [idempotent](/chapters/idempotency) requests, cap retries with a budget, or retries amplify an overload ([timeouts, retries and circuit breakers](/chapters/timeouts-retries-circuit-breakers)).
- **Slow start**: ramp a new backend's share gradually so a cold JIT, empty cache and cold connection pool do not make it fall over ([cache stampede](/chapters/cache-stampede)).

## Sessions and stickiness

If the backend keeps session state in memory, the same user must reach the same server: **sticky sessions** (session affinity), usually via a cookie that the LB sets, or IP hash. Problems:

- Uneven load (a few heavy users pinned to one node).
- When a node dies or is drained, its users lose their sessions.
- Autoscaling does not rebalance existing sticky users.

The cleaner design is stateless backends with sessions in tokens or Redis ([session vs JWT](/chapters/session-vs-jwt)). Stickiness remains legitimate for WebSockets (a connection is inherently pinned) and for cache-affine routing where hashing on a key is a performance optimisation, not a correctness requirement.

## Making the load balancer itself highly available

If one LB fronts everything, it is the new single point of failure.

- **Active-passive pair**: two LBs share a virtual IP (VRRP/keepalived). The standby takes over the IP when the active one stops responding.
- **Active-active with DNS**: several LB IPs in DNS records; clients spread across them. DNS caching makes failover slow, so combine with health-checked DNS.
- **Anycast / ECMP**: the same IP is announced from many locations or machines; routers spread flows across them using equal-cost multipath. Large providers and CDNs ([CDN and object storage](/chapters/cdn-object-storage)) use this.
- **Managed cloud LBs** (AWS ELB family, GCP, Azure): the provider runs the redundant fleet for you, which is the default choice unless you have special needs.
- **Global load balancing**: route users to the nearest healthy region using DNS or anycast ([multi-region deployment](/chapters/multi-region-deployment)).
- **Client-side load balancing**: the client (or a sidecar, see [service mesh](/chapters/service-mesh)) holds the server list from [service discovery](/chapters/service-discovery) and picks a backend itself. It removes a network hop and a central bottleneck at the cost of putting logic in every client.

## Where the balancer sits in a modern stack

```
Internet -> DNS/anycast -> L4 LB -> L7 edge proxy / API gateway -> service
                                                    |
                          service-to-service: mesh sidecar or client-side LB
```

The [API gateway](/chapters/api-gateway) is an L7 balancer with extra jobs (auth, rate limiting, request shaping). In Kubernetes, a `Service` gives basic L4 balancing across pods (via kube-proxy), and an Ingress controller gives L7 routing ([Kubernetes basics](/chapters/kubernetes-basics)).

## Real-world examples

- **AWS**: the Application Load Balancer does L7 path/host routing with target-group health checks; the Network Load Balancer does L4 with static IPs and very high throughput. Both remove unhealthy targets automatically and support connection draining ("deregistration delay").
- **Google Maglev**: Google's software L4 balancer uses a consistent-hashing variant so that all packets of a connection reach the same backend even when different Maglev machines handle them, and few connections move when the pool changes.
- **NGINX and HAProxy**: the classic self-hosted L7 balancers. HAProxy and NGINX both support least connections, weighted, hash-based and (in recent versions) random-two-choices style methods.
- **Envoy**: used by Istio and many service meshes, it provides L7 balancing with outlier detection, retries with budgets, locality-aware balancing and least-request balancing.
- **Cloudflare and other CDNs**: anycast routes each user to a nearby edge, and load balancing products route between origin pools with health monitoring and failover.

## Trade-offs

- **L4 vs L7**: L4 is cheaper and faster and handles any protocol, but cannot route on HTTP content or balance multiplexed requests. L7 is flexible but costs CPU and must understand the protocol.
- **Simple vs adaptive algorithms**: round robin is predictable but ignores load; least connections and latency-aware methods adapt but need state, can herd, and can be fooled by fast failures.
- **Hashing vs balance**: hashing gives cache affinity and stickiness, but hot keys create imbalance ([hot keys](/chapters/hot-keys)). You trade even load for locality.
- **Centralised vs client-side**: a central LB is easy to reason about but adds a hop and a failure domain; client-side removes both but spreads complexity into every client and language.
- **Deep vs shallow health checks**: deep checks find real problems but risk correlated whole-fleet eviction.
- **Retries**: improve success rate on transient errors but can multiply load during incidents.

## Common pitfalls

1. **Treating the LB as infinitely reliable**: a single unmanaged LB is a SPOF.
2. **Health check that depends on a shared dependency**: one slow database empties the entire pool.
3. **Balancing gRPC/HTTP2 with an L4 LB**: all traffic from a client lands on one backend.
4. **Sticky sessions as a crutch**: hides statefulness, breaks on scale-in and failure.
5. **Ignoring connection draining**: deploys that kill in-flight requests produce a burst of 502s.
6. **Mismatched timeouts**: if the LB idle timeout is shorter than the backend keep-alive timeout (or vice versa), connections get reset mid-request. Keep the backend's keep-alive longer than the LB's idle timeout.
7. **Losing the client IP**: behind an LB, the TCP peer is the balancer. Use `X-Forwarded-For` or PROXY protocol, and only trust it from your own LB, or users can spoof their IP and defeat [rate limiting](/chapters/rate-limiting).
8. **Retry storms**: unbounded retries from the LB plus clients plus services multiply traffic by a factor each.
9. **Cold backends**: sending full traffic to a freshly started instance. Use slow start.

## Interview questions

**1. What does a load balancer do and why do you need one?**
It distributes requests over a pool of servers, removes failed servers, and provides one stable address. It gives horizontal scalability and availability, and centralises TLS termination and routing.

**2. L4 vs L7 load balancing?**
L4 decides per TCP/UDP connection using IP and port: fast, generic. L7 parses HTTP and decides per request using path, host, headers: flexible (routing, retries, auth) but heavier. Use L4 for raw throughput or non-HTTP protocols, L7 for microservice routing and HTTP/2 or gRPC request-level balancing.

**3. Compare round robin, least connections and consistent hashing.**
Round robin is stateless and fair for uniform requests. Least connections adapts to uneven durations. Consistent hashing keys on a request attribute for affinity, and keeps most mappings stable when servers change, at the cost of possible hot spots.

**4. Why is least connections better than round robin for long-lived or variable requests?**
Round robin counts requests, not work in progress. If some requests take 100x longer, round robin piles slow work on unlucky servers. Least connections sees the pile-up and routes around it.

**5. What is the "power of two choices"?**
Sample two random servers, send to the less loaded. It needs little global state and reduces the maximum load dramatically compared with pure random, and avoids many balancers herding to one "least loaded" server simultaneously.

**6. How do health checks work, and what can go wrong?**
Active probes and passive outlier detection mark backends unhealthy after consecutive failures. Risks: flapping (fix with thresholds), deep checks that fail everywhere when a shared dependency is slow, and checks that say healthy while real requests fail.

**7. How do you make the load balancer highly available?**
Run several: an active-passive pair sharing a virtual IP, DNS or anycast across multiple LBs, or a managed cloud LB. Also spread across availability zones.

**8. How do you handle user sessions behind a load balancer?**
Prefer stateless servers with tokens or a shared session store. Sticky sessions via cookie work, but they unbalance load and lose sessions when a node dies.

**9. How does a rolling deploy avoid dropping requests?**
Mark the instance as draining (no new requests), wait for in-flight requests to finish up to a timeout, then stop it; bring up new instances and wait for them to pass health checks before sending traffic. See [graceful shutdown](/chapters/graceful-shutdown).

**10. How would you balance WebSocket connections?**
They are long-lived, so connection counts drift as instances scale. Use least connections, set a maximum connection age to force periodic reconnects so new nodes get a share, and use a pub/sub backplane so messages reach the right node. See [WebSockets](/chapters/websockets-real-time).

## Further reading

- NGINX, HAProxy and Envoy documentation on load balancing algorithms and health checking.
- *Maglev: A Fast and Reliable Software Network Load Balancer* (Google, NSDI 2016).
- Michael Mitzenmacher, *The Power of Two Choices in Randomized Load Balancing*.
- Google SRE Book, chapters "Load Balancing in the Datacenter" and "Addressing Cascading Failures".
- Related chapters: [horizontal vs vertical scaling](/chapters/horizontal-vs-vertical-scaling), [consistent hashing](/chapters/consistent-hashing), [health checks](/chapters/health-checks), [API gateway](/chapters/api-gateway).

## Hands-on practice

You will write a reverse proxy with `node:http` that supports round-robin and least-connections, put it in front of three backends of different speeds, and compare behavior under load. This exercises why algorithm choice matters once backends are not identical.

### Setup

- Node.js 24, no dependencies. Files: `backend.js`, `lb.js`, `load.js`.
- Backends: `PORT=6001 DELAY=20`, `PORT=6002 DELAY=20`, `PORT=6003 DELAY=300` (each waits `DELAY` ms before answering with its port).

### Steps

1. In `lb.js` keep an array of targets with `{ port, active: 0, healthy: true }`.
2. Implement `pickRoundRobin()` and `pickLeastConnections()`, and select with the env var `ALGO`.
3. Proxy each request with `fetch`, incrementing `active` before and decrementing in a `finally` block. Return the backend's body plus an `x-backend` header.
4. Add health checking: probe `/health` every second and skip unhealthy targets; return `503` if none are healthy.
5. In `load.js` send 300 requests at concurrency 30 and count responses per backend plus total time and p95 latency.
6. Run under both algorithms, then kill backend 6001 mid-run and note what the client sees.

### Done when

- [ ] Round-robin sends an almost equal number of requests to all three backends, including the slow one.
- [ ] Least-connections sends clearly fewer requests to the slow backend and has a lower p95.
- [ ] A killed backend is removed from rotation within about a second, with only a few failed requests.
- [ ] You can explain from your numbers when round-robin is good enough.

### Stretch

- Add weighted round-robin and sticky routing by hashing a `user` header (see [consistent hashing](/chapters/consistent-hashing)).
- Retry once on a different backend for `GET` requests that fail.
