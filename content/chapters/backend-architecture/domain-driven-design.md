---
title: Domain-Driven Design (DDD)
slug: domain-driven-design
category: backend-architecture
order: 10
must: false
xp: 10
summary: Model software around the business domain using a shared language, bounded contexts and aggregates, so complex rules stay in one place and service boundaries follow the business.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Domain-Driven Design** (Eric Evans, *Domain-Driven Design*, 2003) is an approach for software with complicated business rules: build the model together with domain experts, and make the code express that model.
- **Strategic design** (the part that matters most): a **ubiquitous language** shared by developers and experts, **bounded contexts** inside which each term has exactly one meaning, and a **context map** describing how contexts relate.
- **Tactical design** (building blocks inside one context): **entities**, **value objects**, **aggregates** (consistency boundaries with a single root), **repositories**, **domain services**, **domain events**, **factories**.
- Bounded contexts are the best-known guide to where [microservice](/chapters/monolith-vs-microservices) or [module](/chapters/modular-monolith) boundaries should go.
- DDD pays off in complex domains. For simple CRUD, it is expensive ceremony.

## Why DDD exists

Most project failures in business software are not technical, they are misunderstandings: the code says `Customer`, sales means a prospect, billing means a paying account, support means a person who emailed. A single `Customer` class with 80 fields tries to satisfy all three, and every change breaks someone. DDD attacks this by making language and boundaries explicit.

## Strategic design

### Ubiquitous language

One vocabulary used in conversations, documents, tests and code. If experts say "a shipment is *dispatched*", the method is `shipment.dispatch()`, not `setStatus(3)`. When the language and the code diverge, the code is wrong or the model is wrong, and you fix it. The language is only unique **within a bounded context**.

### Domains and subdomains

Split the business into subdomains and decide where to invest:

| Type | Meaning | Strategy |
|---|---|---|
| **Core** | What makes the business special and competitive (pricing engine at an insurer, matching at a ride-hailing app) | Best people, deep modelling, build in-house |
| **Supporting** | Necessary but not differentiating (inventory admin) | Simpler model, maybe build |
| **Generic** | Solved problems (auth, email, payments) | Buy or use open source |

This is a prioritisation tool: do not spend DDD effort on a generic subdomain.

### Bounded context

A **bounded context** is the explicit boundary within which a model and its language apply. The same word can be different models in different contexts.

```mermaid
flowchart LR
    subgraph Sales["Sales context"]
        SC["Customer: name, leads, quotes"]
    end
    subgraph Billing["Billing context"]
        BC["Customer: legal entity, tax id, payment terms"]
    end
    subgraph Shipping["Shipping context"]
        SH["Recipient: address, delivery window"]
    end
    Sales -- "OrderPlaced event (published language)" --> Billing
    Sales -- "OrderPlaced event" --> Shipping
    Billing -- "InvoicePaid event" --> Shipping
```

*Each context owns its own model of "the customer" and its own data. They share identifiers and exchange events, not classes or tables.*

A bounded context is a **linguistic and model boundary**; it is usually owned by one team and often (not always) maps to one deployable service or module. A service and a context are not the same thing: one context can contain several services, and in a modular monolith several contexts live in one deployment.

### Context map and integration patterns

The **context map** documents relationships between contexts. Common patterns:

- **Shared kernel**: two contexts share a small piece of model and code, by agreement. High coupling, use sparingly.
- **Customer / supplier**: upstream supplies what downstream needs; downstream's needs influence upstream's plan.
- **Conformist**: downstream accepts the upstream model as it is.
- **Anti-corruption layer (ACL)**: downstream translates the upstream (often legacy) model into its own, so foreign concepts do not leak in. Essential when integrating with a legacy system or third-party API.
- **Open host service + published language**: upstream offers a well-documented stable protocol (for example a versioned event schema) for many consumers.
- **Separate ways**: no integration; duplicate rather than couple.
- **Partnership**: two teams succeed or fail together and coordinate.

```js
// Anti-corruption layer: translate a legacy CRM payload into our own model
function toBillingCustomer(crm) {
  return {
    id: String(crm.CUST_ID),
    legalName: crm.CUST_NM.trim(),
    taxId: crm.TAX_NO || null,
    paymentTermsDays: crm.PT === 'N30' ? 30 : 0,
  };
}
```

## Tactical design

```mermaid
classDiagram
    class Order {
      <<Aggregate root>>
      +OrderId id
      +Status status
      +addLine(sku, qty, price)
      +place()
    }
    class OrderLine {
      <<Entity>>
      +Sku sku
      +int qty
    }
    class Money {
      <<Value object>>
      +int amountCents
      +string currency
    }
    class OrderRepository {
      <<Repository>>
      +findById(id)
      +save(order)
    }
    Order "1" *-- "many" OrderLine
    OrderLine --> Money
    OrderRepository ..> Order
```

*Only the aggregate root is reachable from outside; the repository loads and saves whole aggregates.*

**Entity**: defined by identity, not attributes; it has a lifecycle. Two orders with identical contents are still different orders (`id` decides equality).

**Value object**: defined by its attributes, immutable, no identity. `Money(10, 'USD')` equals any other `Money(10, 'USD')`. Operations return new values. They carry validation (an `Email` that cannot be constructed invalid) and kill "primitive obsession".

```js
class Money {
  constructor(cents, currency) {
    if (!Number.isInteger(cents)) throw new Error('cents must be an integer');
    Object.freeze(Object.assign(this, { cents, currency }));
  }
  add(o) {
    if (o.currency !== this.currency) throw new Error('Currency mismatch');
    return new Money(this.cents + o.cents, this.currency);
  }
  equals(o) { return o.cents === this.cents && o.currency === this.currency; }
}
```

**Aggregate**: a cluster of entities and value objects treated as one unit for data changes, with one **aggregate root** as the only entry point. The aggregate enforces its **invariants** (rules that must always hold, such as "an order's total never exceeds the customer's credit limit") inside a single transaction. Rules of thumb (Vaughn Vernon):

1. Model true invariants inside aggregate boundaries; keep aggregates **small**.
2. Reference other aggregates **by identity** (`customerId`), not by object reference.
3. **One transaction modifies one aggregate.** Consistency between aggregates is eventual, achieved with domain events.
4. Outside code holds a reference only to the root.

```js
class Order {
  #lines = []; #status = 'draft';
  constructor(id, customerId) { this.id = id; this.customerId = customerId; this.events = []; }
  addLine(sku, qty, price) {
    if (this.#status !== 'draft') throw new Error('Order is closed');
    if (qty <= 0) throw new Error('qty must be positive');
    this.#lines.push({ sku, qty, price });
  }
  place() {
    if (this.#lines.length === 0) throw new Error('Cannot place an empty order');
    this.#status = 'placed';
    this.events.push({ type: 'OrderPlaced', orderId: this.id, customerId: this.customerId });
  }
}
```

**Domain event**: a fact that happened, named in the past tense (`OrderPlaced`). Other aggregates and contexts react to it. To publish reliably alongside the state change, use the [transactional outbox](/chapters/transactional-outbox); multi-step workflows across aggregates or services use a [saga](/chapters/saga-pattern).

**Repository**: a collection-like interface for loading and saving aggregates, hiding persistence. It is an outbound port in [hexagonal architecture](/chapters/clean-hexagonal-architecture). One repository per aggregate root, not per table.

**Domain service**: a stateless operation that does not naturally belong to one entity (`TransferFunds(from, to, amount)`). Not to be confused with an application service, which orchestrates use cases and transactions without holding business rules.

**Factory**: encapsulates complex creation so aggregates are always born valid.

## Putting it together in a service

Typical flow of a command: an adapter receives a request, the application service loads the aggregate through the repository, calls a domain method that enforces invariants and records events, saves the aggregate in one transaction (with the events in an outbox), and returns. Reads for screens often bypass the aggregates with simple query models, which leads to [CQRS](/chapters/cqrs), and some teams persist aggregates as event streams, which is [event sourcing](/chapters/event-sourcing). Neither is required by DDD.

## Event Storming: finding the model

A common workshop technique (Alberto Brandolini): domain experts and developers put orange sticky notes for domain events on a long timeline (`OrderPlaced`, `PaymentFailed`), then add commands, actors, aggregates and policies. Clusters of events with different vocabularies hint at bounded context boundaries. It is cheap, visual, and surfaces disagreements early.

## Real-world examples

- **Uber** described its move to *Domain-Oriented Microservice Architecture* (2020): hundreds of microservices grouped into domains with gateways, to tame coupling.
- **Banking and insurance** are classic DDD territory: policy, claim, underwriting and billing contexts have genuinely different models of "customer" and "policy", and legacy cores are wrapped with anti-corruption layers.
- **E-commerce**: Catalog, Cart, Ordering, Payment, Shipping as contexts. Microsoft's *eShopOnContainers* reference application demonstrates this, with Ordering using aggregates and domain events.
- **Splitting a monolith**: teams use bounded contexts found through Event Storming to choose the first service to extract, rather than slicing by technical layer.

## Trade-offs

| Benefit | Cost |
|---|---|
| Code speaks the business language; fewer misunderstandings | Requires continuous access to domain experts |
| Contexts give principled module and service boundaries | Learning curve and vocabulary overhead |
| Aggregates keep invariants enforced in one place | Small aggregates mean eventual consistency and extra messaging |
| Strategic investment goes to the core domain | Overkill for CRUD or generic subdomains |
| Domain model is testable without infrastructure | Mapping between model, persistence and API |

## Common pitfalls

1. **Using only the tactical patterns.** Teams add repositories and value objects but skip ubiquitous language and bounded contexts, which are the valuable half. "DDD-lite" becomes folders named `entities` and `services`.
2. **One enterprise-wide model.** A single canonical `Customer` shared everywhere is the opposite of bounded contexts.
3. **Aggregates too big.** Putting `Customer` with all orders, addresses and invoices in one aggregate causes contention, huge loads and lock conflicts. Split by invariant.
4. **Navigating object graphs across aggregates**, or one transaction updating several aggregates, couples boundaries and kills scalability.
5. **Anemic domain model**: entities are data holders, all logic is in services. This is the anti-pattern Martin Fowler named.
6. **Applying DDD to a generic or simple subdomain.** Spend the effort in the core domain only.
7. **Context equals microservice dogma**, or the reverse: a service per entity. Contexts first, deployment second.
8. **Domain events used as remote procedure calls**, with events that carry commands ("DoThis") or chains that nobody can follow.

## Interview questions

### Q: What is a bounded context and why does it matter?

A boundary within which a particular domain model and its ubiquitous language are valid and consistent. The same term (customer, product) may mean different things in different contexts, and trying to unify them into one model produces a bloated, conflicted design. Bounded contexts give teams autonomy, define integration points, and are the best starting point for choosing service or module boundaries.

### Q: Entity versus value object?

An entity has a persistent identity and lifecycle, and is compared by id (a user, an order). A value object has no identity, is immutable and is compared by its attributes (money, address, date range). Prefer value objects where possible: they are simpler to reason about, safe to share and validate themselves.

### Q: What is an aggregate and what rules govern it?

A consistency boundary: a cluster of objects with one root through which all changes pass, enforcing invariants within one transaction. Keep it small, reference other aggregates by id, modify one aggregate per transaction, and use eventual consistency (domain events) across aggregates.

### Q: How does DDD relate to microservices?

Bounded contexts suggest where to cut services: each service should sit inside one context and own its data, so models do not leak. DDD does not require microservices; a [modular monolith](/chapters/modular-monolith) with one module per context is often the better first step. Services drawn without domain analysis tend to become a distributed monolith.

### Q: What is an anti-corruption layer?

A translation layer at a context boundary that converts a foreign model (legacy system, third-party API, upstream context) into the local model, so the local domain stays clean and changes upstream are absorbed in one place. Implemented as an adapter, facade or translator service.

### Q: Domain service vs application service?

A domain service holds business logic that spans several entities or does not fit one (it is part of the domain model, stateless). An application service coordinates a use case: loads aggregates, calls domain methods, manages transactions and publishes events, with no business rules of its own.

### Q: How do you keep consistency between two aggregates?

Do not use a single big transaction. Aggregate A commits and emits a domain event (reliably, via an outbox); a handler updates aggregate B in its own transaction. Make handlers idempotent, accept the delay, and use a saga with compensation if a multi-step process can fail midway.

## Further reading

- Eric Evans, *Domain-Driven Design: Tackling Complexity in the Heart of Software* (2003).
- Vaughn Vernon, *Implementing Domain-Driven Design* (2013) and "Effective Aggregate Design" (2011).
- Eric Evans, "Domain-Driven Design Reference" (free summary, 2015).
- Alberto Brandolini, *Introducing EventStorming* (2021).
- Martin Fowler, "BoundedContext", "AnemicDomainModel" (martinfowler.com).
- Uber Engineering, "Introducing Domain-Oriented Microservice Architecture" (2020).

## Hands-on practice

Produce a real DDD artifact for a domain you pick (for example an online bookstore with ordering, payments, shipping and catalog): a context map, a ubiquitous-language glossary and one aggregate implemented in code with its invariants. It exercises strategic and tactical design together.

### Setup

```bash
mkdir ddd-lab && cd ddd-lab && node --version   # Node.js 24
touch context-map.md glossary.md order.js order.test.js
```

### Steps

1. Do a 20-minute solo event storming on paper or in `context-map.md`: list domain events in past tense (`OrderPlaced`, `PaymentCaptured`, `ParcelShipped`), in time order.
2. Group the events into bounded contexts and draw the context map (a Mermaid diagram in `context-map.md` is fine). Label each relationship (upstream/downstream, customer-supplier, anti-corruption layer, shared kernel).
3. In `glossary.md`, pick one word that means different things in two contexts (for example "Product" in Catalog vs Shipping) and write each context's definition.
4. Implement an `Order` aggregate root in `order.js`: a private list of lines, `addLine`, `place`, and invariants (cannot place an empty order, cannot change lines after placing, max quantity per line). All changes go through the root, which records domain events.
5. Add a `Money` value object (immutable, equality by value, rejects mixing currencies).
6. Write `order.test.js` with `node:test`: each invariant has a test, and `place()` records exactly one `OrderPlaced` event.
7. Write down which other aggregates reference `Order` by ID only, and why.

### Done when

- [ ] Every event is assigned to exactly one context and each context has one clear responsibility.
- [ ] The glossary shows one term with two context-specific meanings.
- [ ] No code path mutates an order's lines without going through the root's methods.
- [ ] `node --test` is green with one test per invariant.

### Stretch

- Add an anti-corruption layer function that translates a legacy payment payload into your `Money` and `Payment` terms.
