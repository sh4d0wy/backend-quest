---
title: API Versioning
slug: api-versioning
category: api-design
order: 6
must: true
xp: 20
summary: Evolve a public API without breaking existing clients, by knowing what counts as a breaking change and choosing a versioning, deprecation and sunset strategy.
readingMinutes: 16
exercises: []
---

## TL;DR

- Once clients depend on your API, **you cannot change it freely**. Versioning is how you ship incompatible changes without breaking people you cannot see or contact.
- The best versioning strategy is **not needing a new version**: make additive, backward-compatible changes, require clients to be **tolerant readers**, and reserve new versions for real breaking changes.
- Breaking: removing or renaming fields, changing types or meaning, tightening validation, making optional input required, changing status codes or error shapes, changing defaults. Non-breaking: adding endpoints, adding optional request fields, adding response fields, adding enum values (if clients are tolerant).
- Where to put the version: **URI path** (`/v1/orders`, most common and visible), **header** (`Accept: application/vnd.example.v2+json` or `X-API-Version`), **query parameter** (`?version=2`), or **date-based per-account pinning** (Stripe: `Stripe-Version: 2024-06-20`).
- Versioning is a **lifecycle**: announce, support two versions in parallel, mark deprecated with `Deprecation` and `Sunset` headers, measure usage, give long notice, then remove.
- Keep the core logic single; translate between versions at the **edge** (adapters/transformers), not by forking the codebase.

## Why versioning is hard

Internal services can be changed together in one deploy. A public or partner API has clients you do not control: mobile apps that stay on old releases for years, integrations nobody maintains, partners with change freezes. Every field you ship is a **contract**. This is Hyrum's Law: with enough users, every observable behavior (field order, an undocumented quirk, an error message string) will be depended on by somebody.

So versioning is mostly about **managing change cost** across two sides: you want to evolve; they want stability.

## What counts as a breaking change

| Change | Breaking? | Why |
|--------|-----------|-----|
| Add a new endpoint | No | Nobody calls it yet |
| Add an optional request field/parameter | No | Old requests remain valid |
| Add a response field | Usually no | Breaks only strict deserializers that reject unknown fields |
| Add a new enum value in a response | **Risky** | A client `switch` with no default may crash. Document "unknown values must be tolerated" from day one |
| Remove or rename a field/endpoint | **Yes** | Clients read it |
| Change a field type (`"id": 12` to `"id": "12"`) or format (timestamps) | **Yes** | Parsers fail |
| Change meaning (`price` from dollars to cents) | **Yes** and silent | The worst kind |
| Make an optional request field required | **Yes** | Old calls now fail |
| Tighten validation (shorter max length) | **Yes** | Previously valid requests are rejected |
| Change default sort order or page size | **Yes** (subtle) | Clients relied on it |
| Change status codes or error body | **Yes** | Clients branch on them |
| Change auth requirements, rate limits | Often yes | Operational break |
| Change a URL | **Yes** | 404 |

Related reading: [REST API Design](/chapters/rest-api-design), [Request Validation & Error Handling](/chapters/request-validation-error-handling).

```mermaid
flowchart TD
    A[Proposed API change] --> B{"Additive and optional?"}
    B -- yes --> C["Ship in the current version<br/>(document it, changelog)"]
    B -- no --> D{"Can it be made additive?<br/>new field next to the old one,<br/>new endpoint, new enum alongside"}
    D -- yes --> E["Add the new, keep the old<br/>mark old as deprecated"]
    D -- no --> F["New major version<br/>vN+1 with a translation layer"]
    E --> G["Measure usage of the old one<br/>sunset when it reaches ~zero"]
    F --> G
```
*Figure: decision flow. Prefer expand/contract over a hard new version whenever possible.*

## Versioning strategies

### 1. URI path versioning

```text
GET /v1/orders/42
GET /v2/orders/42
```

- Pros: obvious, copy-pasteable, easy to route in a [gateway](/chapters/api-gateway) or load balancer, easy to log and monitor by version, cacheable (different URLs), works in a browser address bar.
- Cons: the URL is supposed to identify a *resource*, and `/v1/orders/42` and `/v2/orders/42` are the same resource, so purists object; a new major version tends to re-version *everything*, even endpoints that did not change; clients must rewrite URLs to upgrade.
- Used by: Stripe (`/v1/`), Twitter (`/2/`), Slack, GitHub's older versions, most public APIs.

### 2. Header versioning (content negotiation)

```http
GET /orders/42
Accept: application/vnd.example.v2+json
```
or a custom header `X-API-Version: 2`.

- Pros: URLs stay stable and clean; can version per *representation* rather than per API; closest to REST's idea of content negotiation.
- Cons: invisible (cannot be tested by pasting a link), harder for caches (must send `Vary: Accept` or `Vary: X-API-Version`), easy for clients and proxies to drop headers, harder to see in logs unless you capture it.
- Used by: GitHub (`Accept: application/vnd.github+json` plus the `X-GitHub-Api-Version: 2022-11-28` header).

### 3. Query parameter

```text
GET /orders/42?version=2
```
- Pros: simple, easy to default (omit = latest or oldest).
- Cons: mixes versioning with filtering semantics; cache keys; clients may forget it. Used by some Google and AWS-style APIs (`?Version=2012-11-05` in SQS/EC2 query APIs).

### 4. Date-based versions, pinned per account (the Stripe model)

Each API change is released under a date (`2024-06-20`). An account is **pinned** to the version of its first request; it opts into newer ones deliberately (or per-request header `Stripe-Version`). Internally Stripe keeps one implementation and a chain of **version change modules**, each of which transforms a response from the newest format back to the older shape.

- Pros: tiny, frequent, non-disruptive changes; clients upgrade on their schedule; no "v2 migration project".
- Cons: lots of engineering to maintain the transformation chain and tests for every historical shape; docs must show per-version differences. Works for companies with the budget to do it well.

### 5. No explicit version: evolve only compatibly

- Pros: nothing to migrate, no parallel code.
- Cons: you accumulate legacy forever; one truly breaking change is a crisis. Realistic for internal APIs and for GraphQL, which discourages versions and instead deprecates fields (see [GraphQL](/chapters/graphql)). [gRPC](/chapters/grpc) / protobuf uses field numbers and package versions (`orders.v1`) with strict rules about never reusing a field number.

| Strategy | Visibility | Cache-friendly | Upgrade granularity | Typical fit |
|----------|-----------|----------------|---------------------|-------------|
| URI path | High | Yes | Whole API | Public REST APIs |
| Header / media type | Low | Needs `Vary` | Per resource possible | Hypermedia-style, GitHub |
| Query parameter | Medium | Cache key issue | Whole API | Simple/legacy APIs |
| Date pinned | Medium | Needs `Vary` | Per change | Large API platforms (Stripe) |
| Additive-only | n/a | Yes | None needed | Internal APIs, GraphQL |

## Semantic versioning vs API versions

`MAJOR.MINOR.PATCH` is for libraries. For web APIs, expose only the **major** version (`v1`, `v2`) in the contract; minor and patch changes are by definition backward compatible, so clients never need to choose them. Track them in a changelog and the OpenAPI document version ([API Documentation (OpenAPI)](/chapters/api-documentation-openapi)). Many teams also keep the schema in source control and run a **contract/diff check in CI** (for example `oasdiff` or `openapi-diff`) that fails a pull request which introduces a breaking change to the current version.

## Implementing versions without duplicating the codebase

The wrong way: copy-paste `controllers/v1` into `controllers/v2`, so bugs get fixed twice and the versions drift.

The better way: **one domain model, many thin presentation layers**.

```mermaid
flowchart LR
    C1["Client on v1"] --> R1["/v1 router"]
    C2["Client on v2"] --> R2["/v2 router"]
    R1 --> T1["v1 adapter:<br/>request in / response out"]
    R2 --> T2["v2 adapter"]
    T1 --> D["Domain services<br/>(single implementation)"]
    T2 --> D
    D --> DB[(Database)]
```
*Figure: versions differ only at the edge. Domain logic and storage are shared, so a bug fix applies to every version.*

```js
const express = require('express');

// --- domain: one implementation, one canonical shape
const orderService = {
  async get(id) {
    return { id, totalMinor: 1999, currency: 'USD', status: 'paid',
             customer: { id: 'c1', name: 'Ada Lovelace' }, createdAt: new Date('2026-01-02T03:04:05Z') };
  },
};

// --- v1 presentation: legacy shape
const toV1 = (o) => ({
  id: o.id,
  total: o.totalMinor / 100,                 // v1 exposed a float in major units
  customer_name: o.customer.name,
  created: Math.floor(o.createdAt.getTime() / 1000),  // epoch seconds
});

// --- v2 presentation: money object, nested customer, ISO dates
const toV2 = (o) => ({
  id: o.id,
  total: { amount: o.totalMinor, currency: o.currency },
  customer: o.customer,
  createdAt: o.createdAt.toISOString(),
});

const v1 = express.Router();
const v2 = express.Router();
v1.get('/orders/:id', async (req, res) => res.json(toV1(await orderService.get(req.params.id))));
v2.get('/orders/:id', async (req, res) => res.json(toV2(await orderService.get(req.params.id))));

const app = express();
// Deprecation signalling for v1 (see lifecycle below)
v1.use((req, res, next) => {
  res.set('Deprecation', '@1767225600');                     // RFC 9745: structured date, 2026-01-01
  res.set('Sunset', 'Thu, 31 Dec 2027 23:59:59 GMT');        // RFC 8594
  res.set('Link', '</v2/orders>; rel="successor-version"');
  next();
});
app.use('/v1', v1);
app.use('/v2', v2);
```

The domain returns one canonical shape. Each version owns only mapping functions, which are easy to unit test (give them fixtures, assert the exact JSON). The same idea applies to **request** translation: normalize old input into the canonical command before it reaches the domain. Stripe's chain of per-version "change" modules is this idea scaled up.

For database changes that must not break either version, use the **expand/contract** (parallel change) pattern: add the new column, dual-write, backfill, switch reads, then drop the old column. See [Database Migrations](/chapters/database-migrations).

## The deprecation lifecycle

```mermaid
sequenceDiagram
    participant P as Provider
    participant C as Client
    P->>C: Announce v2, publish migration guide and changelog
    Note over P,C: Both v1 and v2 live
    P->>C: v1 responses carry Deprecation and Sunset headers
    P->>P: Dashboard: requests per version per client
    P->>C: Email and dashboard warnings to top v1 callers
    Note over P: Brownouts (scheduled short outages of v1) to flush out stragglers
    P->>C: Sunset date reached: v1 returns 410 Gone
    Note over P: Keep a clear error body pointing to the migration guide
```
*Figure: a deprecation timeline. Measuring who still calls v1 is what makes the sunset date defensible.*

Steps:
1. **Design to avoid** the break if possible.
2. **Announce** with a long runway (6 to 24 months for public APIs; shorter for internal ones).
3. **Signal in-band**: the `Deprecation` header (RFC 9745) says the resource is or will be deprecated; the `Sunset` header (RFC 8594) says when it will stop working; a `Link` header with `rel="successor-version"` or `rel="deprecation"` points to docs.
4. **Measure**: log `api_version` and client ID on every request ([Logging, Metrics & Tracing](/chapters/logging-metrics-tracing)); you cannot retire what you cannot see.
5. **Contact the long tail**, offer migration help, and use **brownouts**.
6. **Remove**: return `410 Gone` (with a body explaining where to go) rather than a vague 404 or 500. Keep the monitoring on for a while.

Clients should also protect themselves: pin to a version explicitly, subscribe to the changelog, write contract tests against the sandbox, parse leniently, and treat `Deprecation`/`Sunset` headers as alerts in their own monitoring.

## Versioning beyond the URL

- **Events and messages**: schema evolution in [Kafka](/chapters/message-queues-kafka-basics) topics and [webhooks](/chapters/webhooks) needs the same discipline. Add optional fields, include a `schemaVersion`, use a schema registry (Avro/Protobuf compatibility modes: backward, forward, full), and keep consumers tolerant. Producers may not be able to wait for every consumer to deploy.
- **SDKs and mobile apps**: you cannot force an old app to update. Keep server compatibility long, or use a forced-upgrade screen keyed on a minimum supported client version.
- **Database schema**: decoupled from the API schema, so internal refactors do not leak. See [Data Modeling & Schema Design](/chapters/data-modeling-schema-design).
- **Feature flags**: roll out a behavior change per client or account to test it gradually ([Feature Flags](/chapters/feature-flags)). Flags are not a replacement for versions, but they let you make date-pinned or per-account switches.
- **Canary and blue-green deploys** change *implementations*, not contracts; see [Canary Releases](/chapters/canary-releases) and [Blue-Green Deployment](/chapters/blue-green-deployment).

## Real-world examples

- **Stripe**: URL has only `/v1`, but a dated version (`2024-06-20`) is pinned per account and overridable per request; changes within `/v1` are gated behind that date and implemented as backward-transformations. Developers upgrade when ready and can test with the header.
- **GitHub**: moved from `Accept: application/vnd.github.v3+json` to a dated `X-GitHub-Api-Version` header (e.g. `2022-11-28`), with a long support window announced in advance.
- **Twitter/X**: v1.1 to v2 with a new data model, a long migration, and changes in access rules that famously broke many third-party clients, a lesson in business-side breaking changes.
- **Google Cloud APIs**: major version in the path (`v1`, `v1beta1`), stability levels (alpha, beta, GA), and AIP rules that forbid breaking changes inside a version.
- **Facebook Graph API**: versioned with a roughly two-year support window per version; unversioned calls default to the oldest available version.
- **Kubernetes**: `apiVersion: apps/v1` with `v1beta1` deprecations announced across releases, a good example of alpha/beta/stable lifecycle.

## Trade-offs

- **Stability vs velocity**: versions give clients stability and give you freedom, but every live version is a tax: tests, security patches, docs, on-call knowledge.
- **Number of versions**: supporting many parallel majors multiplies cost; supporting only one makes every breaking change a crisis. Two (current and previous) is a common target.
- **Coarse vs fine-grained versions**: a global `v2` forces migrating everything at once; per-resource or date-based versions let clients move piecemeal but are more complex to build and document.
- **URL purity vs pragmatism**: header versioning is cleaner on paper, path versioning wins on debuggability. Pragmatism usually wins.
- **Additive-only discipline vs tidy design**: never removing anything leaves cruft; periodic major versions let you clean up.
- **Transformation layers vs duplicated code**: a translation layer centralizes logic but must be tested for every shape; forks are simple at first and expensive later.
- **Aggressive vs generous sunset timelines**: short windows reduce your cost but strain customers and relationships; for paying API customers err long.
- **Internal vs external APIs**: for internal services, [consumer-driven contract tests](/chapters/api-documentation-openapi) and coordinated deploys can replace formal versions; the cost of formal versions is not worth it when you control all callers.

## Common pitfalls

1. **Not versioning at all** until the first breaking change forces an emergency `/v2`.
2. **Silent semantic changes** (units, rounding, timezone, default values) under the same version. Schema diffs miss these; only review and contract tests catch them.
3. **Version per release (`v1.2.3` in the URL)**: explodes the surface and has nothing to do with compatibility.
4. **Breaking via validation tightening or new required fields**, since it looks harmless.
5. **Adding an enum value that clients cannot handle**, because the "tolerant reader" rule was never documented.
6. **Forking the codebase** for each version, so fixes are missed and versions drift.
7. **No usage telemetry per version**, so nobody knows when it is safe to turn off.
8. **Removing without warning**, or returning `404`/`500` instead of `410` with a pointer.
9. **No default version policy**: unversioned requests silently get "latest" and break when it moves. Default to the oldest or require an explicit version.
10. **Caches serving the wrong version** because header-based versioning lacks `Vary`.
11. **Versioning the transport but not the data** (e.g., events in a queue whose schema changed with no version field and consumers deployed at different times).
12. **Letting the database schema leak into the API**, so every migration becomes an API change.
13. **Making breaking changes on the server for the sake of a "cleanup"** without a business reason. Every break costs customers real money; require justification.

## Interview questions

**1. What is a breaking change in an API? Give examples that are subtle.**
Anything that can make a correct existing client fail: removing or renaming fields, type or meaning changes, tightening validation, new required inputs, changed status codes or error bodies, changed defaults or sort order, and adding enum values for clients with strict `switch`es. Subtle ones are semantic: changing units or rounding while keeping the same shape.

**2. How would you version a public REST API?**
Path major version (`/v1`) for visibility and routing simplicity, strive for additive changes inside a version, translate versions at the edge over a single domain model, publish a changelog and OpenAPI diffs in CI, and run a documented deprecation policy (headers, usage metrics, long notice, brownouts, `410`).

**3. URI versioning vs header versioning: trade-offs?**
URI: visible, cacheable, easy routing and debugging, but re-versions the whole API and "pollutes" resource identity. Header/media type: stable URLs and finer-grained versions, but hidden, harder to test and cache (`Vary` required), and easier to get wrong.

**4. How does Stripe version its API?**
A single `/v1` path plus dated versions pinned per account at first use and overridable per request via a header. Internally one implementation and a chain of backward transformations convert responses to older shapes, so clients upgrade whenever they choose.

**5. How do you deprecate and retire an endpoint?**
Announce, document a migration path, add `Deprecation`, `Sunset` and `Link` headers, measure usage per client, notify the remaining callers, schedule brownouts, then return `410 Gone` after the sunset date.

**6. How do you avoid maintaining two copies of the code for v1 and v2?**
Keep one domain layer and make versions thin adapters: request normalizers in, response serializers out. Test adapters with golden fixtures. Share the database through expand/contract migrations.

**7. How does GraphQL handle versioning?**
Usually it does not use versions. The schema evolves additively; fields are marked `@deprecated(reason: ...)`, usage is tracked per field, and removed when unused. This works because clients specify exactly the fields they need. See [GraphQL](/chapters/graphql).

**8. How do you evolve message or event schemas?**
Backward and forward compatible changes only (add optional fields with defaults, never reuse or retype fields), a schema registry enforcing compatibility mode, consumers that ignore unknown fields, and an explicit `schemaVersion` for the rare breaking change with parallel topics or dual publishing during migration. See [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

**9. A mobile app version from three years ago still calls your API. What do you do?**
Keep compatibility as long as the usage justifies it, measure the share of traffic, show a forced-update prompt when a minimum supported version is set, and apply server-side compatibility shims. Never assume users update.

**10. How do you test that you have not broken the API?**
OpenAPI diff in CI to catch structural breaks; contract tests (consumer-driven where possible) against real client expectations; golden-file tests of serialized responses per version; canary traffic comparison ([Canary Releases](/chapters/canary-releases)).

**11. What is Hyrum's Law and why does it matter here?**
With enough users, all observable behaviors of your system will be depended on by somebody, regardless of what you promised. So even "non-breaking" changes (reordering JSON keys, changing error message text) can break clients; be conservative and document what is guaranteed.

## Further reading

- Stripe engineering blog: "APIs as infrastructure: future-proofing Stripe with versioning" (Brandur Leach).
- Google API Improvement Proposals: AIP-180 (backwards compatibility) and AIP-185 (API versioning), at aip.dev.
- RFC 8594 (The Sunset HTTP Header Field) and RFC 9745 (The Deprecation HTTP Response Header Field).
- Microsoft REST API Guidelines: versioning section.
- GitHub Docs: "API Versions" for REST.
- Hyrum Wright, hyrumslaw.com.

## Hands-on practice

You will ship `GET /users/{id}` in two versions from one codebase, where v2 makes a breaking change (splits `name` into `firstName` and `lastName`), and announce v1's retirement with standard headers. This exercises versioning without duplicating the codebase and the deprecation lifecycle.

### Setup

```bash
mkdir versioning-lab && cd versioning-lab && npm init -y
```

Only Node.js 24 built-ins are needed (`node:http`, `node:test`, `fetch`).

### Steps

1. Create a single internal `getUser(id)` that returns the newest shape: `{ id, firstName, lastName, email }`.
2. Write two small presenters, `toV2(user)` (identity) and `toV1(user)` (adds `name: firstName + " " + lastName`, drops the new fields).
3. Route `/v1/users/:id` and `/v2/users/:id` to the same handler with a different presenter. Also support `Accept: application/vnd.lab.v2+json` on `/users/:id` and pick the version from it.
4. On every v1 response add `Deprecation: @<unix seconds>`, `Sunset: <an HTTP date 90 days from now>` and a `Link: </v2/users/1>; rel="successor-version"` header.
5. Add a `node:test` file with one test per version that pins the exact response shape (a snapshot of the keys) so an accidental change fails.
6. Write `CHANGELOG.md` with an entry classifying each change as breaking or additive, using the chapter's list of what counts as breaking.

### Done when

- [ ] `curl -i localhost:3000/v1/users/1` shows `name` and the three deprecation headers.
- [ ] `curl -i localhost:3000/v2/users/1` shows `firstName`/`lastName` and no deprecation headers.
- [ ] Both versions call the same `getUser`, with no copy-pasted business logic.
- [ ] Renaming a field in `toV1` makes a test fail.

### Stretch

- Log a per-version request counter and print it, to decide when v1 is safe to remove.
- Return `410 Gone` with a Problem Details body for v1 after the sunset date (inject the clock for testing).
