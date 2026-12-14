---
title: Layered Architecture
slug: layered-architecture
category: backend-architecture
order: 8
must: false
xp: 10
summary: Organising a backend into horizontal layers (presentation, application/service, domain, data access) with one-way dependencies to separate concerns and keep code testable.
readingMinutes: 11
exercises: []
---

## TL;DR

- **Layered (n-tier) architecture** organises code into horizontal layers, each with a distinct responsibility, where a layer depends only on the layer below it. The typical backend stack: **controller/route (presentation) -> service (application/business logic) -> repository (data access) -> database**.
- It is the default shape of most web backends (Express, NestJS, Spring, Rails, Django) because it is simple, familiar and gives a place to put everything.
- Benefits: separation of concerns, testability (mock the layer below), replaceability of the data layer, parallel work and a shared vocabulary. Costs: boilerplate, "pass-through" layers, a tendency toward an **anemic domain model**, and database-centric design because every dependency points down to persistence.
- Strict layering lets a layer call only the one directly below; relaxed layering lets it skip layers. The rule that matters most is **no upward dependencies and no layer-skipping that leaks concerns** (an HTTP request object in the service layer is a violation).
- When business rules get rich, evolve toward [clean/hexagonal architecture](/chapters/clean-hexagonal-architecture) (dependencies point inward to the domain) or [domain-driven design](/chapters/domain-driven-design) inside a [modular monolith](/chapters/modular-monolith).

## The layers

```mermaid
flowchart TD
    C["Client (browser, mobile, other service)"] --> P
    subgraph Backend
        P["Presentation layer: routes, controllers, DTO validation, serialization"]
        A["Application / service layer: use cases, orchestration, transactions, authorization"]
        D["Domain layer: entities, business rules, invariants"]
        R["Data access layer: repositories, ORM, queries, external clients"]
        P --> A --> D
        A --> R
        D -.-> R
    end
    R --> DB[("Database / external systems")]
```
*Dependencies flow downward. Higher layers know about lower ones, never the reverse.*

| Layer | Responsibility | Knows about | Must not |
|---|---|---|---|
| **Presentation** (controller, route handler, GraphQL resolver) | Parse HTTP, validate input shape, call a service, map result to a response and status code | Services, DTOs | Contain business rules; run SQL |
| **Application / service** | Implement use cases ("place order"); coordinate repositories; manage transaction boundaries; authorisation checks | Domain, repositories | Touch `req`/`res`; know about HTTP status codes |
| **Domain** | Entities, value objects, business invariants ("an order cannot ship unpaid") | Nothing external (ideally) | Depend on frameworks or the database |
| **Data access** (repository, DAO) | Persist and load aggregates; translate between rows and objects; hide the query language | Database, ORM | Contain business decisions |

Many teams merge domain and service layers into a three-layer design (controller, service, repository). That is fine; the key is the separation of **transport**, **logic** and **persistence**.

## A concrete Node.js example

```js
// presentation: orders.controller.js
async function createOrder(req, res, next) {
  try {
    const input = parseCreateOrder(req.body);           // validation of shape -> 400 on error
    const order = await orderService.placeOrder(req.user.id, input);
    res.status(201).json(toOrderDto(order));
  } catch (err) { next(err); }                           // central error handler maps domain errors to HTTP
}

// application: order.service.js (no knowledge of HTTP)
class OrderService {
  constructor({ orders, products, db }) { Object.assign(this, { orders, products, db }); }

  async placeOrder(userId, { items }) {
    return this.db.transaction(async (tx) => {           // the service owns the transaction boundary
      const priced = [];
      for (const { productId, qty } of items) {
        const p = await this.products.getForUpdate(productId, tx);
        if (!p || p.stock < qty) throw new OutOfStockError(productId);
        priced.push({ productId, qty, unitPrice: p.price });
        await this.products.decrementStock(productId, qty, tx);
      }
      return this.orders.insert({ userId, lines: priced, status: 'PENDING' }, tx);
    });
  }
}

// data access: order.repository.js (SQL lives only here)
class OrderRepository {
  async insert(order, tx) {
    const { rows } = await tx.query(
      'INSERT INTO orders (user_id, status) VALUES ($1, $2) RETURNING id',
      [order.userId, order.status]);
    /* insert lines ... */
    return { ...order, id: rows[0].id };
  }
}
```

Because the service receives its collaborators through the constructor (dependency injection by hand), unit tests can pass fake repositories and run without a database. The controller can be tested by mocking the service. Central error handling ([request validation and error handling](/chapters/request-validation-error-handling)) converts `OutOfStockError` to a 409 in one place instead of each handler guessing.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant Ctl as Controller
    participant S as OrderService
    participant R as OrderRepository
    participant DB as Database
    C->>Ctl: POST /orders
    Ctl->>Ctl: validate payload shape
    Ctl->>S: placeOrder(userId, items)
    S->>R: begin transaction, load products
    R->>DB: SELECT ... FOR UPDATE
    DB-->>R: rows
    S->>S: apply rules (stock, pricing)
    S->>R: insert order
    R->>DB: INSERT
    S-->>Ctl: Order
    Ctl-->>C: 201 + DTO
```

## Strict vs relaxed layering, and where rules go

- **Strict** (closed layers): a layer may only call the one immediately below. Maximises isolation, but creates pass-through methods (a controller calls a service method that only delegates to a repository).
- **Relaxed** (open layers): a layer may call any lower layer. Fewer wrappers, more coupling. Reasonable for simple reads: a controller calling a read-only query function directly for a list endpoint is pragmatic (a light form of [CQRS](/chapters/cqrs)).

Where does validation go? Three kinds:

1. **Shape validation** (is `qty` a positive integer?): presentation layer.
2. **Business rules** (is there stock? is the coupon valid?): service/domain.
3. **Integrity constraints** (unique email, foreign keys): the database, as the final safety net. See [data modeling and schema design](/chapters/data-modeling-schema-design).

## Layers vs tiers

A **layer** is a logical separation in code; a **tier** is a physical deployment unit. A three-layer app can run as one process (single tier) or as web server, app server and database (three tiers). Layered architecture does not imply microservices; a [monolith](/chapters/monolith-vs-microservices) is normally layered inside.

## Slicing: horizontal layers vs vertical features

Package-by-layer (`controllers/`, `services/`, `repositories/`) scales poorly: adding a feature touches four directories, and every feature shares each folder. **Package-by-feature** (`orders/`, `payments/`, `catalog/`, each with its own controller, service and repository) keeps related code together and is the stepping stone to a [modular monolith](/chapters/modular-monolith): layers inside each module, explicit public interfaces between modules.

## Limitations and where it hurts

- **Anemic domain model.** Entities become bags of getters/setters; all logic sits in services (Martin Fowler's "AnemicDomainModel"). Fine for CRUD, a smell for rich domains, where behaviour belongs on the entities (see [DDD](/chapters/domain-driven-design)).
- **Database-centric.** The domain depends on the data layer, so business logic is shaped by tables and the ORM. The dependency inversion of hexagonal/clean architecture reverses this: the domain defines a repository interface and the data layer implements it.
- **Leaky abstractions.** ORM entities used as API responses expose columns, lazy-loading and N+1 issues ([N+1 problem](/chapters/n-plus-one-query-problem)); lazy loading across layers causes surprising queries in the controller.
- **Pass-through boilerplate.** Layers that only forward calls add noise.
- **"Big ball of layers".** Services call each other in circles; god-service classes accumulate thousands of lines.
- **Cross-cutting concerns** (logging, auth, transactions, metrics) cut across layers; handle with middleware, decorators or interceptors rather than copy-paste.

## Real-world examples

- **Spring Boot** apps conventionally use `@RestController` -> `@Service` -> `@Repository`, with the framework's DI wiring.
- **NestJS** formalises controllers, providers (services) and modules; **Express** apps typically adopt the same shape by convention.
- **Ruby on Rails / Django** are MVC variants: models there are active-record style (data access fused with domain), a pragmatic shortcut that works well until logic grows, when teams add service objects.
- **Enterprise "n-tier"** (Microsoft's N-tier guidance, Fowler's *Patterns of Enterprise Application Architecture*) popularised presentation, domain and data source layers.
- Many companies start with a layered monolith (e.g. Shopify's modular monolith in Rails, Stack Overflow's few-server layered .NET app) and add structure where it hurts rather than adopting a heavy architecture upfront.

## Trade-offs

| Benefit | Cost |
|---|---|
| Familiar; everyone knows where code goes | Boilerplate for simple CRUD |
| Testable in isolation via fakes at layer boundaries | Pass-through layers; changes ripple through all layers for a new field |
| Swap persistence or presentation tech | Rarely done in practice; abstraction cost is paid regardless |
| Clear ownership for large teams | Package-by-layer makes features hard to find |
| Low conceptual overhead | Encourages anemic models and database-driven design |

Rule of thumb: for CRUD-heavy apps with simple rules, three layers is plenty. For complex rules, invert the dependency so the domain is at the centre ([clean/hexagonal](/chapters/clean-hexagonal-architecture)). For scaling teams, slice by feature into a modular monolith first.

## Common pitfalls

- **Business logic in controllers** (fat controllers) or in SQL/stored procedures nobody tests.
- **HTTP types leaking down**: passing `req` into a service ties logic to Express and makes it untestable. Pass plain data.
- **Transactions in the wrong layer**: opening a transaction in the repository per call means a use case spanning two repositories cannot be atomic. The service (use case) owns the boundary.
- **Returning ORM entities from the API**: couples the public contract to the schema and leaks fields (password hashes). Map to DTOs.
- **Skipping layers inconsistently**, so nobody knows the convention.
- **Circular dependencies** between services; extract a shared lower-level service or introduce events.
- **Mocking everything**: tests that verify only that mocks were called prove little. Test services against a real database in some integration tests.
- **Over-abstraction**: an interface and implementation for every class when only one implementation will ever exist.

## Interview questions

### Q: What is layered architecture and what are the typical layers?

Code organised into horizontal layers with one-way dependencies: presentation (HTTP handling, validation of input shape), application/service (use cases, transactions), domain (entities and rules), and data access (repositories, ORM). Each layer depends only on the layers below, which separates concerns and makes testing and change easier.

### Q: What is the difference between a layer and a tier?

A layer is a logical grouping of code; a tier is a physically separate deployment unit (process or machine). A single deployable can have three layers and one tier.

### Q: Where should business logic, validation and transactions live?

Business rules in the service/domain layer; shape validation at the edge (controller or middleware); integrity constraints in the database as a backstop; transaction boundaries in the service layer so a use case spanning repositories is atomic.

### Q: What is an anemic domain model and is it always bad?

Entities that only hold data with no behaviour, while services hold all logic. It is acceptable for CRUD-style apps where rules are trivial, and a smell when invariants are complex because rules get scattered and duplicated across services. A rich model puts invariants on the entity so they cannot be bypassed.

### Q: Layered vs hexagonal/clean architecture?

In classic layering, dependencies point down to the database, so the domain depends on persistence. Hexagonal/clean architecture inverts this: the domain defines ports (interfaces) and infrastructure adapters implement them, so dependencies point inward to the domain. The result is a domain that is testable without any I/O and infrastructure that is swappable, at the cost of more indirection.

### Q: How do you test a layered backend?

Unit-test services with fake repositories; unit-test controllers with a mocked service (or via an HTTP test client); integration-test repositories against a real database (containers); and add a few end-to-end tests through the HTTP layer. Prefer fewer mocks and more real-database tests for data-heavy logic.

### Q: How do you structure folders: by layer or by feature?

Prefer by feature (module per business capability, each containing its own layers). Package-by-layer scatters related files; by feature localises change and makes a later extraction into a service or a [modular monolith](/chapters/modular-monolith) easier.

### Q: How do you handle cross-cutting concerns in a layered system?

With middleware (authentication, request logging, rate limiting), decorators/interceptors, a central error handler, and context propagation (request IDs through async local storage in Node.js) instead of repeating the code in each layer.

### Q: Your service layer has 3000-line classes. What do you do?

Split by use case (one class or function per use case, e.g. `PlaceOrder`), move invariants into domain objects, extract collaborators for distinct concerns (pricing, notifications), and organise by feature. Look for hidden bounded contexts that should become modules.

## Further reading

- Martin Fowler, *Patterns of Enterprise Application Architecture* (2002), "Layering" chapter and the "PresentationDomainDataLayering" article (martinfowler.com).
- Martin Fowler, "AnemicDomainModel" (2003).
- Mark Richards, *Software Architecture Patterns* (O'Reilly, 2015), "Layered Architecture".
- Robert C. Martin, "The Clean Architecture" (2012) and Alistair Cockburn, "Hexagonal Architecture" (2005).
- Eric Evans, *Domain-Driven Design* (2003), the "Layered Architecture" pattern.
- Microsoft Azure Architecture Center, "N-tier architecture style".

## Hands-on practice

Build a small Express-free Node.js API in strict layers (controller, service, repository) and then break the rules on purpose to see which layer each concern belongs to. The goal is to feel where validation, business rules and SQL belong.

### Setup

```bash
mkdir layers-lab && cd layers-lab && npm init -y >/dev/null && node --version   # Node.js 24
mkdir -p src/controllers src/services src/repositories test
```

An in-memory repository is enough. (Optional: `docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17` if you want a real DB.)

### Steps

1. Repository (`src/repositories/todo-repo.js`): `insert`, `findById`, `listByUser`. Only storage logic, returns plain objects.
2. Service (`src/services/todo-service.js`): business rules (a user may have at most 5 open todos; titles are trimmed and non-empty). Throws domain errors such as `LimitReached`. It receives the repo as an argument.
3. Controller (`src/controllers/todo-controller.js`): parse the `node:http` request, call the service, translate domain errors to HTTP status codes (400, 409, 404). No business rules here.
4. Write `node:test` tests for the service with a fake repo (no HTTP), and one test of the controller with a fake service.
5. Break a rule: import the repo straight from the controller. Note what you can no longer test without storage.
6. Put the 5-todo rule in the controller instead and add a second entry point (a small CLI script that calls the service). Observe the rule getting bypassed.
7. Revert both experiments and write three sentences on what you learned.

### Done when

- [ ] Service tests run without HTTP and without a database.
- [ ] Each rule lives in exactly one layer and the dependency arrows only point downward.
- [ ] You can show the bypass from step 6 and explain why it is a layering bug.
- [ ] Error-to-status mapping appears only in the controller.

### Stretch

- Reorganize the same code by feature (`todos/`, `users/`) rather than by layer and compare the diff in files touched for one new feature.
