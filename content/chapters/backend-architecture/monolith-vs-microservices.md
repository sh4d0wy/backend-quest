---
title: Monolith vs Microservices
slug: monolith-vs-microservices
category: backend-architecture
order: 1
must: true
xp: 20
summary: One deployable unit or many independently deployed services, and how to pick based on team size, coupling and operational maturity rather than fashion.
readingMinutes: 25
exercises: []
---

## TL;DR

- A **monolith** is one deployable unit: one codebase, one build, one process type (scaled by running copies), usually one database. A **microservice architecture** splits the system into many small services, each owning its data, deployed and scaled independently, talking over the network.
- Microservices are mainly an **organizational** tool: they let many teams ship independently. The technical benefits (independent scaling, fault isolation, mixed tech stacks) are real but secondary, and they come at a steep price: network calls instead of function calls, no cross-service transactions, eventual consistency, distributed debugging, and a platform team to run it all.
- The default for a new product or a small team is a **well-structured monolith** (ideally a [Modular Monolith](/chapters/modular-monolith)). Split out a service when you have a concrete reason: a team that is blocked by others, a component with very different scaling or reliability needs, or a hard isolation requirement.
- The worst outcome is a **distributed monolith**: services that must be deployed together, share a database or call each other synchronously in long chains. You pay every cost of microservices and get none of the benefits.
- Migrate incrementally with the **strangler fig** pattern: put a routing layer in front, carve out one capability at a time, and move its data with it.

## The two shapes

```mermaid
flowchart LR
    subgraph M["Monolith: one deployable"]
        direction TB
        UI1["HTTP layer"] --> O1["Orders module"]
        UI1 --> P1["Payments module"]
        UI1 --> C1["Catalog module"]
        O1 -- "function call" --> P1
        O1 -- "function call" --> C1
        O1 & P1 & C1 --> DB1[("One shared database")]
    end
    subgraph MS["Microservices: many deployables"]
        direction TB
        GW["API gateway"] --> O2["Orders service"]
        GW --> C2["Catalog service"]
        O2 -- "HTTP / gRPC" --> P2["Payments service"]
        O2 -- "events via broker" --> N2["Notifications service"]
        O2 --> DB2[("Orders DB")]
        P2 --> DB3[("Payments DB")]
        C2 --> DB4[("Catalog DB")]
    end
```
*Figure: a monolith calls modules in-process and shares one database; microservices call each other over the network and each owns its own database.*

**Monolith.** All features are compiled, tested and deployed together. Internally it can be beautifully structured (layers, modules) or a ball of mud; "monolith" describes the **deployment unit**, not the code quality. It still scales horizontally: you run N identical copies behind a load balancer. Each copy contains every feature.

**Microservices.** The system is a set of services, each one:
- built around a **business capability** (orders, payments, search), not a technical layer ("the database service" is an anti-pattern);
- **independently deployable**: you can release payments without touching orders;
- the **sole owner of its data**: no other service reads its tables; they go through its API or consume its events;
- small enough for **one team** to own end to end ("you build it, you run it").

The definition most interviewers have in mind comes from James Lewis and Martin Fowler's 2014 article: "an approach to developing a single application as a suite of small services, each running in its own process and communicating with lightweight mechanisms", built around business capabilities and independently deployable by fully automated deployment machinery.

Between these two poles sit the [Modular Monolith](/chapters/modular-monolith) (one deployable, hard internal boundaries) and "a few big services" (sometimes called macroservices or right-sized services). Most real systems live somewhere in that middle.

## What actually changes when you split

The shift from monolith to microservices is not "the same code in more boxes". Every call that crosses a service boundary changes its nature.

| Concern | Inside a monolith | Across microservices |
|---------|-------------------|----------------------|
| Call | Function call: nanoseconds, never "lost" | Network call: milliseconds, can time out, fail, or succeed without you knowing |
| Transaction | One ACID database transaction | No shared transaction; use [sagas](/chapters/saga-pattern), [outbox](/chapters/transactional-outbox), compensation |
| Consistency | Read-your-writes by default | Often [eventual](/chapters/strong-vs-eventual-consistency) |
| Refactoring a boundary | Move code, compiler/tests catch breakage | Versioned API change across teams and deploys |
| Query across domains | `JOIN` | API composition, replicated read models, or [CQRS](/chapters/cqrs) |
| Debugging | One stack trace, one log | [Distributed tracing](/chapters/logging-metrics-tracing), correlation IDs |
| Deployment | One pipeline, one artifact | N pipelines, versioning, backward compatibility |
| Failure | Process crash takes everything down | Partial failure is the normal state; need [timeouts, retries, circuit breakers](/chapters/timeouts-retries-circuit-breakers) |
| Local development | Run one app | Run or stub many services |

The **fallacies of distributed computing** (Peter Deutsch and colleagues at Sun) are a good checklist of what people forget: the network is reliable, latency is zero, bandwidth is infinite, the network is secure, topology doesn't change, there is one administrator, transport cost is zero, the network is homogeneous. A microservice design that silently assumes any of them breaks in production.

### Partial failure: the defining property

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant O as Orders service
    participant I as Inventory service
    participant P as Payments service
    U->>O: POST /checkout
    O->>I: reserve items
    I-->>O: reserved
    O->>P: charge card
    P--xO: timeout after 2s
    Note over O: Was the card charged? Unknown.
    Note over O: Items are reserved but the order is not paid.
    O->>I: release reservation (compensation)
    O-->>U: 503, please retry
    Note over U,P: In a monolith steps 2 to 5 were one DB transaction that either committed or rolled back
```
*Figure: a checkout across three services has states a single-database monolith never has, such as "reserved but unknown payment".*

In a monolith, "reserve stock and record payment" is one transaction. Split across services, you must handle every intermediate state explicitly: the payment call needs an [idempotency key](/chapters/idempotency) so a retry can't double-charge, the reservation needs a timeout or compensation, and the user needs a sensible response when the outcome is unknown. This is the real cost of microservices, and it lands on every feature that crosses a boundary.

## Why companies adopt microservices

The benefits are genuine when the conditions are right.

1. **Team autonomy and deployment independence.** With 30 teams on one monolith, every release is a negotiation: shared release trains, merge conflicts, one team's failing test blocks everyone. With services, each team deploys on its own schedule. This is the reason that matters most, and it only shows up at organizational scale.
2. **Independent scaling.** The search service needs 40 CPU-heavy instances during a sale; the admin panel needs two. In a monolith every copy carries every feature, so you scale everything to scale one thing (usually fine, sometimes wasteful).
3. **Fault isolation.** A memory leak in the recommendations service doesn't crash checkout, *if* checkout doesn't depend on it synchronously, and *if* you've built timeouts and fallbacks. Without those, failures cascade faster than in a monolith.
4. **Technology fit.** A team can use Go for a latency-sensitive proxy and Python for an ML scoring service. Use sparingly: every extra stack is extra tooling, hiring and on-call knowledge.
5. **Smaller blast radius per deploy.** A bad release affects one capability, and rollback is local.
6. **Clear ownership.** One team owns the service, its data, its on-call and its SLOs ([SLOs, SLAs & Alerting](/chapters/slos-slas-alerting)).

### Conway's law

> Organizations which design systems are constrained to produce designs which are copies of the communication structures of these organizations. (Melvin Conway, 1968)

Architecture and org chart mirror each other whether you plan it or not. The **inverse Conway maneuver** is to design teams around the architecture you want: one team per bounded context, each owning its service. If your org has three teams, twenty services will either be owned by nobody or will be a monolith spread over twenty repos.

## Why monoliths remain the default

- **Simplicity.** One repo, one build, one deploy, one database, one log stream. A new engineer can run the whole thing on a laptop.
- **Performance.** In-process calls are roughly a million times cheaper than network round trips. No serialization, no retries, no service discovery.
- **Strong consistency for free.** ACID transactions, foreign keys, joins.
- **Easy refactoring.** Boundaries are cheap to move while you're still learning the domain. In microservices, a wrong boundary is the most expensive mistake you can make, because moving it means migrating data and APIs between teams.
- **Lower operational cost.** No service mesh, no distributed tracing stack, no per-service CI/CD, no platform team.

Monoliths do scale. Stack Overflow famously served one of the busiest sites on the internet from a monolithic .NET application on a handful of web servers. Shopify runs one of the largest Rails monoliths in the world, structured as a modular monolith. Basecamp's "Majestic Monolith" essay argues the same for small teams.

The real problems of a monolith are **organizational and structural**, not throughput:
- Without enforced boundaries it decays into a "big ball of mud" where everything calls everything.
- Build and test times grow; deploys get scarier and rarer.
- One bad change (a memory leak, a runaway query) can take down every feature.
- Scaling the team: dozens of engineers in one codebase step on each other.

## Choosing: a decision guide

```mermaid
flowchart TD
    S["New system or feature"] --> Q1{"Domain well understood and boundaries stable?"}
    Q1 -- "no" --> MM["Start with a modular monolith"]
    Q1 -- "yes" --> Q2{"Several teams that block each other on one codebase?"}
    Q2 -- "no" --> Q3{"A component with very different scaling, runtime or isolation needs?"}
    Q3 -- "no" --> MM
    Q3 -- "yes" --> EX["Extract just that component as a service"]
    Q2 -- "yes" --> Q4{"CI/CD, observability, on-call per team in place?"}
    Q4 -- "no" --> PL["Invest in the platform first, keep the monolith modular meanwhile"]
    Q4 -- "yes" --> MS["Split along bounded contexts, one team per service"]
    PL --> MS
```
*Figure: split for a concrete reason (team contention, divergent scaling, isolation), and only when the platform can support it.*

Prerequisites for microservices that are often missing (Fowler calls this "you must be this tall"):
- **Automated CI/CD** per service, with fast rollbacks.
- **Observability**: centralized logs, metrics, distributed tracing with propagated request IDs.
- **Service discovery and load balancing** ([Service Discovery](/chapters/service-discovery)).
- **Resilience patterns**: timeouts, retries with backoff, circuit breakers, bulkheads.
- **Contract testing** or careful API versioning ([API Versioning](/chapters/api-versioning)).
- **A team structure** where each service has exactly one owning team.

A useful rule of thumb from Sam Newman: microservices buy you options, and options cost money. Pay for them when you have a specific problem they solve.

## Drawing service boundaries

Bad boundaries create a distributed monolith. Good ones minimize cross-service calls for the common use cases.

- **Split by business capability / bounded context** ([Domain-Driven Design](/chapters/domain-driven-design)), not by technical layer. "Orders", "Payments", "Catalog" are good; "Validation service", "Database service", "Email-and-SMS-and-push service with everyone's templates" are not.
- **High cohesion, low coupling.** Things that change together live together. If every feature touches services A and B together, A and B are one service.
- **Each service owns its data** ("database per service"). Other services never read its tables directly. Sharing a database couples schemas, deploys and failure modes, which defeats the point.
- **Prefer asynchronous events for cross-boundary side effects.** "Order placed" published as an event lets notifications, analytics and loyalty react without Orders calling each of them synchronously ([Event-Driven Architecture](/chapters/event-driven-architecture)).
- **Avoid chatty synchronous chains.** If a request goes A → B → C → D synchronously, availability multiplies: four services at 99.9% each give at most about 99.6% for the chain, and latencies add up.

### The distributed monolith

Symptoms that you have one:
- Services must be **deployed together** or in a specific order.
- Several services **share a database** or read each other's tables.
- A single user request triggers a **long synchronous call chain**.
- Changing one feature means coordinated PRs in many repos.
- A shared "common" library containing domain models forces lockstep upgrades.

It's the worst of both worlds: network failure modes *and* tight coupling.

## Migrating: the strangler fig

Big-bang rewrites of a monolith into microservices usually fail: the old system keeps changing while the new one is built, and the cutover is a cliff. Martin Fowler's **strangler fig** pattern (named after a vine that grows around a tree until it replaces it) moves one capability at a time.

```mermaid
flowchart LR
    C["Clients"] --> R["Routing layer: API gateway or reverse proxy"]
    R -- "/catalog/* (migrated)" --> CS["New Catalog service"]
    R -- "everything else" --> MONO["Monolith"]
    CS --> CDB[("Catalog DB")]
    MONO --> MDB[("Monolith DB")]
    MDB -. "CDC or dual writes during migration" .-> CDB
```
*Figure: the strangler fig routes one migrated capability to the new service while the monolith keeps serving everything else.*

Steps:
1. **Put a routing layer in front** of the monolith (an [API Gateway](/chapters/api-gateway) or reverse proxy). Clients stop talking to the monolith directly.
2. **Pick a capability** with clear boundaries, real value from separation, and few inbound dependencies. Leaf capabilities (notifications, search, image processing) are typical first candidates. Avoid starting with the most entangled core (orders, users).
3. **Make the boundary explicit inside the monolith first**: route all calls through an interface, stop other code from touching its tables. This step alone often delivers most of the benefit.
4. **Build the new service** and **move the data**: backfill, then keep it in sync ([Change Data Capture](/chapters/change-data-capture) or temporary dual writes), then switch ownership so the service is the source of truth.
5. **Shift traffic gradually** (by percentage or by tenant), compare results, keep a fast rollback.
6. **Delete the old code and tables** from the monolith. Skipping this step leaves two sources of truth.

## Real-world examples

- **Amazon.** In the early 2000s Amazon moved from a monolithic "Obidos" application toward services, with the widely retold mandate that teams expose functionality only through service interfaces, and "two-pizza teams" owning services end to end. This organizational change is the origin story of both AWS and modern microservices.
- **Netflix.** After a major database corruption in 2008 halted DVD shipping for days, Netflix moved from a monolithic data-center application to hundreds of services on AWS over roughly seven years. It open-sourced much of the tooling this required (Eureka for discovery, Hystrix for circuit breaking, Zuul as edge gateway), which shows how much platform work microservices need.
- **Uber.** Grew to thousands of microservices, then wrote publicly (2020) about the complexity this caused and introduced "Domain-Oriented Microservice Architecture" (DOMA): grouping services into domains with a single gateway each, effectively re-introducing coarser boundaries.
- **Segment.** In "Goodbye Microservices" (2018), Segment described merging 140+ per-destination services, each with its own queue and repo, back into one service, because shared-library upgrades and operational overhead had stalled the team.
- **Amazon Prime Video (2023).** The team behind its audio/video quality monitoring tool moved that one tool from a distributed design (AWS Step Functions plus Lambda) into a single process and reported a roughly 90% infrastructure cost reduction. The lesson is narrow but important: for a tightly coupled, high-throughput pipeline, network hops and per-call costs dominated. It's not "microservices are dead".
- **Istio** (version 1.5, 2020) merged its own control-plane microservices (Pilot, Citadel, Galley) into one binary, `istiod`, because they were always deployed and versioned together anyway.
- **Shopify** kept its Rails monolith and invested in making it modular (components with enforced boundaries) instead of splitting it. See [Modular Monolith](/chapters/modular-monolith).

## Trade-offs

| Dimension | Monolith | Modular monolith | Microservices |
|-----------|----------|------------------|---------------|
| Initial speed | Fastest | Fast | Slow (platform first) |
| Operational complexity | Low | Low | High |
| Team scaling | Poor beyond a few teams | Good to dozens of engineers | Best for many autonomous teams |
| Independent deploys | No | No (one artifact) | Yes |
| Independent scaling | No (scale everything) | No | Yes |
| Fault isolation | Low | Low to medium | High, if resilience patterns are in place |
| Data consistency | ACID everywhere | ACID (modules may share a DB) | Eventual across services |
| Refactoring boundaries | Cheap | Cheap to medium | Expensive |
| Latency per cross-domain call | Nanoseconds | Nanoseconds | Milliseconds, plus failure modes |
| Tech diversity | One stack | One stack | Per service |
| Debugging | Easy | Easy | Needs tracing and log correlation |

## Common pitfalls

1. **Microservices for a small team or a new product.** Five engineers with fifteen services spend their time on infrastructure, not features, and the boundaries are guesses that will turn out wrong.
2. **Splitting by technical layer** (UI service, business-logic service, data service). Every feature crosses every service.
3. **Shared database between services.** Schema changes need cross-team coordination, one service's slow query hurts all, and there is no clear owner. Each service owns its data.
4. **Synchronous call chains.** Request latency is the sum of the chain and availability is the product. Use async events, cache, or merge services that are always called together.
5. **Ignoring partial failure.** No timeouts, unbounded retries, no idempotency. One slow dependency exhausts threads or connections everywhere ([Bulkhead Pattern](/chapters/bulkhead-pattern)).
6. **Distributed transactions by habit.** Reaching for two-phase commit across services couples their availability. Prefer [sagas](/chapters/saga-pattern) with compensations, and design for eventual consistency.
7. **Shared domain libraries.** A `common-models` package used by every service turns every model change into a coordinated release of all services.
8. **No observability.** Without trace IDs propagated through every call and message, you can't answer "why was this request slow?".
9. **Big-bang rewrite.** Freezing the monolith to rewrite it as microservices rarely finishes. Strangle incrementally.
10. **Nano-services.** A service per function or per table. Network overhead and coordination cost exceed any benefit. Size services by team and bounded context, not lines of code.

## Interview questions

### Q: What's the difference between a monolith and microservices?

A monolith is a single deployable unit containing all features, usually with one database; it's scaled by running identical copies. Microservices split the system into independently deployable services organized around business capabilities, each owning its data and communicating over the network (HTTP/gRPC or messaging). The core trade is simplicity, performance and strong consistency (monolith) versus independent deployment, independent scaling and team autonomy (microservices), paid for with distributed-systems complexity.

### Q: When would you choose microservices over a monolith?

When there's a concrete problem they solve: many teams blocking each other on one codebase and release train; components with very different scaling, runtime or reliability requirements; strict isolation needs (e.g. a PCI-scoped payment component). And only when the prerequisites exist: automated CI/CD, observability with tracing, service discovery, resilience patterns, clear team ownership. For a new product or small team, start with a modular monolith and extract services later along boundaries you've validated.

### Q: What is a distributed monolith and how do you avoid it?

A system deployed as many services that are still tightly coupled: they share a database, must be released together, or depend on long synchronous call chains. You get network failures and operational overhead without independent deployability. Avoid it by drawing boundaries around business capabilities (bounded contexts), giving each service exclusive ownership of its data, using asynchronous events for cross-boundary side effects, versioning APIs with backward compatibility, and avoiding shared domain libraries.

### Q: How do you handle a transaction that spans several microservices, like placing an order and charging a card?

There's no shared ACID transaction. Use a saga: a sequence of local transactions, each publishing an event or triggering the next step, with compensating actions on failure (release inventory, refund payment). Choose orchestration (a coordinator drives the steps) or choreography (services react to each other's events). Make every step idempotent so retries are safe, and use the transactional outbox so the state change and the event are written atomically. Avoid two-phase commit across services: it couples their availability and holds locks across network calls.

### Q: How would you migrate a large monolith to microservices?

Incrementally with the strangler fig pattern. Put a routing layer (gateway or proxy) in front. First make module boundaries explicit inside the monolith, so a capability is only reached through an interface and only it touches its tables. Pick a low-risk, high-value capability with few inbound dependencies, build the service, migrate its data (backfill plus CDC or dual writes, then flip the source of truth), shift traffic gradually with rollback, then delete the old code. Repeat. Measure whether each extraction actually helped; stop when the remaining monolith is fine as it is.

### Q: How do microservices query data that belongs to other services?

Options: call the owning service's API (API composition, possibly in a gateway or BFF; simple but adds latency and coupling); subscribe to its events and keep a local read-only copy of the fields you need (fast, resilient, eventually consistent); or build a dedicated query service / read model with CQRS for cross-domain views like search or reporting. Never read another service's tables directly.

### Q: How do you decide how big a microservice should be?

By ownership and cohesion, not lines of code. A service should map to a bounded context, be owned by one team, be deployable on its own, and handle its common use cases without synchronous calls to other services. If two services always change and deploy together, merge them. If one service is owned by several teams who block each other, split it.

### Q: Your microservices are slow and fail often. What do you look at?

Trace a slow request end to end: long synchronous fan-out or chains, N+1 calls between services, missing timeouts (calls hanging until the client gives up), retry storms without backoff or budgets, no circuit breakers, connection-pool exhaustion, chatty APIs that need batching. Structural fixes: merge over-split services, replace synchronous calls with events or local read models, add caching, set timeouts below the caller's timeout, and add bulkheads so one slow dependency can't consume every worker.

### Q: What does Conway's law have to do with microservices?

Systems mirror the communication structure of the organization that builds them. Microservices work when each service is owned by one team and team boundaries match service boundaries; otherwise you get services that require cross-team coordination for every change. The inverse Conway maneuver deliberately shapes teams around the desired architecture.

## Further reading

- James Lewis and Martin Fowler, "Microservices" (martinfowler.com, 2014).
- Martin Fowler, "MonolithFirst" (2015), "MicroservicePrerequisites" (2014) and "StranglerFigApplication" (2004).
- Sam Newman, *Building Microservices* (2nd ed., 2021) and *Monolith to Microservices* (2019).
- Chris Richardson, microservices.io pattern catalog (database per service, saga, API composition).
- Uber Engineering, "Introducing Domain-Oriented Microservice Architecture" (2020).
- Segment Engineering, "Goodbye Microservices: From 100s of problem children to 1 superstar" (2018).
- Prime Video Tech, "Scaling up the Prime Video audio/video monitoring service and reducing costs by 90%" (2023).
- Melvin Conway, "How Do Committees Invent?" (1968).

## Hands-on practice

Measure what a network boundary costs. Implement the same "checkout" flow once as in-process function calls and once as three tiny HTTP services, then compare latency, failure behavior and lines of plumbing.

### Setup

```bash
mkdir mono-vs-micro-lab && cd mono-vs-micro-lab && node --version   # Node.js 24
touch monolith.js inventory.js pricing.js checkout.js bench.js
```

### Steps

1. In `monolith.js`, export `checkout(cart)` that calls `reserveStock`, `price` and `charge` as plain functions with small simulated work.
2. Reimplement the three functions as separate `node:http` services (`inventory.js`, `pricing.js`, and a payment endpoint inside `checkout.js`) on ports 4001 to 4003. `checkout.js` orchestrates with `fetch`.
3. In `bench.js`, call each version 1000 times and print p50 and p99 latency with `performance.now()`.
4. Inject failure: make pricing fail 10% of the time. In the monolith it is an exception; in the microservice version add a timeout (`AbortSignal.timeout`) and one retry. Count how many checkouts end up half-done (stock reserved, not charged).
5. Add a compensation step (release stock on failure) and note how much new code the distributed version needed.
6. Write a five-line decision note: for a team of 4, which would you ship first and what signal would make you split?

### Done when

- [ ] You have p50 and p99 numbers for both versions and the microservice version is slower.
- [ ] You can show a partial-failure case that cannot happen in the monolith.
- [ ] A compensation step removes the inconsistency.
- [ ] Your decision note cites measured results, not opinions.

### Stretch

- Run the three services in separate containers with 50 ms of added latency (`tc` or a delaying proxy) and redo the benchmark.
