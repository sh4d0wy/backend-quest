---
title: Clean / Hexagonal Architecture
slug: clean-hexagonal-architecture
category: backend-architecture
order: 9
must: false
xp: 10
summary: Keep business rules at the centre and push frameworks, databases and transports to the edge behind ports and adapters, so the core is testable and the infrastructure is replaceable.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Hexagonal architecture** (Alistair Cockburn, 2005, also called *ports and adapters*) and **Clean Architecture** (Robert C. Martin, 2012) are close relatives of Jeffrey Palermo's *Onion architecture*. They share one rule: **source-code dependencies point inward, toward the business rules**. The domain never imports Express, an ORM, an SDK or a message client.
- A **port** is an interface the core owns. A **driving (inbound) port** is what the outside world calls (a use case such as `PlaceOrder`). A **driven (outbound) port** is what the core needs from the outside (`OrderRepository`, `PaymentGateway`). An **adapter** implements or calls a port for a specific technology (an Express controller, a Postgres repository, a Stripe client).
- The mechanism is the **dependency inversion principle**: the core defines the interface, the infrastructure implements it. Control flow still goes core to database at runtime, but the compile-time dependency is reversed.
- Payoffs: business logic is unit-testable with in-memory fakes and no Docker, technology choices (database, queue, web framework) are deferrable and replaceable, and the core is readable as the business.
- Cost: more files, more indirection, mapping between layers. For a thin CRUD service it is overhead. It pays off when domain logic is non-trivial and long-lived. Compare with plain [layered architecture](/chapters/layered-architecture).

## The problem it solves

In a typical layered service, controllers call services, services call the ORM, and business rules end up sprinkled across all three. The ORM entity doubles as the API response and the domain object. Testing the rule "a customer on the free plan cannot create more than three projects" requires a database, because the rule is tangled with a query. Swapping the payment provider means touching business code. Upgrading the web framework ripples everywhere.

The cause is the direction of dependencies: business code depends on infrastructure. Hexagonal and Clean Architecture flip that.

## The hexagon

```mermaid
flowchart LR
    subgraph Driving["Driving adapters (inbound)"]
        HTTP["Express controller"]
        CLI["CLI command"]
        MQ["Queue consumer"]
    end
    subgraph Core["Application core"]
        direction TB
        IP(["Inbound port: PlaceOrder use case"])
        UC["Use case / application service"]
        DOM["Domain model: Order, Money, rules"]
        OP1(["Outbound port: OrderRepository"])
        OP2(["Outbound port: PaymentGateway"])
        IP --> UC --> DOM
        UC --> OP1
        UC --> OP2
    end
    subgraph Driven["Driven adapters (outbound)"]
        PG["PostgresOrderRepository"]
        MEM["InMemoryOrderRepository (tests)"]
        STR["StripePaymentGateway"]
    end
    HTTP --> IP
    CLI --> IP
    MQ --> IP
    OP1 -. "implemented by" .-> PG
    OP1 -. "implemented by" .-> MEM
    OP2 -. "implemented by" .-> STR
```

*The core owns both kinds of port. Adapters on the left call in; adapters on the right are called by the core through interfaces it defined. The hexagon shape is arbitrary: it only says "there are many sides, not one top and one bottom".*

Note the symmetry that layered architecture hides. A database is not "below" the business logic, it is just another thing outside the core, exactly like the HTTP client. Both are replaceable details.

## Clean Architecture's rings

Martin's diagram uses concentric circles. From inside out:

1. **Entities**: enterprise-wide business rules and domain objects, with no knowledge of anything else.
2. **Use cases**: application-specific rules that orchestrate entities ("place an order", "cancel a subscription").
3. **Interface adapters**: controllers, presenters, gateways, repository implementations; they convert data between the shape the use case wants and the shape the outer world uses.
4. **Frameworks and drivers**: the web framework, database, message broker, the glue code.

The **dependency rule**: nothing in an inner ring may name anything in an outer ring: no class, function, variable or data format. Data crossing a boundary is a simple structure (a plain object or DTO), never an ORM entity or an HTTP request object. This is the same idea as hexagonal, with more prescriptive layers. In practice, "use cases + entities" is the hexagon's inside, and "interface adapters + frameworks" are the adapters.

```mermaid
flowchart TD
    FW["Frameworks and drivers: Express, pg, Kafka client"] --> IA["Interface adapters: controllers, repositories, presenters"]
    IA --> UCS["Use cases: application rules"]
    UCS --> ENT["Entities: domain rules"]
```

*Arrows are source-code dependencies. They only point inward.*

## Dependency inversion in code

The use case needs to save an order. Without inversion it would `require('./db')` and call a query. With inversion, the core declares what it needs, and something else supplies it.

```js
// core/domain/order.js: pure domain, no imports from outside the core
class Order {
  constructor({ id, customerId, lines = [], status = 'draft' }) {
    this.id = id; this.customerId = customerId; this.lines = lines; this.status = status;
  }
  addLine(sku, qty, unitPriceCents) {
    if (this.status !== 'draft') throw new Error('Cannot modify a placed order');
    if (!Number.isInteger(qty) || qty <= 0) throw new Error('Quantity must be positive');
    this.lines.push({ sku, qty, unitPriceCents });
  }
  totalCents() { return this.lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0); }
  place() {
    if (this.lines.length === 0) throw new Error('Empty order');
    this.status = 'placed';
  }
}
module.exports = { Order };
```

```js
// core/application/placeOrder.js: the use case depends on ports (duck-typed interfaces)
// OrderRepository: { save(order), nextId() }
// PaymentGateway:  { charge(customerId, amountCents, idempotencyKey) }
function makePlaceOrder({ orders, payments }) {
  return async function placeOrder({ customerId, lines }) {
    const order = new Order({ id: orders.nextId(), customerId });
    for (const l of lines) order.addLine(l.sku, l.qty, l.unitPriceCents);
    order.place();
    await payments.charge(customerId, order.totalCents(), order.id);
    await orders.save(order);
    return { orderId: order.id, totalCents: order.totalCents() };
  };
}
```

```js
// adapters/http.js: a driving adapter, translates HTTP to a use case call and back
function ordersRoute(placeOrder) {
  return async (req, res) => {
    try {
      const out = await placeOrder({ customerId: req.user.id, lines: req.body.lines });
      res.status(201).json(out);
    } catch (e) {
      res.status(422).json({ error: e.message });
    }
  };
}
```

```js
// test: no database, no network
const orders = { items: [], nextId: () => 'o1', async save(o) { this.items.push(o); } };
const payments = { charged: [], async charge(...a) { this.charged.push(a); } };
const placeOrder = makePlaceOrder({ orders, payments });
await placeOrder({ customerId: 'c1', lines: [{ sku: 'A', qty: 2, unitPriceCents: 500 }] });
// assert orders.items.length === 1 and payments.charged[0][1] === 1000
```

JavaScript has no `interface` keyword, so the port is a documented shape (or a TypeScript `interface`). The **composition root** (usually `main.js`) is the only place that knows concrete adapters and wires everything: `makePlaceOrder({ orders: new PgOrderRepository(pool), payments: new StripeGateway(key) })`. This is plain constructor injection; a DI container is optional.

## Where things live

| Concern | Lives in | Notes |
|---|---|---|
| Business invariants | Domain (entities, value objects) | Pure code, no I/O |
| Workflow, transactions, authorization of the use case | Application layer (use cases) | Calls ports, no SQL, no HTTP |
| Input parsing, status codes, serialization | Driving adapters | Controllers stay thin |
| SQL, ORM mappings, HTTP clients | Driven adapters | Map to and from domain objects |
| Wiring | Composition root | The only place with `new` on adapters |

**Transactions** are the awkward case. A use case often needs "save order and reserve stock atomically". Options: a `UnitOfWork` port the use case calls (`await uow.run(async tx => ...)`), or treat the use case as the transaction boundary via an adapter-provided wrapper. Do not leak a `pg` client into the domain.

**Validation** is two-tier: shape validation (is `qty` a number) at the adapter, business validation (is the quantity allowed) in the domain.

## Relationship to other patterns

- **[Layered architecture](/chapters/layered-architecture)**: the classic presentation / business / data layers have the business layer depending on the data layer. Hexagonal inverts that edge. You can keep layers inside the hexagon.
- **[Domain-Driven Design](/chapters/domain-driven-design)**: DDD says how to model the core (aggregates, value objects, ubiquitous language); hexagonal says how to isolate it. They are commonly combined, and the repository in DDD is exactly an outbound port.
- **[Modular monolith](/chapters/modular-monolith)**: each module can be a small hexagon, exposing an inbound port to other modules.
- **[CQRS](/chapters/cqrs)**: commands and queries map naturally to separate use cases and ports.
- **[Event-driven architecture](/chapters/event-driven-architecture)**: an event publisher is just another outbound port, a message consumer another driving adapter.

## Real-world examples

- **Hexagonal in the wild**: Cockburn created it to make an application equally drivable by users, tests, batch scripts and other programs. The test suite acts as one more driving adapter, which is the practical payoff most teams notice first.
- **Netflix** published a 2020 engineering post, "Ready for changes with Hexagonal Architecture", describing how structuring a service as ports and adapters let them change how data was fetched and stored without rewriting the domain logic.
- **Many Spring and .NET shops** use "Clean Architecture" templates; the .NET community popularised solution templates with Domain, Application, Infrastructure and Web projects, where project references enforce the dependency rule at compile time.
- **Node.js teams** typically enforce the rule with lint rules (for example `eslint-plugin-boundaries` or `dependency-cruiser`) that fail CI if `core/` imports from `adapters/`.

## Trade-offs

| Benefit | Cost |
|---|---|
| Domain logic tested in milliseconds without infrastructure | More files and indirection; a one-line CRUD action becomes several classes |
| Replace database, queue or provider without touching rules | Mapping code between domain objects, DTOs and persistence rows |
| Framework upgrades are contained in adapters | Risk of speculative ports for things that never change |
| Clear place for each kind of code, easier onboarding in big codebases | Onboarding cost for developers new to the style; dogma can slow delivery |
| Enforces separation that stops ORM models leaking into APIs | Hard to use ORM features such as lazy loading across the boundary |

Rule of thumb: use it when the domain has real rules and a multi-year lifespan. For a service that is mostly "validate and store", a simple layered design is enough, and you can introduce ports later at the first seam that hurts. "We might swap the database someday" is a weak reason by itself; "we need fast domain tests and a clean seam to the payment provider" is a strong one.

## Common pitfalls

1. **Ports for everything.** An interface with one implementation that mirrors the ORM method for method adds no isolation. Define ports in the language of the use case (`findOverdueInvoices`), not the technology (`selectFromTable`).
2. **Leaky domain.** ORM decorators, `req` objects or SDK types appearing in entities means the dependency rule is broken in practice even if folders look right.
3. **Anemic domain, fat use cases.** If entities are bags of getters and all rules live in use-case code, you have layered architecture with extra folders. Put invariants in the domain.
4. **Mapping fatigue handled badly.** Reusing one class as DB row, domain object and API response to avoid mapping recreates the coupling you wanted to avoid. Map at boundaries, but only where the shapes genuinely differ.
5. **Business logic in controllers or repositories.** Repositories persist and fetch, they do not decide.
6. **Over-mocking.** Tests that mock every port verify wiring, not behaviour. Prefer in-memory fakes that behave like the real thing, plus a few integration tests of the real adapter against a real database.
7. **Ignoring transactions and performance.** Pulling whole aggregates to apply a bulk update through a repository can be slow; allow a dedicated query port (read-side) for reporting.

## Interview questions

### Q: What is hexagonal architecture in one minute?

The application core (domain plus use cases) is surrounded by ports, which are interfaces the core owns, and adapters, which connect those ports to technology. Inbound adapters (HTTP, CLI, queue consumers) call the core through driving ports. The core reaches databases and external services through driven ports implemented by outbound adapters. Dependencies point inward, so the core is independent of frameworks and infrastructure and can be tested with fakes.

### Q: What is the dependency rule in Clean Architecture?

Source-code dependencies may only point inward, from outer rings (frameworks, adapters) to inner rings (use cases, entities). Inner code must not reference names from outer code. When the inner code needs something outer (persistence), it declares an interface and the outer ring implements it, which is dependency inversion. Data crossing boundaries is plain data structures.

### Q: How do hexagonal and layered architecture differ?

In classic layering, dependencies run top to bottom, so the business layer depends on the data-access layer and, transitively, on the database. Hexagonal makes the persistence and every other external system an outward detail behind an interface the core defines, so the business layer depends on nothing external. Hexagonal is also symmetric (inbound and outbound adapters), while layers imply a vertical stack.

### Q: How do you test a hexagonal application?

Unit-test the domain with plain objects. Test use cases by passing in-memory fake adapters for outbound ports and asserting on results and fake state. Contract-test each real adapter (Postgres repository, Stripe client against a sandbox or recorded fixture) against the same behaviour expected of the fake. Keep a small number of end-to-end tests through the HTTP adapter.

### Q: Where do transactions belong?

The use case defines the transactional boundary because it is the unit of business work, but the mechanism belongs to an adapter. Expose a `UnitOfWork` or `transaction(fn)` port, implemented with the database client, so the core stays free of SQL and connection types.

### Q: When would you not use it?

For CRUD-heavy or short-lived services with little domain logic, a prototype, or a team that cannot yet carry the ceremony. Adopt it where domain rules are complex or external integrations change often, and apply it per module rather than to a whole system by default.

## Further reading

- Alistair Cockburn, "Hexagonal Architecture" (2005, alistair.cockburn.us).
- Robert C. Martin, "The Clean Architecture" (blog.cleancoder.com, 2012) and the book *Clean Architecture* (2017).
- Jeffrey Palermo, "The Onion Architecture" (2008).
- Netflix Technology Blog, "Ready for changes with Hexagonal Architecture" (2020).
- Vaughn Vernon, *Implementing Domain-Driven Design* (2013), chapter on architecture.
- Tom Hombergs, *Get Your Hands Dirty on Clean Architecture* (2019).

## Hands-on practice

Implement one use case (`PlaceOrder`) in hexagonal style, then swap its storage adapter without touching the domain or use case. This exercises dependency inversion: ports are owned by the core, adapters depend on them.

### Setup

```bash
mkdir hex-lab && cd hex-lab && npm init -y >/dev/null && node --version   # Node.js 24
mkdir -p src/domain src/app src/adapters test
```

### Steps

1. In `src/domain/order.js`, write an `Order` entity with an invariant (for example: at least one line, total never negative) and no imports at all.
2. In `src/app/place-order.js`, write `placeOrder({ orderRepo, clock, ids })` returning an async function that builds the order and saves it through `orderRepo.save(order)`. The ports are just the shapes you document in a comment.
3. In `src/adapters/memory-repo.js`, implement the port with a `Map`. In `src/adapters/file-repo.js`, implement it with JSON on disk (`node:fs/promises`).
4. Add a driving adapter `src/adapters/http.js` using `node:http` that parses `POST /orders` and calls the use case.
5. Write `test/place-order.test.js` with `node:test` that runs the use case with the in-memory repo and a fake clock. No HTTP, no disk.
6. Wire everything in one composition root file `src/main.js`. Switch between memory and file repos by an env var.
7. Check the dependency direction: `grep -rn "adapters" src/domain src/app` must print nothing.

### Done when

- [ ] The use case tests run with no server, no files and no network.
- [ ] Swapping the repo adapter changes only `main.js`.
- [ ] The grep in step 7 finds no import from the core into adapters.
- [ ] Violating the invariant is rejected in the domain, not in the HTTP layer.

### Stretch

- Add a `pg`-backed adapter with Postgres and run the same adapter contract tests against memory and Postgres.
- Add an ESLint `no-restricted-imports` (or a small script) that fails the build on core-to-adapter imports.
