---
title: Saga Pattern
slug: saga-pattern
category: distributed-systems
order: 7
must: true
xp: 20
summary: Keep a business transaction consistent across services without a distributed lock or 2PC, by chaining local transactions and undoing completed steps with compensating actions.
readingMinutes: 20
exercises: []
---

## TL;DR

- A **saga** is a business transaction split into a sequence of **local transactions**, one per service. Each commits on its own. If step *k* fails, the saga runs **compensating transactions** for steps *k-1 ... 1* to semantically undo them.
- It exists because in a database-per-service world you cannot have one ACID transaction across services, and [two-phase commit](/chapters/two-phase-commit) is blocking, slow and unsupported by most message brokers and SaaS APIs.
- Sagas give **atomicity-ish** (all steps eventually done, or all compensated) and **consistency**, but **not isolation**: other requests can see intermediate states. You design around that with semantic locks, commutative updates and reread-before-write.
- Two coordination styles: **choreography** (services react to each other's events) and **orchestration** (a central coordinator tells each service what to do). Orchestration scales better in complexity; choreography is simpler for 2-3 steps.
- Every step and every compensation must be **idempotent** and retryable, and the saga's state change plus its outgoing message must be atomic (use the [transactional outbox](/chapters/transactional-outbox)).
- Interview one-liner: "A saga trades isolation for availability: you commit each step locally, and if something fails you compensate instead of rolling back."

## The problem: no transaction spans services

In a monolith, "place an order" is one database transaction: insert the order, decrement stock, record the payment. Either all of it commits or none does ([ACID](/chapters/acid-transactions)).

Split that into an Order service, Inventory service and Payment service, each with its own database (the usual consequence of [microservices](/chapters/monolith-vs-microservices)), and there is no single transaction any more. A failure halfway leaves the system in a state nobody intended: stock reserved, card declined, order stuck in limbo.

Your options:

| Option | Problem |
|--------|---------|
| Ignore it, call services in sequence | Partial failures leave inconsistent data. |
| One shared database | Defeats service independence; couples schemas and deployments. |
| [2PC / XA](/chapters/two-phase-commit) | Holds locks across services while waiting on the slowest participant; coordinator is a single point of failure; many resources (Kafka, HTTP APIs, Stripe) cannot participate. |
| **Saga** | Eventually consistent, no cross-service locks, works over async messaging and plain HTTP. Costs: complexity and no isolation. |

The saga idea comes from Hector Garcia-Molina and Kenneth Salem's 1987 paper on long-lived transactions: instead of holding locks for a long transaction, break it into short ones and define a compensation for each.

## Anatomy of a saga

A saga is defined by:

1. An ordered list of **steps**, each a local ACID transaction in one service.
2. For each step except the last pivot-and-after ones, a **compensating transaction** that undoes its business effect.
3. A rule for what to do on failure: **backward recovery** (compensate everything done so far) or **forward recovery** (retry until it succeeds).

Example: **Place order**

| # | Step (service) | Compensation |
|---|----------------|--------------|
| 1 | Create order in `PENDING` (Order) | Mark order `CANCELLED` |
| 2 | Reserve stock (Inventory) | Release stock |
| 3 | Charge card (Payment) | Refund |
| 4 | Create shipment (Shipping) | Cancel shipment |
| 5 | Mark order `CONFIRMED` (Order) | none (end) |

```mermaid
sequenceDiagram
    autonumber
    participant O as Order service
    participant I as Inventory service
    participant P as Payment service
    O->>O: T1 create order PENDING
    O->>I: reserve stock
    I-->>O: stock reserved (T2)
    O->>P: charge card
    P-->>O: card declined
    Note over O: Failure at T3, start backward recovery
    O->>I: C2 release stock
    I-->>O: released
    O->>O: C1 mark order CANCELLED
```
*Figure: a saga fails at the payment step, so the earlier steps are compensated in reverse order.*

### Compensation is not rollback

A rollback erases history as if nothing happened. A compensation is a **new forward transaction** that counteracts the earlier one, and the original is still visible and was possibly acted upon.

- Refund after charge: the customer may have already received a "payment received" email, and the bank statement shows both lines.
- Cancelling an email is impossible; the compensation is a second "sorry, please ignore" email.
- Some actions **cannot** be compensated (sending a physical package, notifying a third party). Put those last, after everything that can fail.

### Types of steps (from Chris Richardson's model)

| Type | Meaning | Needs compensation? |
|------|---------|---------------------|
| **Compensable** | Can be undone, e.g. reserve stock, create pending order. | Yes |
| **Pivot** | The go/no-go point. If it succeeds, the saga will run to completion; if it fails, the saga compensates. Often the payment capture or the point of no return. | No (it is the decision) |
| **Retryable** | After the pivot; guaranteed to eventually succeed with retries (send confirmation, create shipment record). | No, just retry |

Order the steps as: compensable steps first, then the pivot, then retryable steps. This keeps compensations simple, because once the pivot commits you only move forward.

## Choreography: services react to events

No central brain. Each service does its local transaction, publishes an event, and other services subscribe.

```mermaid
flowchart LR
    O1[Order: create PENDING] -->|OrderCreated| I1[Inventory: reserve stock]
    I1 -->|StockReserved| P1[Payment: charge card]
    P1 -->|PaymentSucceeded| O2[Order: mark CONFIRMED]
    P1 -.->|PaymentFailed| I2[Inventory: release stock]
    I2 -.->|StockReleased| O3[Order: mark CANCELLED]
```
*Figure: choreographed order saga; solid arrows are the happy path, dashed arrows are compensation events.*

**Pros**
- No single coordinator to build or scale; loosely coupled.
- Natural fit with [event-driven architecture](/chapters/event-driven-architecture).
- Great for 2-4 step flows.

**Cons**
- The workflow is **implicit**: no single place describes it. To understand "what happens when an order is placed" you chase subscriptions across repos.
- **Cyclic dependencies** creep in (Order listens to Payment, Payment listens to Order).
- Hard to answer "what state is order 42's saga in?"
- Adding a step means touching several services.

## Orchestration: a coordinator drives the flow

A saga **orchestrator** (a class, a state machine, or a workflow engine) sends commands to participants and reacts to replies. Participants only know their own command/reply contract.

```mermaid
stateDiagram-v2
    [*] --> OrderCreated
    OrderCreated --> StockReserved: reserve ok
    OrderCreated --> Cancelled: reserve failed
    StockReserved --> PaymentCharged: charge ok
    StockReserved --> ReleasingStock: charge failed
    ReleasingStock --> Cancelled: stock released
    PaymentCharged --> Completed: shipment ok
    PaymentCharged --> Refunding: shipment failed permanently
    Refunding --> ReleasingStock: refunded
    Completed --> [*]
    Cancelled --> [*]
```
*Figure: orchestrator state machine, persisted after every transition so it can resume after a crash.*

**Pros**
- The whole workflow lives in one place; easy to read, test, monitor and change.
- No cyclic dependencies; participants do not know about each other.
- Simple status queries ("which step is order 42 at?").

**Cons**
- The orchestrator is an extra component to build, scale and keep available (it must persist state; it is not a single point of failure if state is in a database and any instance can resume).
- Risk of a "god service" that absorbs business logic that belongs in participants. Keep it to sequencing and decisions, not domain rules.

**Rule of thumb:** choreography for short, stable, 2-4 step flows; orchestration once you have branching, timeouts, many steps, or need visibility. Workflow engines such as Temporal, AWS Step Functions, Camunda/Zeebe and Netflix Conductor are orchestration products with durable state, timers and retries built in.

## Reliability requirements: what makes sagas actually work

### 1. Atomic "update state + send message" (outbox)

After a local transaction commits you must publish the next event or command. If the service crashes between commit and publish, the saga stalls forever; if it publishes then crashes before commit, you announce something that never happened. This is the dual-write problem. Solve with the [transactional outbox](/chapters/transactional-outbox): write the message into an `outbox` table in the same transaction, and a relay (polling or [CDC](/chapters/change-data-capture)) publishes it.

### 2. Idempotent participants

Brokers deliver **at least once** ([delivery guarantees](/chapters/delivery-guarantees-idempotent-consumers)), and orchestrators retry on timeout. Every command and compensation can arrive twice. Use a unique saga-and-step id as an [idempotency key](/chapters/idempotency):

```js
// Inventory service: reserve is idempotent per (sagaId, step)
async function reserveStock(db, { sagaId, sku, qty }) {
  return db.tx(async (tx) => {
    const seen = await tx.query(
      'SELECT 1 FROM processed_commands WHERE saga_id=$1 AND step=$2',
      [sagaId, 'RESERVE']
    );
    if (seen.rowCount) return { status: 'ALREADY_DONE' };

    const r = await tx.query(
      'UPDATE stock SET available = available - $2 WHERE sku=$1 AND available >= $2',
      [sku, qty]
    );
    if (!r.rowCount) return { status: 'OUT_OF_STOCK' };

    await tx.query(
      'INSERT INTO processed_commands(saga_id, step) VALUES ($1,$2)',
      [sagaId, 'RESERVE']
    );
    return { status: 'RESERVED' };
  });
}
```

### 3. Compensations must be idempotent, commutative with late arrivals, and retried until they succeed

A compensation that fails is a serious problem: you cannot "compensate the compensation". So it is retried indefinitely (with backoff), and finally escalated to a human via a [dead-letter queue](/chapters/dead-letter-queue) or an alert. Also handle the **out-of-order case**: a "release stock" compensation can arrive *before* the "reserve stock" command it compensates (network reordering, retries). The participant should record "reservation cancelled" so a late reserve is rejected instead of leaking stock.

### 4. Persist saga state

An orchestrator is a durable state machine:

```js
// Minimal orchestrator sketch
const steps = [
  { name: 'reserveStock', run: (c) => inventory.reserve(c), undo: (c) => inventory.release(c) },
  { name: 'chargeCard',   run: (c) => payment.charge(c),   undo: (c) => payment.refund(c) },
  { name: 'createShipment', run: (c) => shipping.create(c), undo: (c) => shipping.cancel(c) },
];

async function runSaga(store, sagaId, ctx) {
  let state = (await store.load(sagaId)) ?? { next: 0, status: 'RUNNING' };

  // forward phase
  while (state.status === 'RUNNING' && state.next < steps.length) {
    try {
      await steps[state.next].run({ ...ctx, sagaId });   // idempotent by sagaId
      state.next++;
      await store.save(sagaId, state);                    // persist after each step
    } catch (err) {
      state.status = 'COMPENSATING';
      await store.save(sagaId, state);
    }
  }
  // backward phase: undo completed steps in reverse order, retry forever
  while (state.status === 'COMPENSATING' && state.next > 0) {
    await retryForever(() => steps[state.next - 1].undo({ ...ctx, sagaId }));
    state.next--;
    await store.save(sagaId, state);
  }
  if (state.status === 'COMPENSATING') state.status = 'ABORTED';
  else state.status = 'COMPLETED';
  await store.save(sagaId, state);
  return state.status;
}
```

(A real implementation persists `next` *before* calling the step or relies on idempotency so a crash between "run" and "save" just replays the step safely.)

## The isolation problem (the "I" is missing)

A saga is ACD without I. Between local transactions, other transactions see partial results:

- **Lost update**: saga A reads an order, saga B changes it, A overwrites B (and compensation overwrites again).
- **Dirty read**: another request reads stock that is "reserved" by a saga that will later be compensated, and makes a decision on data that disappears.
- **Non-repeatable read**: two reads inside the saga see different values.

Countermeasures (from the "Sagas" literature and Richardson's *Microservices Patterns*):

| Countermeasure | Idea |
|----------------|------|
| **Semantic lock** | A saga sets a flag like `order.state = PENDING` or `account.locked_by = sagaId`. Other transactions either fail, wait or treat the record specially. Released when the saga ends. |
| **Commutative updates** | Design operations so order does not matter (`debit`/`credit` instead of `set balance`). Compensations commute with other updates. |
| **Pessimistic view** | Reorder steps to minimise exposure of dirty reads (put the risky step first, so the "dirty" window is small). |
| **Reread value** | Before overwriting, re-read and verify the value is unchanged ([optimistic locking](/chapters/optimistic-vs-pessimistic-locking)). |
| **Version file** | Record operations per record and apply them in the right order even if they arrive out of order. |
| **By value** | Choose concurrency mechanism by risk: low-risk requests use sagas, high-value ones use distributed transactions. |

In practice most teams use the semantic lock: the `PENDING` state is the lock and also what the UI shows ("order processing").

## Saga vs the alternatives

| | Saga | [2PC](/chapters/two-phase-commit) |
|---|------|------|
| Atomicity | Eventual (via compensation) | Immediate (all-or-nothing) |
| Isolation | None; app-level countermeasures | Yes (locks held) |
| Blocking | No cross-service locks | Participants block while in-doubt |
| Latency | Sum of steps, async possible | Two round trips plus locks |
| Fits messaging / HTTP APIs | Yes | Rarely |
| Failure model | Compensate or retry | Coordinator crash can stall participants |
| Complexity | In application code | In infrastructure |

Related: [event sourcing](/chapters/event-sourcing) makes sagas natural (events are the log, compensations are new events), and a saga often sits behind [CQRS](/chapters/cqrs) read models that show "pending" states.

## Real-world examples

- **E-commerce checkout** (Amazon-like): reserve inventory, authorise payment, create shipment, confirm. Capturing money late (after stock is reserved) reduces refunds.
- **Travel booking**: book flight, hotel, car; if the car is unavailable, cancel hotel and flight. The classic textbook saga; cancellation often has fees, which shows compensation is business logic, not a technical rollback.
- **Uber/ride sharing**: match driver, authorise fare, start trip; if the driver cancels, release the authorisation and re-match.
- **Banking transfer between banks**: debit source, credit target; failure to credit triggers a reversal entry. Ledgers never delete rows, they add reversing ones, which is exactly the compensation mindset.
- **Workflow engines**: Temporal, AWS Step Functions (with `Catch` and compensation states), Netflix Conductor and Camunda are widely used to implement orchestrated sagas with durable timers and retries.

## Trade-offs

| Benefit | Cost |
|---------|------|
| No distributed locks; high availability | No isolation; dirty reads must be designed around |
| Works with brokers, HTTP and third-party APIs | You write and test every compensation by hand |
| Services stay independent | Debugging a flow across services is harder; needs correlation ids and [tracing](/chapters/logging-metrics-tracing) |
| Scales well | Eventual consistency visible to users ("pending" states) |
| Long-running flows (hours/days) are fine | Failure paths multiply: the compensation of a compensation does not exist |

When *not* to use a saga: if you can keep the data in one database and one transaction, do that. Do not split services just to need a saga. Also avoid sagas for operations where partial visible states are unacceptable (e.g. regulatory atomic settlements), unless you add strong semantic locks.

## Common pitfalls

1. **Treating compensation as rollback.** Customers see charge and refund; emails already went out. Design the user-visible semantics.
2. **Non-idempotent steps.** A redelivered "charge card" charges twice. Always key by saga id.
3. **Dual writes.** Updating the DB and publishing separately; use the outbox.
4. **Ignoring out-of-order messages.** Compensation arrives before the command, and the late command then executes and leaks a reservation.
5. **Wrong step order.** Putting a non-compensable step (send email, ship parcel) early. Put it after the pivot.
6. **No timeouts.** A participant that never replies stalls the saga forever. Orchestrators need per-step timeouts and a failure path.
7. **Compensation that can fail permanently**, with no alert or manual path. Plan for the human-in-the-loop.
8. **Orchestrator doing domain logic**, turning into a god service.
9. **Forgetting observability.** Log the saga id on every message; expose saga state for support staff.
10. **Using a saga where one local transaction would do.** Do not distribute what does not need distribution.

## Interview questions

**1. What is a saga and why not use 2PC?**
A saga is a sequence of local transactions with compensating actions for failure. 2PC holds locks across participants and blocks if the coordinator dies; it requires every resource to speak XA, which brokers and external APIs generally do not. Sagas stay available and loosely coupled but give up isolation.

**2. Choreography vs orchestration?**
Choreography: services publish and react to events; no central controller; simple for few steps but the flow is implicit and can get cyclic. Orchestration: a coordinator sends commands and tracks state; flow is explicit and observable at the cost of an extra component. Pick orchestration for complex flows.

**3. What happens if a compensating transaction fails?**
You retry it with backoff until it succeeds, since compensations must be idempotent and designed to eventually succeed. If it is permanently stuck, alert and route to manual resolution (DLQ, support tooling). There is no "compensation of the compensation".

**4. How do you make saga steps safe under retries and duplicates?**
Idempotency keys per saga and step, a processed-commands table written in the same local transaction as the business change, and an outbox so state change and outgoing message are atomic.

**5. Sagas lack isolation. Give an example anomaly and a fix.**
Two orders compete for the last item; order A has reserved it but its payment will fail, so B is told "out of stock" and the customer is lost (a dirty read). Fix with a semantic lock (reservation state), short reservation TTLs, or by telling B "pending, try again". Lost updates are fixed with reread-and-version checks.

**6. What is a pivot transaction?**
The step after which the saga is committed to completing. Before it, steps are compensable; after it, steps are retryable and must eventually succeed.

**7. Design a saga for a flight plus hotel booking.**
Orchestrator creates a booking `PENDING`, reserves the flight (compensation: cancel, may incur a fee), reserves the hotel (compensation: cancel), captures payment as the pivot, issues tickets (retryable). If hotel fails: cancel the flight, mark failed. Persist state after each step, use an idempotency key per step, and set a hold expiry on reservations so abandoned sagas free inventory.

**8. How do you recover after the orchestrator crashes?**
State is persisted in a database after each transition; on restart any instance loads in-flight sagas and resumes. Steps being idempotent means replaying the last one is safe.

**9. How do you observe a saga?**
Correlation id on every message, a saga-state table or workflow-engine UI, metrics on in-flight, compensating and stuck sagas, and alerts on sagas older than an SLA.

## Further reading

- Hector Garcia-Molina and Kenneth Salem, "Sagas" (SIGMOD 1987), the original paper.
- Chris Richardson, *Microservices Patterns*, chapter 4 "Managing transactions with sagas", and microservices.io/patterns/data/saga.html.
- Microsoft Azure Architecture Center: "Saga distributed transactions pattern" and "Compensating Transaction pattern".
- Temporal documentation: "Saga pattern made easy" and the AWS Step Functions saga workshop.
- Pat Helland, "Life beyond Distributed Transactions: an Apostate's Opinion".

## Hands-on practice

You will build an order saga with three steps (reserve stock, charge payment, create shipment), each with a compensating action, and inject failures at each step to see that the system always ends in a consistent state. This exercises orchestrated sagas, compensations and idempotent steps.

### Setup

- Node.js 24, no dependencies. Files: `saga.js`, `services.js`, `saga.test.js` (run with `node --test`).

### Steps

1. In `services.js`, create three in-memory services, each with `do(orderId)` and `undo(orderId)`. Stock tracks a quantity, payment tracks a balance, shipping tracks a list. Add a `failAt` option that makes a step throw.
2. Make every `do` and `undo` idempotent by keying on `orderId` (calling twice has the same effect as once).
3. In `saga.js`, write `runSaga(orderId, steps)` that runs steps in order, records each completed step in a log array, and on failure runs `undo` for the completed steps in reverse order.
4. Make a compensation failure retry up to 3 times with a short delay, then mark the saga `needs-attention` rather than silently dropping it.
5. Write tests that fail each of the three steps in turn and assert the final stock, balance and shipments equal their starting values.
6. Simulate a crash: persist the log to a JSON file after each step, kill the run midway, and write `recover()` which reads the log and continues compensating.

### Done when

- [ ] A successful run leaves stock reduced, payment charged and one shipment.
- [ ] Failing at any step leaves all services in their starting state.
- [ ] Running `undo` twice for the same order changes nothing the second time.
- [ ] `recover()` finishes an interrupted saga from the persisted log.

### Stretch

- Add a semantic lock (an `order pending` flag) and show what a concurrent reader sees mid-saga.
- Implement the same flow as choreography with `EventEmitter` and compare how hard it is to follow.
