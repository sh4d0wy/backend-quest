---
title: Service Mesh
slug: service-mesh
category: backend-architecture
order: 6
must: false
xp: 10
summary: A dedicated infrastructure layer of sidecar proxies, managed by a control plane, that handles service-to-service traffic, security and observability without changing application code.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **service mesh** moves service-to-service networking concerns (load balancing, retries, timeouts, mutual TLS, traffic shifting, metrics, tracing) out of application code and into a **proxy deployed next to every service instance**. The proxies form the **data plane**; a **control plane** configures them.
- The mesh gives every service the same behaviour regardless of language or framework, enforced and changed centrally, without redeploying services.
- Main products: **Istio** (Envoy sidecars, istiod control plane), **Linkerd** (Rust micro-proxy), **Consul Connect**, **Cilium** service mesh (eBPF) and Istio **ambient mode** (sidecar-less, per-node ztunnel plus optional waypoint proxies).
- It is not free: extra latency per hop, CPU and memory per sidecar, a complex control plane and a steep operational learning curve. For a handful of services a library plus Kubernetes primitives is usually enough.
- Mesh vs API gateway: the gateway handles **north-south** (external client to cluster) traffic; the mesh handles **east-west** (service to service) traffic.

## The problem a mesh solves

With dozens of microservices, every service needs the same network resilience and security features: timeouts, retries with backoff, [circuit breakers](/chapters/timeouts-retries-circuit-breakers), load balancing, [service discovery](/chapters/service-discovery), TLS between services, [metrics and tracing](/chapters/logging-metrics-tracing). The first generation solved this with **libraries** (Netflix Hystrix, Ribbon, Eureka client; Finagle at Twitter). That has costs:

- One implementation per language, so polyglot teams get uneven behaviour.
- Upgrading a library means rebuilding and redeploying every service.
- Developers must configure it correctly in every service; mistakes lead to missing timeouts and retry storms.

A mesh applies the "do it outside the app" idea: the app makes a plain call to `http://payments`, and a proxy next to it does the rest.

## Architecture: data plane and control plane

```mermaid
flowchart TB
    subgraph CP["Control plane (e.g. istiod)"]
        CFG["Config + policy API"]
        CA["Certificate authority"]
        DISC["Service discovery feed"]
    end
    subgraph PodA["Pod: orders"]
        A["orders app"] <--> PA["sidecar proxy (Envoy)"]
    end
    subgraph PodB["Pod: payments"]
        B["payments app"] <--> PB["sidecar proxy (Envoy)"]
    end
    PA == "mTLS, retries, LB, metrics" ==> PB
    CP -. "xDS config push, certs" .-> PA
    CP -. "xDS config push, certs" .-> PB
    PA -. "telemetry" .-> OBS["Prometheus / tracing backend"]
    PB -. "telemetry" .-> OBS
```
*The application talks to its local proxy; proxies talk to each other over mTLS. The control plane never sits in the request path.*

- **Data plane**: the proxies that actually carry traffic. Envoy is the dominant one. All inbound and outbound traffic of the pod is transparently redirected to the sidecar (iptables rules set by an init container or CNI plugin), so the app needs no code change.
- **Control plane**: computes configuration from high-level policy (YAML custom resources) and pushes it to proxies over the **xDS** APIs (LDS listeners, RDS routes, CDS clusters, EDS endpoints). It also acts as a certificate authority that issues short-lived workload certificates (SPIFFE identities like `spiffe://cluster.local/ns/shop/sa/orders`).

Because the control plane is out of the request path, if it goes down existing proxies keep working with their last config; only changes stop propagating.

## What a mesh gives you

1. **Traffic management.** Weighted routing (90/10 for [canary releases](/chapters/canary-releases)), header-based routing, mirroring (shadow traffic), timeouts, retries, fault injection (delay or abort for chaos tests), and [circuit breaking](/chapters/timeouts-retries-circuit-breakers) via connection limits and outlier detection.
2. **Security.** Automatic **mutual TLS** between services with identity from certificates; authorisation policies such as "only `orders` may call `POST /charge` on `payments`". This gives zero-trust style service-level authentication without code (see [HTTPS and TLS](/chapters/https-tls)).
3. **Observability.** Uniform golden-signal metrics (request rate, errors, latency percentiles) per service and route, access logs, and trace span generation. Note: tracing still needs the application to **propagate trace headers**; the proxy cannot infer which inbound request caused which outbound request.
4. **Resilience for any language.** Same timeout and retry behaviour for Node, Go and Java services.

### Example: canary and retry policy in Istio

```yaml
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: { name: payments }
spec:
  hosts: [payments]
  http:
    - route:
        - destination: { host: payments, subset: v1 }
          weight: 90
        - destination: { host: payments, subset: v2 }
          weight: 10
      timeout: 2s
      retries:
        attempts: 2
        perTryTimeout: 500ms
        retryOn: connect-failure,refused-stream,503
---
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata: { name: payments }
spec:
  host: payments
  subsets:
    - { name: v1, labels: { version: v1 } }
    - { name: v2, labels: { version: v2 } }
  trafficPolicy:
    outlierDetection:
      consecutive5xxErrors: 5
      interval: 10s
      baseEjectionTime: 30s
```

A request lifecycle through the mesh:

```mermaid
sequenceDiagram
    autonumber
    participant O as orders app
    participant OP as orders sidecar
    participant PP as payments sidecar
    participant P as payments app
    O->>OP: GET http://payments/charge (plain HTTP, localhost redirect)
    Note over OP: route lookup, pick endpoint, apply timeout/retry policy
    OP->>PP: mTLS connection with workload certificates
    Note over PP: verify peer identity, check AuthorizationPolicy
    PP->>P: plain HTTP to localhost
    P-->>PP: 200
    PP-->>OP: 200 (+ metrics recorded on both sides)
    OP-->>O: 200
```

## What the app still has to do

A mesh does not remove all resilience work from developers:

- **Idempotency.** Mesh retries re-send requests; non-idempotent operations need [idempotency keys](/chapters/idempotency) or retries disabled for them.
- **Retry budgets.** Retries at the app and at the mesh multiply (3 x 3 = 9 attempts per call). Pick one layer or limit them.
- **Trace header propagation** (`traceparent`, `x-request-id`).
- **Business-level fallbacks**: the mesh knows a call failed, not what a sensible degraded answer is ([graceful degradation](/chapters/graceful-degradation)).
- **Mesh timeouts must be consistent** with app timeouts: deadline of the caller must exceed the sum of downstream attempts.

## Sidecar vs sidecar-less models

| Model | How it works | Pros | Cons |
|---|---|---|---|
| **Sidecar** (classic Istio, Linkerd) | One proxy container per pod | Strong isolation per workload, mature | Resource overhead per pod, extra latency, pod restarts to upgrade, init ordering problems |
| **Ambient** (Istio) | Per-node ztunnel for L4 mTLS plus optional per-namespace waypoint proxy for L7 | Less overhead, no pod restarts, incremental adoption | Newer, shared proxies are a larger blast radius |
| **eBPF / kernel** (Cilium) | L3/L4 handled in kernel, L7 in per-node Envoy | Low overhead | Kernel version requirements, L7 features still need a proxy |
| **Proxyless** (gRPC xDS) | Library talks to the control plane directly | No proxy hop | Back to per-language library support |

## Mesh vs API gateway vs Kubernetes Service

- **Kubernetes Service** gives connection-level (L4) load balancing and DNS discovery. A mesh adds L7 awareness, per-request balancing, retries, mTLS and telemetry.
- **API gateway** ([details](/chapters/api-gateway)) faces external clients: authentication of end users, rate limiting by API key, request transformation. A mesh faces internal traffic. Many meshes ship an **ingress gateway** (Envoy at the edge) that blurs the line, but the intent differs.
- They stack: client -> API gateway -> mesh ingress -> services with sidecars.

## Real-world examples

- **Lyft** created Envoy to solve exactly the polyglot-networking problem and open-sourced it in 2016; Envoy is now the data plane of most meshes.
- **Istio** (Google, IBM, Lyft) is widely used for mTLS and traffic shifting at large enterprises.
- **Linkerd** (Buoyant, originally from Twitter's Finagle experience) is known for a small footprint and simplicity; it is a CNCF graduated project.
- **Airbnb, eBay and others** run Istio or custom Envoy-based meshes; some large companies (Uber, Google) built internal equivalents long before the term existed.
- Several teams have publicly **rolled back** from a mesh because of cost versus value, an honest reminder that a mesh needs a clear payoff.

## Trade-offs

| Benefit | Cost |
|---|---|
| Uniform policy across languages, changed without redeploy | Added latency (typically sub-millisecond to a few ms per hop, two proxies per call) |
| mTLS and identity by default | CPU/memory per sidecar, which adds up across thousands of pods |
| Rich telemetry for free | Large volume of metrics and cardinality to store |
| Traffic shifting for canaries and testing | Complex failure modes: misconfigured policy can black-hole traffic |
| Decouples platform concerns from app code | New abstraction to learn, debug and upgrade; a platform team is needed |

Adopt a mesh when you have many services, polyglot stacks, a compliance need for mTLS everywhere, or need fine-grained traffic control, and when a platform team exists to run it. Skip it for a few services, or when a library and the cluster's own features are enough.

## Common pitfalls

- **Adopting too early**: the mesh becomes the biggest operational risk in a ten-service system.
- **Retry amplification** from stacking mesh retries on app retries; always set a retry budget.
- **Startup races**: the app container starts and makes calls before the sidecar is ready, or the sidecar exits before the app drains (use the mesh's hold-until-proxy-ready and drain settings).
- **Assuming tracing works automatically** without header propagation.
- **Wrong protocol detection**: proxies treat unknown TCP differently from HTTP; name ports properly (`http-`, `grpc-`) so L7 features apply.
- **mTLS rollout breaking plaintext clients**: use permissive mode first, then strict.
- **Debugging blind spots**: a failed call may be the app, the sidecar, the policy or the network. Learn proxy access logs and admin interfaces (`istioctl proxy-config`).
- **Treating the mesh as security complete**: it authenticates workloads, but it does not fix application authorisation or injection bugs.

## Interview questions

### Q: What is a service mesh and what problem does it solve?

An infrastructure layer made of proxies deployed beside each service (data plane) and a control plane that configures them. It handles service-to-service communication concerns (load balancing, retries, timeouts, mTLS, routing, telemetry) uniformly across languages and without app code changes, replacing per-language resilience libraries.

### Q: Explain data plane vs control plane.

The data plane is the set of proxies handling every request. The control plane watches the platform (service discovery, policy resources), turns them into proxy configuration and pushes it via xDS, and issues certificates. It is not in the request path, so a control plane outage does not stop existing traffic; it only freezes config changes and certificate rotation eventually fails.

### Q: How does a sidecar intercept traffic without code changes?

Iptables (or eBPF) redirect rules in the pod network namespace, installed by an init container or CNI plugin, send all inbound and outbound TCP traffic through the proxy's ports. The app thinks it connects directly to the destination; the proxy recovers the original destination from the socket.

### Q: How does a mesh implement mTLS?

The control plane's CA issues each workload a short-lived certificate encoding its identity (SPIFFE ID derived from the service account). Sidecars perform TLS handshakes with each other presenting those certificates, verify the peer, and rotate certificates automatically. Authorisation policies then use the verified identity.

### Q: Mesh vs API gateway?

A gateway handles north-south traffic from outside clients: end-user authentication, API keys, rate limits, request transformation, public routing. A mesh handles east-west traffic between internal services: mTLS, retries, balancing, telemetry. Use both.

### Q: What downsides would make you reject a mesh?

Resource and latency overhead per hop, operational complexity of the control plane and upgrades, difficult debugging, and a skills burden. For few services or a monolith, Kubernetes Services plus a resilience library are simpler.

### Q: How can a mesh cause an outage?

Misconfigured routes or policies (e.g. a VirtualService sending 100% to a nonexistent subset, strict mTLS before all clients are enrolled), retry storms, a bad control-plane push to all proxies, sidecar resource limits causing throttling, or certificate expiry when the control plane is down too long. Mitigate with staged rollouts of config, validation in CI, canarying mesh upgrades and alerting on certificate lifetimes.

### Q: Why is idempotency still your problem when the mesh retries?

The proxy cannot know whether a POST is safe to repeat. It retries on connection failures, which are usually safe, but a retry on a timeout may duplicate a charge. Restrict retries to idempotent routes or conditions, and use idempotency keys in the application.

### Q: What is ambient mode and why does it exist?

Istio's sidecar-less architecture: a node-level ztunnel provides mTLS and L4 policy to all pods on the node, and optional waypoint proxies provide L7 features per namespace or service. It reduces per-pod overhead and avoids sidecar injection and restart problems, at the cost of shared proxies and newer maturity.

## Further reading

- Istio documentation: architecture, traffic management, security, ambient mode.
- Linkerd documentation and Buoyant's "The Service Mesh: What Every Software Engineer Needs to Know about the World's Most Over-Hyped Technology".
- Envoy proxy documentation: xDS protocol, outlier detection, retry policies.
- William Morgan, "What's a service mesh? And why do I need one?" (2017).
- Matt Klein, "Service mesh data plane vs. control plane" (2017).
- SPIFFE/SPIRE specifications for workload identity.

## Hands-on practice

See what a sidecar proxy gives you without touching app code. Run two services with an Envoy sidecar in front of the server and observe retries, timeouts and metrics configured entirely outside the application.

### Setup

```bash
mkdir mesh-lab && cd mesh-lab && node --version   # Node.js 24
touch app.js envoy.yaml
docker pull envoyproxy/envoy:v1.32-latest
```

### Steps

1. `app.js`: a `node:http` server on 8081 whose `/` fails with 503 for roughly 50% of requests and sometimes sleeps 2 seconds. Run it with `node app.js`.
2. In `envoy.yaml`, define a listener on 8080 and a cluster pointing at `host.docker.internal:8081` (use `--network host` on Linux and `127.0.0.1` as the address). Start from Envoy's minimal static config for `http_connection_manager` with a route to the cluster.
3. Run it: `docker run --rm --network host -v $PWD/envoy.yaml:/etc/envoy/envoy.yaml envoyproxy/envoy:v1.32-latest`.
4. Call through the proxy (`curl -s -o /dev/null -w '%{http_code}\n' localhost:8080` in a loop of 20) and count the 503s. Add an admin listener on 9901 and read `/stats`.
5. Add to the route: `retry_policy: { retry_on: "5xx", num_retries: 3 }` and a `timeout: 1s`. Reload and repeat the loop. The user-visible error rate should drop.
6. Add `outlier_detection` on the cluster and run several app instances on different ports to see ejection in `/stats`.
7. Write down what you got without changing `app.js` and what the app still must do itself (idempotency of retried calls, deadlines propagation).

### Done when

- [ ] The error rate through the proxy is visibly lower than the direct rate.
- [ ] The slow response is cut by the route timeout (a 504 from Envoy).
- [ ] `/stats` shows retry and upstream counters changing.
- [ ] Your note explains why retrying a non-idempotent POST via the mesh is dangerous.

### Stretch

- Add a second route that mirrors 10% of traffic to a second instance (shadowing) and watch the counts.
