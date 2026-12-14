---
title: API Documentation (OpenAPI)
slug: api-documentation-openapi
category: api-design
order: 14
must: false
xp: 10
summary: Describe your HTTP API in a machine-readable contract, and generate docs, clients, validators and tests from it.
readingMinutes: 12
exercises: []
---

## TL;DR

- An API without documentation is an API nobody can use correctly. **OpenAPI** (OAS, formerly Swagger) is the de facto standard for describing HTTP APIs in a machine-readable YAML/JSON file: paths, parameters, request and response schemas, auth, errors.
- One spec can drive **interactive docs** (Swagger UI, Redoc, Scalar), **client SDK generation**, **server stubs**, **request/response validation**, **mocks**, **contract tests** and **linting** for consistency.
- Two workflows: **design-first** (write the spec, review it, then implement; best for public or cross-team APIs) and **code-first** (generate the spec from annotations or schemas; fast, but the spec reflects accidents). Either way, keep the spec and the implementation from drifting apart with CI checks.
- Good docs are more than a reference: add a quick start, authentication guide, runnable examples, error catalog, pagination, rate limits, versioning and changelog.
- OpenAPI describes REST-ish HTTP APIs. Other styles have their own contracts: `.proto` for [gRPC](/chapters/grpc), SDL for [GraphQL](/chapters/graphql), AsyncAPI for event-driven interfaces.

## Why a contract matters

The contract is the boundary between teams. Without a written one:

- Frontend and backend wait on each other or guess shapes.
- Breaking changes are discovered in production by customers.
- Every consumer hand-writes their own HTTP client and error handling.
- Documentation rots because it is a wiki page nobody updates.

A machine-readable contract turns documentation into **infrastructure**: it can be linted, diffed, validated against and compiled. That is why even [internal service APIs](/chapters/monolith-vs-microservices) benefit.

## Anatomy of an OpenAPI document

Current version: **OpenAPI 3.1** (aligned with JSON Schema 2020-12; 3.0 is still widespread; 3.2 exists too). Swagger 2.0 is the old name and format.

```yaml
openapi: 3.1.0
info:
  title: Orders API
  version: 1.4.0
  description: Create and track customer orders.
servers:
  - url: https://api.example.com/v1
paths:
  /orders:
    post:
      operationId: createOrder          # becomes the method name in generated SDKs
      summary: Create an order
      tags: [Orders]
      security: [{ bearerAuth: [] }]
      parameters:
        - name: Idempotency-Key
          in: header
          required: true
          schema: { type: string, maxLength: 64 }
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/CreateOrder' }
            example: { customerId: 6f1c..., items: [{ sku: ABC-1, quantity: 2 }] }
      responses:
        '201':
          description: Created
          headers:
            Location: { schema: { type: string, format: uri } }
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '422':
          $ref: '#/components/responses/ValidationError'
        '429':
          $ref: '#/components/responses/RateLimited'
  /orders/{orderId}:
    get:
      operationId: getOrder
      parameters:
        - name: orderId
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        '200':
          description: The order
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '404': { $ref: '#/components/responses/NotFound' }
components:
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer, bearerFormat: JWT }
  schemas:
    CreateOrder:
      type: object
      required: [customerId, items]
      additionalProperties: false
      properties:
        customerId: { type: string, format: uuid }
        items:
          type: array
          minItems: 1
          maxItems: 50
          items: { $ref: '#/components/schemas/LineItem' }
    LineItem:
      type: object
      required: [sku, quantity]
      properties:
        sku: { type: string, pattern: '^[A-Z0-9-]{3,32}$' }
        quantity: { type: integer, minimum: 1, maximum: 100 }
    Order:
      type: object
      required: [id, status, totalCents]
      properties:
        id: { type: string, format: uuid }
        status: { type: string, enum: [pending, paid, shipped, cancelled] }
        totalCents: { type: integer, description: Total in minor currency units }
    Problem:
      type: object
      properties:
        type: { type: string, format: uri }
        title: { type: string }
        status: { type: integer }
        code: { type: string }
  responses:
    NotFound:
      description: Resource not found
      content:
        application/problem+json:
          schema: { $ref: '#/components/schemas/Problem' }
    ValidationError:
      description: Validation failed
      content:
        application/problem+json:
          schema: { $ref: '#/components/schemas/Problem' }
    RateLimited:
      description: Too many requests
      headers:
        Retry-After: { schema: { type: integer } }
```

The main parts:

| Section | Purpose |
|---------|---------|
| `info`, `servers` | Name, version, base URLs (production, sandbox) |
| `paths` | Each URL, each method: parameters, request body, responses |
| `components` | Reusable `schemas`, `parameters`, `responses`, `securitySchemes`, `examples` referenced with `$ref` |
| `security` | Which auth schemes apply (API key, HTTP bearer, OAuth2 flows, OpenID Connect) |
| `tags` | Groups operations in the docs UI |
| `webhooks` (3.1) | Describes callbacks your API sends, see [webhooks](/chapters/webhooks) |

Reuse via `components` and `$ref` is what keeps a large spec maintainable: define `Problem`, `Pagination` and `Money` once.

## What a spec buys you

```mermaid
flowchart LR
    SPEC[(openapi.yaml<br/>single source of truth)]
    SPEC --> DOCS[Interactive docs<br/>Swagger UI, Redoc, Scalar]
    SPEC --> SDK[Generated client SDKs<br/>TypeScript, Python, Java]
    SPEC --> SRV[Server stubs and types]
    SPEC --> VAL[Request and response validation<br/>middleware, gateway]
    SPEC --> MOCK[Mock server<br/>Prism]
    SPEC --> TEST[Contract tests<br/>Schemathesis, Dredd]
    SPEC --> LINT[Linting and breaking-change checks in CI<br/>Spectral, oasdiff]
    SPEC --> GW[API gateway config<br/>routing, auth, rate limits]
```
*Figure: one contract, many consumers. Each arrow is work you do not repeat by hand.*

- **Docs and playground**: Swagger UI or Redoc render the spec; "Try it out" sends real calls.
- **Client generation**: `openapi-generator`, `openapi-typescript`, Orval, Speakeasy, Stainless produce typed clients, so consumers do not hand-write HTTP code.
- **Validation**: the same JSON Schema checks requests at the edge ([request validation](/chapters/request-validation-error-handling)) and in tests.
- **Mocking**: frontend teams build against a mock server before the backend exists.
- **Contract and fuzz tests**: Schemathesis generates requests from the schema and checks that responses conform, finding 500s and schema violations.
- **Governance**: Spectral rules enforce naming, pagination, error shape and security conventions across all teams.
- **Gateways**: many ([API gateway](/chapters/api-gateway)) products import an OpenAPI file to set up routes and policies.

## Design-first vs code-first

```mermaid
flowchart TD
    subgraph DF[Design-first]
      D1[Write openapi.yaml] --> D2[Review with consumers]
      D2 --> D3[Generate stubs, mocks and SDKs]
      D3 --> D4[Implement handlers]
      D4 --> D5[CI: contract tests against spec]
    end
    subgraph CF[Code-first]
      C1[Write handlers with schemas or decorators] --> C2[Generate openapi.json at build time]
      C2 --> C3[Publish docs and SDKs]
      C3 --> C4[CI: diff generated spec for breaking changes]
    end
```
*Figure: design-first puts the review before the code; code-first generates the contract from the code and must police the diff.*

| | Design-first | Code-first |
|--|--------------|-----------|
| Best for | Public APIs, many consumers, parallel work | Internal APIs, small teams, fast iteration |
| Strength | Deliberate API design, early feedback, parallel front/back work | No drift by construction, less duplicate effort |
| Weakness | Spec and code can drift unless tested | Spec reflects implementation accidents; weak descriptions unless annotated |
| Node.js tooling | `openapi-backend`, `express-openapi-validator`, `openapi-typescript` | Fastify schemas with `@fastify/swagger`, NestJS `@nestjs/swagger`, `zod-to-openapi`, `tsoa`, `swagger-jsdoc` |

A hybrid is common: schemas in code (Zod or JSON Schema) are the source for validation, types and the generated spec, with a human-written layer for descriptions and examples.

Fastify example, where the schema is both validation and documentation:

```js
const fastify = require('fastify')();
fastify.register(require('@fastify/swagger'), { openapi: { info: { title: 'Orders API', version: '1.4.0' } } });
fastify.register(require('@fastify/swagger-ui'), { routePrefix: '/docs' });

fastify.get('/orders/:orderId', {
  schema: {
    summary: 'Get an order',
    params: { type: 'object', required: ['orderId'], properties: { orderId: { type: 'string', format: 'uuid' } } },
    response: { 200: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } } } },
  },
}, async (req) => loadOrder(req.params.orderId));
```

Here Fastify validates input, serializes output through the response schema (also stripping fields not declared, which prevents accidental leaks), and publishes the doc at `/docs`.

## Keeping spec and reality in sync

Docs that lie are worse than none. Practices:

1. **Validate in CI**: lint the spec (Spectral), run contract tests (Schemathesis, Dredd) against a running instance, and validate real responses against the schema in integration tests.
2. **Detect breaking changes** automatically by diffing the spec of the pull request against the main branch (`oasdiff`, `openapi-diff`). Breaking: removing a field or endpoint, making an optional parameter required, narrowing a type or enum in responses, adding a required request field. Non-breaking: adding optional fields, new endpoints, new enum values in requests ([API versioning](/chapters/api-versioning)).
3. **Generate, do not hand-edit**, wherever possible. One source of truth.
4. **Publish per version**, keep old versions' docs available during deprecation, and mark deprecated operations (`deprecated: true`, plus `Deprecation` and `Sunset` headers).
5. **Test the examples.** Examples in a spec are the most copy-pasted part; make CI run them.

## What good API documentation contains

OpenAPI gives you the reference; learners need more:

- **Quick start**: from signup to a first successful call in under 5 minutes, with a copy-paste `curl`.
- **Authentication** guide with real flows ([OAuth2](/chapters/oauth2-openid-connect), [API keys](/chapters/api-keys)), token lifetime, scopes.
- **Concepts**: resource model, IDs, timestamps and money formats, environments (sandbox vs live).
- **Conventions**: [pagination](/chapters/pagination), filtering, [idempotency keys](/chapters/idempotency), [rate limits](/chapters/rate-limiting) and the headers returned, [versioning](/chapters/api-versioning) and deprecation policy.
- **Error catalog**: every `code`, what causes it, how to fix it, which are retryable ([error handling](/chapters/request-validation-error-handling)).
- **Webhooks**: event list, payload examples, signature verification, retry behavior ([webhooks](/chapters/webhooks)).
- **Examples in several languages**, runnable, kept in CI.
- **Changelog** with dates, and a status page.
- **Realistic examples** in schemas (not `"string"`), and descriptions that state units, limits and nullability.

Documentation quality is a product feature: Stripe and Twilio are known as much for their docs as for their APIs.

## Beyond REST: other contracts

- **gRPC**: the `.proto` file is the contract and the generator is built in ([gRPC](/chapters/grpc)).
- **GraphQL**: introspection exposes the schema; tools like GraphiQL and Apollo Studio document it ([GraphQL](/chapters/graphql)).
- **AsyncAPI**: the OpenAPI-like spec for event-driven APIs (Kafka topics, WebSocket channels, message payloads); useful for [event-driven architecture](/chapters/event-driven-architecture).
- **JSON Schema** alone, for message payloads in queues, and schema registries (Avro, Protobuf) for Kafka.

## Real-world examples

- **Stripe** publishes a public OpenAPI spec, generates SDKs in many languages from it and renders its reference docs with side-by-side code samples.
- **GitHub** publishes its REST API description as OpenAPI on GitHub, powering Octokit's types.
- **Kubernetes** serves OpenAPI for its API server, which `kubectl explain` and client generators use.
- **Twilio, Microsoft Graph and Google Cloud** use OpenAPI or discovery documents to generate client libraries and docs.
- **Internal platform teams** enforce a Spectral ruleset across hundreds of services: consistent error format, pagination, and security.

## Trade-offs

- **Spec maintenance cost vs benefits.** A hand-maintained spec drifts, and the cost grows with API size. Generation, linting and contract tests make it sustainable.
- **Generated SDK quality varies.** Mainstream generators produce serviceable but generic clients; premium tools or hand-tuned SDKs cost more but feel better. Complex schemas (`oneOf`, polymorphism, discriminators) are the usual trouble.
- **Expressiveness limits.** OpenAPI cannot describe all business rules (cross-field validation, state-dependent behavior); put those in prose and in tests.
- **Strict response schemas** catch bugs but make additive changes feel risky; document that clients must ignore unknown response fields (tolerant reader).
- **Exposing docs publicly** helps adoption and also attackers: do not put internal endpoints or sensitive examples in the public spec, and protect docs for private APIs.
- **Design-first slows the first iteration** and speeds the integration of everyone else.

## Common pitfalls

- A spec generated once and never updated; the docs describe last year's API.
- Missing error responses: only `200` documented, so clients do not know what 4xx or 5xx look like.
- Placeholder examples (`string`, `0`) that teach nothing, or examples containing real secrets or personal data.
- No `operationId`, which results in ugly generated method names like `ordersPost`.
- Reusing one schema for create, update and read, so read-only fields (`id`, `createdAt`) appear as required in requests. Use separate schemas, or `readOnly` / `writeOnly`.
- Leaving `additionalProperties` unspecified when you mean to be strict (the default allows extras).
- Treating `nullable` (3.0) and `type: [string, 'null']` (3.1) as the same; the syntax differs between versions.
- Forgetting security schemes, so the docs UI cannot authorize and consumers cannot tell which calls need auth.
- Changing enums or removing fields without a diff check, breaking generated clients silently.
- Documenting behavior (ordering, idempotency, retries, rate limits) nowhere, because the schema cannot express it.
- Serving Swagger UI with "Try it out" against production with real credentials in a shared environment.

## Interview questions

### Q: What is OpenAPI and why would you use it?

OpenAPI is a language-agnostic, machine-readable specification (YAML/JSON) for describing HTTP APIs: endpoints, parameters, request and response schemas, auth and errors. It is valuable because the same file generates interactive docs, client SDKs, server stubs, validators and mocks, and drives contract tests and breaking-change detection in CI. It makes the API contract explicit between teams.

### Q: Design-first or code-first? How do you decide?

Design-first for public APIs, many consumers or parallel frontend and backend work: you review the contract before building, and can mock it immediately. Code-first for small internal services where speed matters and generated docs are good enough. In both cases guard against drift with CI: contract tests against the running service and a breaking-change diff on every pull request.

### Q: How do you prevent your API documentation from drifting from the implementation?

Make code and spec share a source of truth (schemas in code produce the spec, or the spec produces types and validators), validate responses against the spec in integration tests, run fuzz or contract tools such as Schemathesis in CI, lint the spec with Spectral, and fail pull requests that introduce breaking changes via an OpenAPI diff tool.

### Q: What counts as a breaking change in an API contract?

Removing or renaming an endpoint, field or enum value that clients read; changing a type; making an optional request parameter or field required; tightening validation of request fields; changing semantics or default behavior; altering the error format or status codes clients rely on. Adding optional request fields, new endpoints, or new response fields is generally safe if clients are tolerant readers. Breaking changes need a new version or a deprecation window ([API versioning](/chapters/api-versioning)).

### Q: How would you document authentication and errors in OpenAPI?

Define `securitySchemes` in `components` (HTTP bearer, API key in header, OAuth2 flows with scopes) and apply them globally or per operation with `security`. For errors, define reusable `responses` for 400, 401, 403, 404, 422, 429 and 5xx that reference a shared Problem Details schema, and `$ref` them from each operation. Add `Retry-After` and rate-limit headers where relevant.

### Q: What are the limits of OpenAPI as documentation?

It captures shapes, not behavior: ordering guarantees, idempotency semantics, rate-limit policy, eventual consistency windows, cross-field and state-dependent business rules, and the intent behind endpoints. Supplement with guides, examples and an error catalog, and test the behavior. It also does not describe event-driven or streaming interfaces well; use AsyncAPI, `.proto` or SDL for those.

### Q: How can the OpenAPI spec be used at runtime?

As input to request validation middleware (`express-openapi-validator`) or an API gateway so malformed requests are rejected before reaching handlers, to route and apply policies at the gateway, to serialize responses and strip undeclared fields (Fastify), and to power mocks and sandboxes. Treat the runtime copy as read-only and versioned with the deployment.

## Further reading

- OpenAPI Specification v3.1 (spec.openapis.org) and the "Learn" guides at learn.openapis.org.
- JSON Schema documentation (json-schema.org), especially the 2020-12 draft.
- Spectral (stoplight.io) rulesets; `oasdiff` for breaking-change detection; Schemathesis for property-based API testing.
- Fastify documentation: `@fastify/swagger`; NestJS OpenAPI chapter.
- Google API Design Guide and Microsoft REST API Guidelines for consistent conventions.
- AsyncAPI specification (asyncapi.com) for event-driven APIs.
- Stripe and Twilio API reference sites, as examples of excellent documentation.

## Hands-on practice

You will write an OpenAPI 3.1 contract for a tiny to-do API first (design-first), lint it, then build a stub server and a contract test that fails when the implementation drifts from the spec. This exercises the chapter's core idea: the spec is the source of truth and is checked mechanically.

### Setup

```bash
mkdir openapi-lab && cd openapi-lab && npm init -y
npm i ajv ajv-formats yaml
npx @redocly/cli --version
```

### Steps

1. Write `openapi.yaml` describing `GET /todos`, `POST /todos` and `GET /todos/{id}` with a reusable `Todo` schema under `components`, a `Problem` error schema, and `201`, `400`, `404` responses.
2. Run `npx @redocly/cli lint openapi.yaml` and fix every error and warning (missing `operationId`, missing examples, etc.).
3. Build a stub server with `node:http` that implements the three routes in memory.
4. Write `contract.test.js` (using `node:test`) that loads the YAML with `yaml`, compiles the response schemas with Ajv, calls each endpoint with `fetch`, and asserts every status and body validates against the documented schema.
5. Break the contract on purpose (for example return `done: "no"` instead of a boolean, or add an undocumented status `500`) and confirm the test fails.
6. Run `npx @redocly/cli preview-docs openapi.yaml` and read your own docs as a consumer would.

### Done when

- [ ] `redocly lint` reports no errors.
- [ ] The contract test passes against the stub server.
- [ ] Changing a field type in the server makes the contract test fail with a clear message.
- [ ] Every operation has at least one request or response example in the spec.

### Stretch

- Add a `v2` field as an additive, non-breaking change and use `redocly diff` or a manual review to show it is not breaking.
- Generate a typed client from the spec with a code generator and replace the raw `fetch` calls.
