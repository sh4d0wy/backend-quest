---
title: Service Discovery
slug: service-discovery
category: backend-architecture
order: 5
must: true
xp: 20
summary: How services find the current network locations of other services when instances come and go, via a registry plus client-side, server-side or DNS-based lookup.
readingMinutes: 18
exercises: []
---

## TL;DR

- In a dynamic environment (autoscaling, rolling deploys, crashes, containers with random IPs) the network address of a service instance changes constantly. **Service discovery** is the mechanism that lets a caller turn a stable *service name* (`payments`) into a current list of healthy *addresses* (`10.0.3.17:8080, 10.0.4.2:8080`).
- Two ingredients: a **service registry** (the database of live instances) and a **lookup/routing mechanism**. Registration can be **self-registration** (the instance registers itself) or **third-party registration** (the platform does it). Lookup can be **client-side** (the caller queries the registry and load-balances) or **server-side** (a load balancer/proxy does it).
- In Kubernetes you mostly get this for free: a `Service` gives a stable virtual IP and a DNS name; kube-proxy or the CNI load-balances to healthy Pod endpoints. Outside Kubernetes the usual tools are **Consul**, **Eureka**, **etcd/ZooKeeper-based** registries and **cloud DNS** (AWS Cloud Map).
- Discovery is only as good as its **health checking**. A registry full of dead instances is worse than none: stale entries cause failed calls, so combine TTL/heartbeats, active health checks, client retries and [circuit breakers](/chapters/timeouts-retries-circuit-breakers).
- DNS-based discovery is simple and universal but has caching (TTL) and granularity limits; dedicated registries offer faster convergence, metadata and richer health semantics at the cost of an extra system to run.

## The problem

In the old world a service lived on a known host: `billing.internal:8080` went into a config file. That breaks when:

- Instances are **ephemeral**: containers and VMs are created and destroyed by autoscalers and deploys, with a new IP each time.
- Instance count **changes**: you scale from 3 to 30 pods for a traffic spike.
- Instances **fail**: a node dies and the address is now a black hole.
- Environments differ (dev, staging, prod, multiple regions) and each has different addresses.

Hard-coding addresses, or maintaining them by hand in a load balancer's config, does not survive this. We need a **dynamic, automatically updated name-to-instances mapping**.

## Core concepts

- **Service registry**: a highly available store of `service name -> [instance address, port, metadata, health]`. Examples: Consul catalog, Eureka server, etcd, ZooKeeper, Kubernetes API server (Endpoints/EndpointSlices).
- **Registration**: adding an instance on startup and removing it on shutdown or failure.
- **Lookup**: resolving a name to one instance (or all) when making a call.
- **Health checking**: deciding which registered instances can receive traffic.
- **Metadata**: version, zone/region, weight, tags (e.g. `canary`), used for smart routing.

```mermaid
flowchart LR
    subgraph Instances
        P1["payments #1"]
        P2["payments #2"]
        P3["payments #3"]
    end
    P1 -- "register + heartbeat" --> R[("Service registry")]
    P2 -- "register + heartbeat" --> R
    P3 -- "register + heartbeat" --> R
    O["orders service (caller)"] -- "lookup 'payments'" --> R
    R -- "healthy instances" --> O
    O -- "call chosen instance" --> P2
```
*The basic loop: instances register and heartbeat, callers look up and call.*

## Registration patterns

### Self-registration

The instance registers itself at startup, sends periodic heartbeats, and deregisters on graceful shutdown. Netflix Eureka clients and many Consul setups work this way.

- Pros: simple, no extra moving parts, instance knows its own metadata.
- Cons: every service needs registry client code in every language; a crashed process cannot deregister (so the registry must expire it by TTL); the service is coupled to the registry.

### Third-party registration

A separate **registrar** (or the platform) watches for instances starting and stopping and updates the registry. Kubernetes does this: the control plane notices Pods becoming Ready and updates EndpointSlices; services contain no registration code. Registrator for Docker + Consul, and Consul's Kubernetes sync, are other examples.

- Pros: services stay unaware of discovery; one language-agnostic mechanism.
- Cons: the registrar is another component that must be highly available.

## Lookup patterns

### Client-side discovery

The caller queries the registry, gets the list of instances and picks one itself (round robin, least connections, zone-aware).

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller (orders)
    participant R as Registry
    participant S as payments instance
    C->>R: GET instances of "payments"
    R-->>C: [10.0.3.17, 10.0.4.2, 10.0.5.9]
    Note over C: cache list, pick one (round robin)
    C->>S: POST /charge
    S-->>C: 200
    R-->>C: watch/push update: 10.0.4.2 removed
```

- Pros: no extra network hop; the client can do smart balancing (locality, weights, retries on a different instance).
- Cons: every client needs discovery + balancing logic per language/framework; clients are coupled to the registry's API; harder to upgrade centrally. Netflix **Eureka + Ribbon** (later Spring Cloud LoadBalancer) is the classic example, as is gRPC's client-side load balancing with a resolver.

### Server-side discovery

The caller sends requests to a stable address (a load balancer, router or proxy); that component queries the registry and forwards to a healthy instance.

```mermaid
flowchart LR
    C["Caller"] --> LB["Load balancer / proxy (stable address)"]
    LB -- "queries / watches" --> R[("Registry")]
    LB --> S1["instance 1"]
    LB --> S2["instance 2"]
    LB --> S3["instance 3"]
```

- Pros: clients stay simple, one place to implement balancing, health checks and TLS.
- Cons: an extra hop, and the load balancer must itself be highly available and scalable. AWS ELB/ALB with target groups, Kubernetes Services, and NGINX/Envoy fed by Consul are examples. See [load balancing](/chapters/load-balancing).

### The sidecar / mesh variant

A proxy runs next to each instance and handles discovery and balancing on behalf of the app (the app calls `localhost`). This is client-side discovery without per-language libraries. See [service mesh](/chapters/service-mesh).

## DNS-based discovery

The simplest form: the name resolves to the IPs of healthy instances.

- **A/AAAA records** return multiple IPs; clients usually pick the first or rotate (DNS round robin).
- **SRV records** also return port, priority and weight, which is closer to real service discovery. Consul and Kubernetes headless Services expose SRV/A records per instance.
- Caveats: **TTL and caching.** Resolvers, OS caches, and some runtimes (long-lived connections, JVM caching historically) hold records past their TTL, so removed instances keep getting traffic. Short TTLs increase DNS load. Many clients resolve once and reuse a connection forever, so a changed record is never seen. DNS also returns only addresses, with no rich health semantics unless the DNS server filters on health itself (Route 53 health checks, Consul DNS).

In Node.js, remember `dns.lookup` uses the OS resolver and the libuv thread pool and honours `/etc/hosts`, while `dns.resolve*` queries the DNS server directly and returns TTLs. HTTP keep-alive agents hold connections to the instance resolved earlier, so rolling out new instances needs connection recycling.

## Health checking and failure detection

A registry is only useful if it removes dead instances quickly and does not remove healthy ones.

| Mechanism | How it works | Notes |
|---|---|---|
| **Heartbeat / TTL** | Instance renews a lease every N seconds; no renewal means removal | Eureka: 30 s renewal, 90 s expiry by default. Detects crashes but not "alive but broken". |
| **Active probe** | Registry or load balancer calls `/health` | Consul checks, ALB target group checks. Can verify dependencies, but beware cascading failures if a shared dependency fails and every instance reports unhealthy. |
| **Passive / outlier detection** | Observe real traffic failures and eject outliers | Envoy outlier detection; works with no probe endpoint. |
| **Readiness vs liveness** | Kubernetes separates "restart me" from "do not send traffic yet" | Only Ready Pods appear in endpoints. See [health checks](/chapters/health-checks). |

Design rules: register only after the app is ready (warm caches, DB connections); deregister **first** on shutdown, then drain in-flight requests ([graceful shutdown](/chapters/graceful-shutdown)); never rely on discovery alone; clients still need timeouts, retries on another instance and circuit breakers because the registry's view is always slightly stale.

### Self-preservation and the CAP angle

Eureka chose availability: when many instances stop heartbeating at once (likely a network partition rather than mass death) it enters **self-preservation mode** and stops evicting, preferring stale entries to an empty registry. Consul and etcd use Raft consensus for the catalog/KV (see [leader election and consensus](/chapters/leader-election-consensus)), favouring consistency, and use gossip (Serf) for failure detection. This is a concrete [CAP theorem](/chapters/cap-theorem) trade-off: is it better to route to a possibly dead instance, or to have no answer? For discovery, most designs choose availability and eventually consistent data plus client-side resilience.

## Kubernetes in practice

```mermaid
flowchart TD
    D["Deployment: payments (3 replicas)"] --> P1["Pod 10.1.0.5 (Ready)"]
    D --> P2["Pod 10.1.1.7 (Ready)"]
    D --> P3["Pod 10.1.2.3 (NotReady)"]
    SVC["Service payments ClusterIP 10.96.0.20"] -. "selector app=payments" .-> EP["EndpointSlice: only Ready Pods"]
    EP --- P1
    EP --- P2
    DNS["CoreDNS: payments.shop.svc.cluster.local -> 10.96.0.20"] --> SVC
    Caller["orders Pod"] -- "http://payments" --> DNS
```

- A **Service** of type ClusterIP has a stable virtual IP and a DNS name (`<svc>.<namespace>.svc.cluster.local`). CoreDNS provides the name; kube-proxy (iptables/IPVS) or an eBPF dataplane load-balances connections to ready endpoints. This is server-side discovery implemented in the node's dataplane.
- A **headless Service** (`clusterIP: None`) returns the Pod IPs directly in DNS: client-side discovery, used by StatefulSets (e.g. `kafka-0.kafka`) and gRPC clients that balance themselves.
- Because kube-proxy balances **connections**, not requests, a single long-lived HTTP/2 or gRPC connection pins all traffic to one Pod. Fix with client-side balancing over a headless Service or an L7 proxy/mesh.
- See [Kubernetes basics](/chapters/kubernetes-basics).

## Node.js client-side example

A minimal registry-backed resolver with caching, round robin and failover:

```js
// Minimal client-side discovery: cache the instance list, refresh on an interval,
// rotate across instances, and eject an instance briefly after a failure.
class ServiceResolver {
  constructor(name, fetchInstances, { refreshMs = 10_000, ejectMs = 5_000 } = {}) {
    this.name = name;
    this.fetchInstances = fetchInstances; // async (name) => [{ host, port }]
    this.ejectMs = ejectMs;
    this.instances = [];
    this.ejectedUntil = new Map(); // "host:port" -> timestamp
    this.i = 0;
    this.timer = setInterval(() => this.refresh().catch(() => {}), refreshMs);
    this.timer.unref(); // do not keep the process alive
  }
  async refresh() {
    this.instances = await this.fetchInstances(this.name); // on registry failure keep the old list
  }
  pick() {
    const now = Date.now();
    const live = this.instances.filter((x) => (this.ejectedUntil.get(`${x.host}:${x.port}`) ?? 0) <= now);
    const pool = live.length ? live : this.instances; // if all are ejected, try anyway
    if (!pool.length) throw new Error(`no instances of ${this.name}`);
    return pool[this.i++ % pool.length];
  }
  eject(inst) {
    this.ejectedUntil.set(`${inst.host}:${inst.port}`, Date.now() + this.ejectMs);
  }
}

async function call(resolver, path, attempts = 2) {
  let lastErr;
  for (let n = 0; n < attempts; n++) {
    const inst = resolver.pick();
    try {
      const res = await fetch(`http://${inst.host}:${inst.port}${path}`, { signal: AbortSignal.timeout(1000) });
      if (res.status >= 500) throw new Error(`status ${res.status}`);
      return res;
    } catch (err) {
      resolver.eject(inst); // passive failure detection
      lastErr = err;
    }
  }
  throw lastErr;
}
```

Note the two key properties: if the registry is unreachable, callers **keep using their last known list** (the registry must not be a hard runtime dependency), and failures are handled by ejecting and retrying elsewhere. Retries should only apply to idempotent calls (see [idempotency](/chapters/idempotency)).

## Tools compared

| Tool | Model | Consistency | Notes |
|---|---|---|---|
| **Kubernetes Services/DNS** | Server-side (+ headless client-side) | etcd-backed API, eventually consistent endpoints | Default if you are on K8s |
| **Consul** (HashiCorp) | Registry + DNS + HTTP API, health checks, KV, optional mesh | Raft (CP) for catalog, gossip for membership | Multi-datacenter, works on VMs and K8s |
| **Eureka** (Netflix) | Client-side, self-registration | AP, peer replication, self-preservation | Spring Cloud ecosystem; in maintenance mode |
| **etcd / ZooKeeper** | General coordination stores used to build registries (ephemeral nodes/leases) | CP | Low-level; you build semantics on top |
| **AWS Cloud Map / ALB** | Managed registry; ALB target groups | Managed | Good for ECS/EC2 |
| **Mesh control plane** (Istio, Linkerd) | Sidecar, pushes endpoints via xDS | Eventually consistent | Discovery bundled with policy; see [service mesh](/chapters/service-mesh) |

## Real-world examples

- **Netflix** ran Eureka for AWS-based instance discovery with Ribbon for client-side load balancing across thousands of instances, and designed Eureka for availability over consistency because AWS zones can partition.
- **Kubernetes** at nearly every cloud-native company: Services, CoreDNS, EndpointSlices, which replaced Endpoints objects to scale to thousands of Pods per Service.
- **HashiCorp Consul** at companies with mixed VMs and containers, using service definitions with health checks and `consul-template` or Envoy for routing.
- **Envoy's xDS APIs** (EDS for endpoints) are the lingua franca for control planes feeding discovery data to proxies in Istio, Consul Connect and AWS App Mesh.
- **Airbnb's SmartStack** (Nerve + Synapse with ZooKeeper and HAProxy) was an early influential sidecar-based discovery design.

## Trade-offs

| Choice | Pros | Cons |
|---|---|---|
| Client-side | No extra hop; smart routing | Library per language; client upgrades are hard |
| Server-side | Simple clients; central control | Extra hop; LB must be HA and scale |
| Sidecar/mesh | Language agnostic, rich policy | Operational complexity, resource overhead |
| DNS only | Universal, zero new infrastructure | TTL caching, coarse health, connection reuse issues |
| Dedicated registry | Fast convergence, metadata, health | Another HA system; its failure modes become yours |
| Self-registration | Simple | Couples app to registry; crashes skip deregistration |
| Third-party registration | App stays clean | Registrar is another component |

## Common pitfalls

- **Stale entries** because deregistration on crash relies on TTL expiry; set TTLs deliberately and add client-side ejection.
- **Registering before ready**, sending traffic to an instance still warming up. Tie registration to readiness.
- **Registry as a runtime single point of failure**: if every call requires a live registry query, a registry outage becomes a total outage. Cache the last known instances.
- **Health checks that check shared dependencies**: when the database blips, every instance reports unhealthy and the registry removes them all, converting a partial problem into a full outage. Keep readiness checks about the instance itself, or use panic thresholds (Envoy routes to all hosts if too many are unhealthy).
- **DNS caching surprises** and long-lived connections pinning to old instances.
- **Thundering herd** on the registry when thousands of clients refresh simultaneously; add jitter and use watches or streaming rather than polling.
- **Split brain and consistency**: two registry partitions disagree. Accept eventual consistency and rely on client resilience.
- **Ignoring zones**: round robin across regions adds latency and cross-zone cost; prefer zone-aware routing with metadata.
- **Coupling to the discovery tool** across the codebase. Keep it behind a small interface like the resolver above.

## Interview questions

### Q: What is service discovery and why is it needed?

It maps a logical service name to the current, healthy network locations of its instances. It is needed because in cloud and container environments instances are created, moved and destroyed constantly, with changing IPs, so addresses cannot be hard-coded. A registry plus a lookup mechanism keeps the mapping current automatically.

### Q: Compare client-side and server-side discovery.

In client-side discovery the caller queries the registry and picks an instance itself: no extra hop and smart balancing, but each client needs library logic. In server-side discovery the caller talks to a stable load balancer or proxy that does the lookup: clients stay simple, at the cost of an extra hop and an LB that must be HA. Kubernetes Services are server-side; Eureka with Ribbon is client-side; a service mesh is client-side logic moved into a sidecar.

### Q: How does service discovery work in Kubernetes?

A Service selects Pods by label and gets a stable ClusterIP and DNS name from CoreDNS. The control plane maintains EndpointSlices listing only Ready Pods (readiness probes gate membership). kube-proxy programs iptables or IPVS rules on each node to load-balance connections to those endpoints. A headless Service skips the virtual IP and returns Pod IPs for client-side balancing.

### Q: What are the weaknesses of DNS for service discovery?

Caching (resolver, OS and application caches ignoring TTL), long-lived connections that never re-resolve, no port information unless SRV is used, coarse health information, and slow convergence compared with push-based registries. It is fine for coarse, stable endpoints and often combined with health-checked DNS (Route 53, Consul DNS).

### Q: What happens when an instance crashes without deregistering?

With self-registration it relies on a lease/TTL: after missed heartbeats the registry evicts it. Until then callers may route to it, so clients need timeouts, retries against another instance and passive ejection. With platform registration, Kubernetes removes the Pod from endpoints when readiness fails or the Pod is deleted, though propagation to every node still takes some seconds.

### Q: Why is Eureka's self-preservation mode a good or bad idea?

If a network partition causes many heartbeats to stop, evicting them would empty the registry and cause a self-inflicted outage even though the instances are fine. Self-preservation keeps the entries and tolerates some stale data, an availability-over-consistency choice. The downside: operators see dead instances still listed, so clients must handle failures. It reflects the CAP trade-off; a CP registry would refuse to answer instead.

### Q: How would you avoid the registry becoming a single point of failure?

Run it clustered across zones (Raft quorum for Consul/etcd, peer replication for Eureka), have clients cache the last known instance list and keep serving when the registry is unreachable, use watches with jittered refresh to avoid thundering herds, and make sure the data plane (client or sidecar to instance) does not need the registry for each request.

### Q: Why can a Kubernetes Service not balance gRPC well, and how do you fix it?

kube-proxy balances at the connection level (L4), and gRPC multiplexes many requests on one long-lived HTTP/2 connection, so one Pod gets everything. Fix by using client-side balancing over a headless Service, an L7 proxy such as Envoy, or a service mesh that balances per request.

### Q: What should a good health check verify?

That this instance can serve traffic: process up, listeners bound, essential local resources initialised. Avoid failing on shared downstream dependencies, since that marks every instance unhealthy at once. Separate liveness (restart) from readiness (receive traffic), and make checks cheap and fast.

### Q: How do you do zero-downtime deploys with discovery?

Start new instances, register them only once ready, shift traffic, then for old ones deregister first, wait for the change to propagate and in-flight requests to drain (preStop hook or a sleep plus SIGTERM handling), and then exit. See [blue-green deployment](/chapters/blue-green-deployment) and [graceful shutdown](/chapters/graceful-shutdown).

## Further reading

- Chris Richardson, microservices.io: "Service registry", "Client-side discovery", "Server-side discovery", "Self registration", "3rd party registration".
- Kubernetes documentation: "Service", "EndpointSlices", "DNS for Services and Pods".
- HashiCorp Consul documentation: architecture, health checks, Raft and gossip.
- Netflix Eureka wiki: "Understanding Eureka Peer to Peer Communication" and self-preservation.
- Envoy documentation: xDS protocol, outlier detection, panic threshold.
- Airbnb Engineering, "SmartStack: Service Discovery in the Cloud" (2013).
- Sam Newman, *Building Microservices* (2nd ed.), chapter on service discovery and DNS.

## Hands-on practice

Build a mini service registry with heartbeats and TTL expiry, plus a client that discovers instances and round-robins across them, skipping dead ones. This is client-side discovery from the chapter, at small scale.

### Setup

```bash
mkdir discovery-lab && cd discovery-lab && node --version   # Node.js 24
touch registry.js worker.js client.js
```

### Steps

1. `registry.js` (port 5000): `POST /register` stores `{ name, host, port, lastSeen }`, `POST /heartbeat` refreshes `lastSeen`, `GET /instances/:name` returns instances seen in the last 5 seconds. A `setInterval` prunes stale entries.
2. `worker.js`: takes a port from `process.argv`, serves `GET /whoami` with its port, registers on start and sends a heartbeat every 2 seconds. On `SIGTERM` it deregisters.
3. Start three workers: `node worker.js 6001`, `6002` and `6003` in separate terminals.
4. `client.js`: fetch the instance list (cache it for 3 seconds), round-robin across it for 12 calls, and print which port answered.
5. Kill one worker with `kill -9` (no deregister) and keep calling. Note how long until it leaves the list and how many calls failed in between.
6. Reduce that failure window: on connection error, mark the instance bad locally and retry the next one.
7. Kill the registry and confirm the client keeps working off its cached list for a while (and note what breaks when new instances appear).

### Done when

- [ ] Calls spread evenly across live workers.
- [ ] A `kill -9` worker disappears from discovery after the TTL, not instantly.
- [ ] With local retry, the client shows zero user-visible failures after the first bad attempt.
- [ ] Graceful `SIGTERM` removes an instance immediately.

### Stretch

- Add jittered heartbeats and a "self-preservation" mode that stops evicting if more than half the instances expire at once.
