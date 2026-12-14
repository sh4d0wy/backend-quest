---
title: Modular Monolith
slug: modular-monolith
category: backend-architecture
order: 2
must: false
xp: 10
summary: One deployable application split into strongly isolated modules with public APIs and private data, so you get microservice-style boundaries without the network.
readingMinutes: 20
exercises: [module-boundary-checker]
---

## TL;DR

- A **modular monolith** is deployed as one unit, like any monolith, but its code is divided into **modules** aligned with business capabilities (bounded contexts). Each module has a small **public API**, keeps everything else **private**, and **owns its own data**.
- It aims for the boundaries of microservices with the operational simplicity of a monolith: one build, one deploy, in-process calls, and real database transactions where you need them.
- Boundaries only hold if they're **enforced by tooling** (dependency checks in CI, language visibility rules), not by convention. Unenforced modules decay into a big ball of mud within months.
- The rules that matter: modules talk only through public APIs or domain events; no module reads another module's tables; the module dependency graph is **acyclic** and declared.
- It's the recommended starting point for most systems, and the safest path to microservices: a well-isolated module can later be extracted into a service by replacing an in-process call with a network call.

## What makes a monolith "modular"

Every monolith has folders. A modular monolith has **boundaries**: rules about who may depend on what, checked automatically.

```mermaid
flowchart TB
    subgraph APP["One deployable application (one process type, one release)"]
        direction LR
        subgraph ORD["Orders module"]
            OAPI["Public API: placeOrder, getOrder"]
            OINT["Internals: domain model, repositories, handlers"]
            OAPI --> OINT
        end
        subgraph PAY["Payments module"]
            PAPI["Public API: authorize, refund"]
            PINT["Internals"]
            PAPI --> PINT
        end
        subgraph CAT["Catalog module"]
            CAPI["Public API: getProduct, priceOf"]
            CINT["Internals"]
            CAPI --> CINT
        end
        OINT -- "calls public API only" --> PAPI
        OINT -- "calls public API only" --> CAPI
        BUS["In-process event bus"]
        OINT -- "publishes OrderPlaced" --> BUS
        BUS -- "delivers" --> PINT
    end
    APP --> DB[("One database server")]
    DB --- S1[("schema orders")]
    DB --- S2[("schema payments")]
    DB --- S3[("schema catalog")]
```
*Figure: modules expose a small public API, keep internals private, and each owns its own schema inside one database server.*

A module is:
- **Cohesive**: built around one business capability (orders, payments, catalog), not a technical layer. Inside, it can use whatever internal structure it likes ([Layered Architecture](/chapters/layered-architecture), [Clean / Hexagonal Architecture](/chapters/clean-hexagonal-architecture)).
- **Encapsulated**: only the public API (a facade, a few functions, DTOs and event types) is importable from outside. Entities, repositories and helpers are private.
- **Data-owning**: it owns its tables. Other modules never query them; they call the module or listen to its events.
- **Explicit about dependencies**: it declares which modules it may use, and the declared graph has no cycles.

Compare the three shapes:

| | Classic monolith | Modular monolith | Microservices |
|-|------------------|------------------|---------------|
| Deployable units | 1 | 1 | Many |
| Boundaries | Folders by convention | Enforced modules | Network + separate repos/deploys |
| Cross-domain call | Any function, any table | Public API or event, in-process | HTTP/gRPC or messaging |
| Data | Shared tables | Tables owned per module (same DB server) | Database per service |
| Transactions | ACID anywhere | ACID possible, but prefer within a module | Sagas |
| Cost of moving a boundary | Low but chaotic | Low | High |

## Designing modules

### Find the boundaries

Use the same thinking as for microservices: business capabilities and bounded contexts ([Domain-Driven Design](/chapters/domain-driven-design)). Good heuristics:
- Things that **change together** belong together. If every feature edits both "invoices" and "billing accounts", that's one module.
- A module should be able to serve its **common use cases alone**. If placing an order needs synchronous calls into five modules, the boundary is wrong.
- The same word meaning different things ("customer" in sales vs support) is a hint for a boundary; each module keeps its own model of it.
- Prefer **fewer, larger** modules at first. Splitting a module later is easier than merging two that grew their own conventions.

### The public API

In Node.js/TypeScript the simplest convention is one entry file per module that re-exports what is public:

```ts
// src/modules/payments/index.ts : the ONLY file other modules may import
export { authorizePayment, refundPayment } from './application/payment-service';
export type { PaymentId, AuthorizationResult } from './application/dto';
export { PaymentCaptured } from './events';
// Not exported: entities, repositories, SQL, provider clients.
```

```ts
// src/modules/orders/application/place-order.ts
import { authorizePayment } from '../../payments';          // OK: public API
// import { PaymentRepo } from '../../payments/infra/repo'; // forbidden: private internals
```

Design the API in terms of **the caller's needs and DTOs**, not internal entities. Returning a `Payment` ORM entity leaks the internal model and lets callers lazy-load or mutate it, which re-couples everything.

### Data ownership

The database is where modular monoliths most often fail. Rules that work:
- One **schema per module** (Postgres `CREATE SCHEMA payments`) or at least a table prefix; the module's DB role has rights only on its own schema.
- **No cross-module joins and no foreign keys across modules.** Store the other module's ID as a plain value (`order_id uuid`) and fetch details through its API.
- For read-heavy cross-domain views (reporting, search), build a **dedicated read model** fed by events instead of joining everyone's tables. See [CQRS](/chapters/cqrs).

```sql
CREATE SCHEMA orders;
CREATE SCHEMA payments;

CREATE ROLE orders_module;
GRANT USAGE ON SCHEMA orders TO orders_module;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA orders TO orders_module;
-- no grants on schema payments: a stray query from the orders module fails loudly

CREATE TABLE payments.payments (
  id          uuid PRIMARY KEY,
  order_id    uuid NOT NULL,          -- a reference by value, NOT a foreign key into orders.orders
  amount_cents bigint NOT NULL,
  status      text NOT NULL
);
```

Keeping separate schemas on one server preserves the option to move a module's data elsewhere later, and keeps one backup, one connection pool and one operational story today.

### Communication between modules

Two styles, both in-process:

1. **Synchronous calls to the public API** when the caller needs an answer now ("is this product in stock?", "authorize this payment").
2. **Domain events** when the caller only announces a fact ("order placed") and doesn't care who reacts. This keeps dependencies pointing one way: Orders doesn't need to know that Notifications, Loyalty and Analytics exist.

```mermaid
sequenceDiagram
    autonumber
    participant API as HTTP handler
    participant O as Orders module
    participant P as Payments module
    participant DB as Database
    participant BUS as Event bus and outbox
    participant N as Notifications module
    API->>O: placeOrder(cart)
    O->>P: authorizePayment(orderId, amount)
    P-->>O: authorized
    O->>DB: BEGIN, insert order, insert outbox row OrderPlaced, COMMIT
    O-->>API: 201 Created
    BUS->>DB: poll outbox
    BUS->>N: deliver OrderPlaced
    N->>N: send confirmation email
```
*Figure: a synchronous call where an answer is needed, then an event stored in an outbox in the same transaction for everyone else.*

An in-memory event emitter is the simplest bus, but events are lost if the process crashes between the commit and the handler running. If a handler's work matters (emails, ledger entries), store events in an **outbox table in the same transaction** and dispatch them from it ([Transactional Outbox](/chapters/transactional-outbox)). Spring Modulith's event publication registry does exactly this. The bonus: when you later extract a module, you swap the in-process dispatcher for Kafka or SQS and the handlers barely change.

A minimal in-process bus:

```js
// src/shared/event-bus.js
const handlers = new Map(); // eventType -> [handler]

function subscribe(type, handler) {
  if (!handlers.has(type)) handlers.set(type, []);
  handlers.get(type).push(handler);
}

async function publish(event) {
  // Each handler is isolated: one failing subscriber must not break the publisher or the others.
  const results = await Promise.allSettled((handlers.get(event.type) ?? []).map((h) => h(event)));
  for (const r of results) if (r.status === 'rejected') console.error('handler failed', event.type, r.reason);
}

module.exports = { subscribe, publish };
```

### Transactions across modules

Because modules share a database server, it's tempting to wrap calls to three modules in one transaction. It works and is sometimes the pragmatic choice, but every cross-module transaction is a coupling you'll have to undo (with a [saga](/chapters/saga-pattern)) if you ever extract one of those modules. A good compromise: allow ACID transactions **within** a module, prefer events plus eventual consistency **between** modules, and make exceptions explicit and documented.

## Enforcing boundaries

Without automation, deadline pressure wins: someone imports a repository from another module "just this once", and in a year every module depends on every other. Enforcement options, from strongest to weakest:

| Mechanism | Example | Strength |
|-----------|---------|----------|
| Separate compilation units with visibility | Java JPMS `module-info.java` `exports`, .NET assemblies with `internal`, Go `internal/` directories | Compiler refuses illegal imports |
| Workspace packages with an `exports` map | pnpm/npm workspaces, each module a package whose `package.json` `exports` only lists `./index.js` | Deep imports fail to resolve |
| Architecture tests / static checks in CI | Shopify Packwerk, ArchUnit, Spring Modulith `verify()`, dependency-cruiser, ESLint `eslint-plugin-boundaries`, Nx `enforce-module-boundaries` | Build fails on a violation |
| Code review and conventions | "Please only import `index.ts`" | Erodes under pressure |

Most static checkers apply the same two rules, which Shopify's Packwerk named explicitly:
- **Dependency check**: module A may import from module B only if A declares a dependency on B. The declared dependency graph should be acyclic, so modules can be understood, tested and extracted bottom-up.
- **Privacy check**: a file outside module B may import only B's public files, never its internals.

An example with dependency-cruiser in a Node project:

```js
// .dependency-cruiser.js (excerpt)
module.exports = {
  forbidden: [
    {
      name: 'no-deep-imports-into-modules',
      comment: 'Other modules must go through a module\'s index.ts',
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: { path: '^src/modules/([^/]+)/.+', pathNot: ['^src/modules/$1/', '^src/modules/[^/]+/index\\.ts$'] },
    },
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
  ],
};
```

The exercise for this chapter asks you to implement the core of such a checker: ownership by directory, dependency and privacy rules, and cycle detection.

## From module to microservice

A module with a clean public API, its own schema and event-based integration is already most of the way to being a service. Extraction then becomes mechanical:

```mermaid
flowchart LR
    subgraph BEFORE["Before: in-process"]
        O1["Orders module"] -- "authorizePayment()" --> P1["Payments public API"]
        P1 --> PS1[("schema payments")]
    end
    subgraph AFTER["After: extracted"]
        O2["Orders module"] -- "authorizePayment()" --> AD["Payments client adapter, same interface"]
        AD -- "HTTPS or gRPC with timeout, retries, idempotency key" --> P2["Payments service"]
        P2 --> PS2[("Payments database")]
    end
    BEFORE -. "replace implementation, move schema, switch event bus to a broker" .-> AFTER
```
*Figure: callers keep the same interface; only the adapter behind it changes from a function call to a network call.*

What changes during extraction, and what you need to add:
- The adapter gains **network concerns**: timeouts, retries, [idempotency](/chapters/idempotency), circuit breaking, auth between services.
- The schema moves to its own database (backfill, CDC, cut over).
- In-process events move to a broker; handlers must become [idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers).
- Any cross-module transaction that included this module becomes a saga.

Extract a module only when there's a reason: an independent team, very different scaling or runtime needs, or isolation for compliance (e.g. keeping a payments component in a smaller PCI scope).

## Real-world examples

- **Shopify** runs one of the largest Ruby on Rails monoliths. Rather than splitting it into services, it reorganized the code into components along business domains ("Deconstructing the Monolith", 2019) and built **Packwerk** (open-sourced 2020) to enforce dependency and privacy boundaries statically in CI. Privacy checking later moved into an extension package, but the two rules are the core idea.
- **Spring Modulith** (an official Spring project) treats each direct sub-package of the application's main package as a module, hides nested internal packages, verifies the module graph in a test (`ApplicationModules.of(App.class).verify()`), and ships an event publication registry so module events survive crashes, an outbox inside the monolith.
- **Basecamp / 37signals**: DHH's "The Majestic Monolith" (2016) argues a small team is far more productive with one well-designed application than with a fleet of services.
- **Istio** merged its separately deployed control-plane components into a single binary, `istiod` (2020), keeping them as internal modules, because the operational cost of separate services wasn't buying anything.
- **Go projects** commonly use `internal/` directories: the Go toolchain refuses imports of `a/internal/x` from outside the tree rooted at `a`, which gives compiler-enforced module privacy for free.
- Kamil Grzybek's open-source **"Modular Monolith with DDD"** (.NET) is a widely referenced reference implementation: separate assemblies per module, per-module schemas, in-process events with an outbox and inbox.

## Trade-offs

| Benefit | Cost or limit |
|---------|---------------|
| One deploy, one runtime, simple ops and local dev | Still one release train: a bad change in one module blocks everyone's deploy |
| In-process calls: fast, no partial failure | Can't scale modules independently; the whole app scales together |
| ACID transactions are available | Easy to over-use them and create hidden coupling |
| Boundaries are cheap to move while learning the domain | Boundaries need tooling and discipline, or they erode |
| Smooth path to extract services later | One failure domain: a memory leak or CPU hog in one module affects all |
| One language and stack: shared tooling, easy hiring | One language and stack: can't pick per module |
| Build, test and CI stay manageable longer | Very large codebases still need build caching, test selection, and ownership tooling |

**Choose it** for new products, small and mid-sized teams, and as the first step when untangling a legacy monolith. **Reconsider** when many teams are blocked on one release process, or a component needs independent scaling or isolation.

## Common pitfalls

1. **Modules by technical layer** (`controllers/`, `services/`, `repositories/` at the top level). That's a layered monolith, not a modular one. Split by business capability first, layers inside.
2. **Shared tables.** If two modules write the same table, they're one module, or the table needs one owner with an API.
3. **Cross-module joins and foreign keys** for convenience. They make extraction impossible and couple schema migrations.
4. **No enforcement.** Boundaries documented in a wiki don't survive a deadline. Fail the build on violations; allow a recorded, reviewed exception list (Packwerk calls it a "todo" file) for legacy debt.
5. **A giant `shared`/`common` module** that every module depends on and that slowly absorbs domain logic. Keep shared code technical (logging, HTTP helpers), never business rules.
6. **Leaking internal entities through the public API.** Return DTOs, not ORM entities.
7. **Cyclic module dependencies.** A → B → A means neither can be understood, tested or extracted alone. Break cycles with events or by moving the shared concept into its own module.
8. **Treating it as a waypoint you must leave.** A modular monolith is a fine end state. Extract services because of a measured need, not because it's "phase 2".
9. **Fire-and-forget in-memory events for important side effects.** A crash after commit loses them. Use an outbox for anything that must happen.

## Interview questions

### Q: What is a modular monolith and how is it different from a regular monolith?

It's a single deployable application whose code is divided into modules along business capabilities, each with an explicit public API, private internals and its own data, with those boundaries enforced by tooling. A regular monolith is also one deployable, but nothing stops any code from calling any other code or reading any table, so it tends toward a big ball of mud. The deployment model is identical; the difference is enforced internal boundaries.

### Q: Why might you choose a modular monolith over microservices?

It gives most of the design benefits of microservices (clear ownership, cohesion, low coupling, the option to extract later) without the distributed-systems costs: no network calls between domains, no partial failure, ACID transactions available, one deploy pipeline, simple local development and debugging. It fits small and medium teams and new products whose domain boundaries are still being learned. You give up independent deployment and scaling, which matter mainly at larger organizational scale.

### Q: How do you enforce module boundaries in practice?

Make illegal dependencies fail the build. Options: language-level visibility (Java modules, .NET `internal` across assemblies, Go `internal/`), workspace packages with an `exports` map so deep imports don't resolve, and static checks in CI (Packwerk, ArchUnit, Spring Modulith, dependency-cruiser, Nx). The checks are usually: a module may only import modules it declares as dependencies, only through their public entry points, and the declared graph must be acyclic. At the database level, give each module its own schema and DB role so cross-module queries fail.

### Q: How should modules share data?

They shouldn't share tables. A module that needs another module's data calls its public API, subscribes to its events and keeps a local copy of what it needs, or reads from a dedicated read model built for cross-domain queries. References across modules are stored as plain IDs without foreign keys.

### Q: How would you extract a module into a microservice?

If the module is well isolated, it's mostly mechanical: keep the public interface but implement it with a client that makes network calls (adding timeouts, retries, idempotency keys and auth), move the module's schema to its own database (backfill, sync, cut over), move its events from the in-process bus or outbox to a broker with idempotent consumers, turn any cross-module transaction into a saga, then route traffic gradually. The hard part is usually the data, which is why per-module schemas without cross-module joins matter from day one.

### Q: Should modules in a modular monolith use one database transaction across modules?

It's possible because they share a database, and sometimes pragmatic, but each such transaction is hidden coupling that blocks extraction and makes modules depend on each other's write paths. A reasonable rule: transactions within a module; between modules, events with an outbox and eventual consistency; documented exceptions when strong consistency is truly required.

### Q: Two modules depend on each other. How do you fix the cycle?

Find what each needs from the other. Often one direction is only "tell me when X happened": replace that call with a domain event, so the dependency points one way. If both depend on a shared concept, extract that concept into a third module both depend on. If they're always changed together, merge them.

## Further reading

- Kirsten Westeinde, "Deconstructing the Monolith: Designing Software that Maximizes Developer Productivity" (Shopify Engineering, 2019).
- Shopify Engineering, "Enforcing Modularity in Rails Apps with Packwerk" (2020).
- Spring Modulith reference documentation (application modules, verification, event publication registry).
- DHH, "The Majestic Monolith" (Signal v. Noise, 2016).
- Kamil Grzybek, "Modular Monolith: A Primer" and the `modular-monolith-with-ddd` repository.
- Simon Brown, "Modular Monoliths" (talk), on package-by-component and enforced encapsulation.
- Sam Newman, *Monolith to Microservices* (2019), chapter on the modular monolith and decomposition.

## Hands-on practice

Build a two-module monolith (`billing` and `catalog`) where each module exposes only a public API file and has its own data, then enforce the boundary with an automated check that fails when a module reaches into another's internals.

### Setup

```bash
mkdir modmono-lab && cd modmono-lab && npm init -y >/dev/null && node --version   # Node.js 24
mkdir -p src/modules/billing/internal src/modules/catalog/internal scripts
```

### Steps

1. In each module, put implementation in `internal/` and expose only `index.js` (for example `getPrice(sku)` from catalog and `createInvoice(orderLines)` from billing).
2. Give each module its own store (separate `Map` or its own JSON file) so billing never reads catalog's data directly; it calls `catalog.getPrice`.
3. Write `scripts/check-boundaries.js`: walk `src/`, read each file's `import`/`require` lines, and exit 1 if a file in module A imports `modules/B/internal/...`.
4. Prove the check works: add a forbidden import, run it, watch it fail, then remove it.
5. Replace the direct call `billing -> catalog` with an in-process event (`OrderPriced`) for one flow and note the coupling difference.
6. Add `node --test` tests per module that use only its public API.
7. Write a short note on how you would extract `billing` into its own service: which calls become network calls and which data would move.

### Done when

- [ ] `node scripts/check-boundaries.js` passes on clean code and fails on an internal import.
- [ ] No module reads another module's storage.
- [ ] Module tests exercise only `index.js`.
- [ ] Your extraction note lists the exact calls that would cross the network.

### Stretch

- Run the check in a git pre-commit hook or an npm `pretest` script.
