---
title: Request Validation & Error Handling
slug: request-validation-error-handling
category: api-design
order: 13
must: true
xp: 20
summary: Reject bad input at the boundary with schemas, and return consistent, safe, machine-readable errors.
readingMinutes: 19
exercises: []
---

## TL;DR

- Everything that crosses your API boundary (body, query, path, headers, cookies, webhooks, queue messages) is **untrusted input**. Validate it at the edge, before it reaches business logic or the database.
- Validate in **layers**: syntax and types (schema), then semantics and business rules, then state-dependent rules (uniqueness, permissions, balances) which only the database or domain can truly enforce.
- Prefer **allow-lists** and **schemas** (JSON Schema, Zod, Joi, Ajv, `class-validator`) over ad-hoc `if` chains. Reject unknown fields or strip them deliberately to prevent mass assignment.
- Return **consistent errors**: correct HTTP status (400 vs 401 vs 403 vs 404 vs 409 vs 422 vs 429 vs 5xx), a stable machine-readable `code`, a human `message`, per-field details and a correlation ID. The standard format is **RFC 9457 Problem Details** (`application/problem+json`).
- Distinguish **operational errors** (bad input, timeouts, downstream outage; handle and report) from **programmer errors** (bugs; log, alert, fail safely). Never leak stack traces, SQL or internals to clients.
- Centralize handling in one **error middleware**, map domain errors to HTTP in one place, and make sure async errors and unhandled rejections cannot crash or hang the process.

## Why validation belongs at the boundary

Bad input causes four classes of problems:

1. **Correctness**: `quantity: "-5"` becomes a refund; `email: null` breaks a join three layers down.
2. **Security**: injection ([SQL injection](/chapters/sql-injection), NoSQL operator injection like `{"$gt": ""}`), prototype pollution (`__proto__` keys), path traversal, mass assignment, ReDoS via hostile regex input, XSS payloads stored for later ([XSS and CSRF](/chapters/xss-csrf)).
3. **Resource exhaustion**: a 2 GB body, a 10-million-element array, deeply nested JSON, `limit=1000000` in a query ([pagination](/chapters/pagination), [rate limiting](/chapters/rate-limiting)).
4. **Bad error experience**: when failure surfaces as a `500` from the database layer, the client learns nothing about how to fix the request.

Fail fast and fail **with a useful message** at the outermost layer where you have enough information to decide.

## The layers of validation

```mermaid
flowchart TD
    R[Incoming request] --> L1{1 Transport limits<br/>body size, content-type, JSON parses?}
    L1 -->|fail| E400[400 / 413 / 415]
    L1 -->|ok| L2{2 Authentication<br/>and rate limit}
    L2 -->|fail| E401[401 / 429]
    L2 -->|ok| L3{3 Schema validation<br/>types, required, formats, ranges}
    L3 -->|fail| E422[400 or 422 with field errors]
    L3 -->|ok| L4{4 Authorization<br/>may this user touch this resource?}
    L4 -->|fail| E403[403 or 404]
    L4 -->|ok| L5{5 Business rules<br/>and state: stock, balance, status transitions}
    L5 -->|fail| E409[409 / 422 domain error]
    L5 -->|ok| L6[Execute: DB constraints are the last line of defense]
    L6 -->|constraint violation| E409b[409 conflict]
    L6 -->|ok| OK[2xx]
```
*Figure: validation as a pipeline. Cheap, stateless checks run first; expensive and stateful checks run last.*

Key ideas:

- **Cheap checks first.** Do not hit the database to find out the JSON was malformed.
- **Client-side validation is UX, not security.** The server must always re-validate; attackers do not use your form.
- **The database is the final judge** of uniqueness, foreign keys and check constraints. An application-level "does this email exist?" check followed by an insert is a race ([optimistic vs pessimistic locking](/chapters/optimistic-vs-pessimistic-locking), [ACID](/chapters/acid-transactions)). Rely on the `UNIQUE` constraint and translate the violation (Postgres error code `23505`) into a `409`.
- **Authentication usually precedes validation** so unauthenticated callers cannot probe your schema, but cheap transport limits apply even before.

## Schema validation in Node.js

Define the schema once; derive the types and the runtime checks from it. With Zod:

```js
const { z } = require('zod');

const CreateOrder = z.object({
  customerId: z.string().uuid(),
  items: z.array(z.object({
    sku: z.string().regex(/^[A-Z0-9-]{3,32}$/),
    quantity: z.number().int().min(1).max(100),
  })).min(1).max(50),                     // bound array sizes
  couponCode: z.string().trim().max(32).optional(),
  shipTo: z.object({
    country: z.enum(['US', 'CA', 'GB', 'IN']),
    postalCode: z.string().max(12),
  }),
}).strict();                               // unknown keys are an error, not silently accepted

app.post('/orders', (req, res, next) => {
  const parsed = CreateOrder.safeParse(req.body);
  if (!parsed.success) {
    return next(new ValidationError(parsed.error.issues.map((i) => ({
      field: i.path.join('.'), code: i.code, message: i.message,
    }))));
  }
  // parsed.data is typed, trimmed and free of extra keys
  return createOrder(parsed.data).then((o) => res.status(201).json(o)).catch(next);
});
```

With Ajv and JSON Schema (also usable by Fastify, which validates and serializes via schema out of the box, and by OpenAPI, see [API documentation](/chapters/api-documentation-openapi)):

```js
const Ajv = require('ajv');
const ajv = new Ajv({ allErrors: true, removeAdditional: false, coerceTypes: false });
const validate = ajv.compile({
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: {
    email: { type: 'string', format: 'email', maxLength: 254 },
    age: { type: 'integer', minimum: 0, maximum: 150 },
  },
});
```

Design rules for schemas:

- **Allow-list** known fields; treat the rest as errors (or strip them explicitly). This prevents **mass assignment**: a client sending `{"name":"x","isAdmin":true}` to an endpoint that does `User.update(req.body)`. Map input to an explicit DTO; never spread the raw body into a model.
- **Bound everything**: string lengths, array sizes, numeric ranges, nesting depth, body size (`express.json({ limit: '100kb' })`).
- **Be careful with coercion.** Query strings are always strings; parse `?limit=20` to a number explicitly and reject `"20abc"` (`Number("")` is `0`, `Number(null)` is `0`). Implicit coercion hides bugs.
- **Normalize, then validate**: trim, lowercase emails, Unicode normalization (NFC) so `"é"` has one representation; then enforce uniqueness on the normalized value.
- **Validate formats you actually need**: do not over-engineer email regexes; do a light format check, then confirm ownership with a verification email.
- **Money**: integer minor units, not floats. Dates: ISO 8601 with explicit time zone; validate they parse and the range is sane.
- **Path and query params**: validate IDs too (`/users/:id` with a UUID or integer check) before any query.
- **Validate responses and outbound messages** in tests (contract testing), and validate **inbound events from queues and webhooks** like any other input ([webhooks](/chapters/webhooks)).
- **Avoid catastrophic regexes.** Patterns like `(a+)+$` take exponential time on crafted input (ReDoS). Bound input length first, prefer simple patterns, consider RE2.
- **File uploads**: check size while streaming, sniff content type from bytes (not only the extension or header), store outside the web root with generated names.

### Validation vs sanitization vs escaping

- **Validation** decides accept or reject.
- **Sanitization** alters input to make it acceptable (strip tags, trim). Use sparingly; rejecting is safer than guessing.
- **Escaping / parameterization** happens at the *output* or sink: parameterized SQL, HTML encoding, shell argument arrays. Validation does not replace it. Input validation reduces risk; context-specific output encoding is what actually stops injection.

## Choosing the right status code

| Situation | Status | Notes |
|-----------|--------|-------|
| Malformed JSON, missing required field, wrong type | `400 Bad Request` | Many APIs use `400` for all schema errors |
| Syntactically valid but semantically invalid (e.g. end date before start date) | `422 Unprocessable Content` | A common convention; `400` is equally acceptable, be consistent |
| Not authenticated / bad token | `401 Unauthorized` | Include `WWW-Authenticate` |
| Authenticated but not allowed | `403 Forbidden` | Or `404` to avoid revealing existence |
| Resource not found | `404 Not Found` | |
| Wrong method | `405 Method Not Allowed` | Include `Allow` header |
| Version/state conflict, duplicate unique value | `409 Conflict` | Also for optimistic-lock failures |
| Precondition failed (`If-Match` ETag mismatch) | `412 Precondition Failed` | |
| Body too large | `413 Content Too Large` | |
| Unsupported `Content-Type` | `415 Unsupported Media Type` | |
| Rate limited | `429 Too Many Requests` | Include `Retry-After` |
| Bug / unexpected | `500 Internal Server Error` | Never the client's fault |
| Dependency down | `502`, `503`, `504` | `503` with `Retry-After` for overload ([load shedding](/chapters/load-shedding)) |

The full catalog is in [HTTP methods and status codes](/chapters/http-methods-status-codes), and the larger design context in [REST API design](/chapters/rest-api-design). The core rule: **4xx means the client can fix it by changing the request; 5xx means the server has the problem**. Monitoring and retries both depend on it: clients usually retry 5xx and 429 but not other 4xx ([timeouts, retries, circuit breakers](/chapters/timeouts-retries-circuit-breakers)).

## A consistent error format: RFC 9457 Problem Details

RFC 9457 (which replaces RFC 7807) defines `application/problem+json`:

```json
{
  "type": "https://api.example.com/problems/validation-error",
  "title": "Your request parameters didn't validate.",
  "status": 422,
  "detail": "2 fields are invalid.",
  "instance": "/orders",
  "code": "VALIDATION_ERROR",
  "requestId": "req_9f2c1a",
  "errors": [
    { "field": "items[0].quantity", "code": "too_small", "message": "must be at least 1" },
    { "field": "shipTo.country", "code": "invalid_enum", "message": "must be one of US, CA, GB, IN" }
  ]
}
```

- `type` is a URI that identifies the problem class (and can link to documentation); `title` is a short, stable summary; `status` mirrors the HTTP status; `detail` is specific to this occurrence; `instance` identifies this occurrence. Extra members (`errors`, `code`, `requestId`) are allowed.
- Clients **branch on the stable `code`/`type`**, never on the message text, which you can reword or localize.
- Return **all** field errors at once, not just the first, so users fix them in one round trip.
- Include a **request/correlation ID**, also returned in a response header, and log it server-side so support can find the trace ([logging, metrics, tracing](/chapters/logging-metrics-tracing)).
- Use the same shape for every error from every endpoint, including 404 routes, auth failures and rate limits. Many incidents are clients crashing while parsing an unexpected HTML error page from a proxy.

For gRPC the analogous tools are status codes plus `google.rpc.Status` details ([gRPC](/chapters/grpc)); for GraphQL, the `errors` array with `extensions.code` ([GraphQL](/chapters/graphql)), with HTTP 200 for partial successes.

## Error handling architecture in Node.js

### Error classes: operational vs programmer errors

```js
class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = new.target.name;
    this.status = status;           // HTTP mapping lives in ONE place
    this.code = code;
    this.expose = true;             // safe to show the message to clients
    Object.assign(this, extra);
  }
}
class ValidationError extends AppError { constructor(errors) { super(422, 'VALIDATION_ERROR', 'Invalid request', { errors }); } }
class NotFoundError  extends AppError { constructor(what) { super(404, 'NOT_FOUND', `${what} not found`); } }
class ConflictError  extends AppError { constructor(msg) { super(409, 'CONFLICT', msg); } }
```

- **Operational errors** are expected at runtime: invalid input, timeout, downstream 503, DB connection refused, unique violation. Handle them: return the right status, retry, degrade ([graceful degradation](/chapters/graceful-degradation)).
- **Programmer errors** are bugs: `TypeError: undefined is not a function`, violated invariants. You cannot "handle" them meaningfully; log with full context, return a generic `500`, alert. For truly corrupted state, crash and let the orchestrator restart the process (see below).

### Central error middleware

```js
// must be registered last; four arguments is how Express recognizes it
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);               // can't change a response already started

  const known = err instanceof AppError;
  const status = known ? err.status : (err.type === 'entity.parse.failed' ? 400 : 500);

  if (!known && status === 500) logger.error({ err, requestId: req.id }, 'unhandled error');
  else logger.warn({ code: err.code, requestId: req.id }, 'request failed');

  res.status(status).type('application/problem+json').json({
    type: `https://api.example.com/problems/${(known ? err.code : 'INTERNAL').toLowerCase()}`,
    title: known ? err.message : 'Internal Server Error',   // never err.message for unknown errors
    status,
    code: known ? err.code : 'INTERNAL',
    requestId: req.id,
    ...(known && err.errors ? { errors: err.errors } : {}),
  });
});
```

Translate infrastructure errors at the boundary of the layer that knows them, not in handlers everywhere:

```js
try {
  await db.query('INSERT INTO users(email) VALUES ($1)', [email]);
} catch (e) {
  if (e.code === '23505') throw new ConflictError('email already registered'); // Postgres unique_violation
  throw e;
}
```

### Async pitfalls

- **Express 4** does not catch rejected promises from `async` handlers: an exception becomes an unhandled rejection and the request hangs. Wrap handlers (`const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next)`) or use Express 5, which forwards rejected promises to the error middleware. Fastify and Koa handle async natively.
- **Unhandled rejections**: since Node 15 the default is to crash the process (`--unhandled-rejections=throw`). Register `process.on('unhandledRejection')` and `uncaughtException` to **log and exit** gracefully, not to continue as if nothing happened: after an uncaught exception the process state is undefined. Let the supervisor restart it ([graceful shutdown](/chapters/graceful-shutdown), [health checks](/chapters/health-checks)).
- **Never swallow errors** (`catch {}`) or log-and-rethrow at every layer, which produces the same error ten times in logs. Handle where you can act; otherwise propagate with context (`new Error('charge failed', { cause: err })`).
- **Timeouts** on outbound calls so slow dependencies become fast, explicit errors (`AbortSignal.timeout`).

## Error responses and security

- **Never expose** stack traces, SQL text, file paths, library versions or internal hostnames. They help attackers and confuse clients. Log them with the request ID instead.
- **Do not enumerate**: login and password-reset flows should return the same message for "unknown user" and "wrong password" ([authentication vs authorization](/chapters/authentication-vs-authorization), [password hashing](/chapters/password-hashing)), and similar timing.
- **403 vs 404** for resources the caller may not know about: returning 404 avoids confirming existence.
- **Do not echo raw input** in messages without encoding if clients render them as HTML.
- **Rate-limit failures**: repeated validation or auth errors from one client are signals of probing ([rate limiting](/chapters/rate-limiting)).
- **Consistent latency** for sensitive checks where timing reveals information.

## Partial failure and batch endpoints

A bulk `POST /orders:batch` with 100 items where 3 are invalid: options are all-or-nothing (`422`, nothing applied, simplest to reason about), or per-item results with `207 Multi-Status` or `200` and an array of `{index, status, error}`. Document it, and make items individually idempotent so the client can retry only the failures ([idempotency](/chapters/idempotency)).

## Observability for errors

Count errors by `code` and status, alert on 5xx rate and p99 latency ([SLOs, SLAs and alerting](/chapters/slos-slas-alerting)), and track 4xx by endpoint and client: a sudden spike in validation errors after a release means you broke a contract, or a client SDK did. Log structured JSON with the request ID, user ID (if safe), error code and cause chain.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant G as API (middleware chain)
    participant V as Schema validator
    participant D as Domain service
    participant DB as Database
    C->>G: POST /orders, body
    G->>G: assign requestId, parse body with size limit
    G->>V: validate schema
    V-->>G: errors found
    G-->>C: 422 problem+json with errors[] and requestId
    C->>G: POST /orders, corrected body
    G->>V: validate schema
    V-->>G: ok
    G->>D: createOrder(dto)
    D->>DB: INSERT order
    DB--xD: unique violation 23505
    D-->>G: throws ConflictError
    G-->>C: 409 problem+json (code ORDER_DUPLICATE)
```
*Figure: a request failing first at schema validation, then at the database constraint, both coming back in the same error shape.*

## Real-world examples

- **Stripe API**: errors have `type` (`invalid_request_error`, `card_error`, `api_error`), a machine `code`, a `param` naming the offending field, `message`, and a request ID header; it is a widely copied model.
- **GitHub API**: `422 Unprocessable Entity` with an `errors` array of `{resource, field, code}`; `403` with rate-limit headers when limited.
- **Google APIs** (`google.rpc.Status`): canonical error codes, `details` with `BadRequest.FieldViolation` lists. Their API design guide describes the model.
- **Azure and Microsoft REST guidelines**: a nested `error` object with `code`, `message`, `target`, `details`.
- **Fastify** compiles JSON Schema validators (Ajv) and serializers per route, a high-performance way to validate and document at once.
- **NestJS** uses `ValidationPipe` with `class-validator` decorators and exception filters for central mapping.

## Trade-offs

- **Strict vs lenient parsing** (Postel's law). Lenient input (ignoring unknown fields) lets clients and servers evolve independently, but masks typos and enables mass assignment. A common compromise: reject unknown fields in write requests, ignore them in responses a client reads.
- **400 vs 422.** Splitting syntax from semantics gives clients more signal, but teams often use 400 for everything. Pick one rule and document it.
- **Detail vs security.** Detailed errors speed up developers; too much detail aids attackers. Be detailed for validation (the client sent that data), terse for auth and internals.
- **Validation location.** Gateway-level validation ([API gateway](/chapters/api-gateway)) rejects junk early and cheaply, but cannot know domain rules; service-level validation knows more but pays the full request cost. Do both: coarse at the edge, authoritative in the service.
- **Schemas in code vs a shared spec.** Generating validators from an OpenAPI/JSON Schema contract removes drift; hand-written Zod schemas are more expressive. Either way, keep a single source of truth ([API documentation](/chapters/api-documentation-openapi)).
- **Fail-fast vs graceful degradation.** Validate strictly for writes; for reads of old data, be tolerant, or one bad legacy row breaks a list page.

## Common pitfalls

- Trusting client validation, or validating only the body and forgetting query, path, headers and cookies.
- Spreading `req.body` into an ORM `create`/`update` (mass assignment). Pick fields explicitly.
- Returning `200` with `{ "error": ... }` in the body, which breaks caches, monitoring, retries and every generic client.
- Returning `500` for client mistakes (an unhandled `JSON.parse` error, a DB constraint violation), which pollutes alerts and invites pointless retries.
- Error messages that differ in shape per endpoint, or HTML error pages from the proxy where clients expect JSON.
- Check-then-insert races for uniqueness; rely on constraints.
- Unbounded input: no body limit, no array or string max, `limit` and `offset` unvalidated.
- Catching an error and continuing with partial state, or `catch (e) { console.log(e) }` and then returning success.
- Express 4 async handlers without a wrapper; hanging requests.
- Leaking stack traces in production because `NODE_ENV` was not set, or the error handler echoes `err.message`.
- Localized or reworded messages that clients parse, rather than a stable `code`.
- Using `parseInt` or `Number` loosely (`parseInt("12abc")` is `12`), accepting `NaN` or `Infinity`, and then failing later.
- Forgetting prototype pollution through `__proto__`/`constructor` keys when merging JSON into objects; use schemas and `Object.create(null)` or safe merge libraries.

## Interview questions

### Q: Where should validation happen: client, API gateway, controller or database?

All of them, for different reasons. The client validates for user experience only. The gateway or edge rejects obviously bad traffic (size, content-type, auth, rate). The service validates the schema and business rules authoritatively, because it is the only part you control. The database enforces invariants that cannot be checked reliably in application code, such as uniqueness, foreign keys and check constraints, since concurrent requests can pass an application check simultaneously.

### Q: What is mass assignment and how do you prevent it?

When code copies a client-provided object directly into a model or update statement, the client can set fields it should not, such as `role`, `isAdmin` or `balance`. Prevent it by validating against an allow-list schema that rejects or strips unknown keys, mapping to an explicit DTO with only permitted fields, and enforcing authorization on which fields a role may change.

### Q: 400 vs 422 vs 409: which would you use and when?

400 for a request the server cannot parse or that fails basic structure (invalid JSON, wrong types, missing required field). 422 (optional convention) for a well-formed request whose content is semantically invalid. 409 when the request is valid but conflicts with the current state of the resource, for example a duplicate unique value, an optimistic-lock version mismatch or an illegal state transition. The more important point is consistency and documenting it.

### Q: What does a good API error response contain?

The right HTTP status; a stable machine-readable code (and RFC 9457 `type`); a short human message; field-level details for validation (all of them, not only the first); a request/correlation ID; optionally a documentation link and `Retry-After` for retryable situations. Served as `application/problem+json`, in the same shape from every endpoint. It must not contain stack traces or internals.

### Q: How do you handle errors in an Express or Node API?

Define typed errors (`AppError` with status and code), throw them from the domain layer, and map them to HTTP in one central error-handling middleware. Wrap async handlers (or use Express 5 / Fastify) so rejections reach that middleware. Log unexpected errors with the request ID and return a generic 500. At the process level, treat `unhandledRejection` and `uncaughtException` as fatal: log, stop accepting traffic, drain, exit, and let the orchestrator restart.

### Q: What is the difference between operational errors and programmer errors?

Operational errors are expected failures in a correct program (bad input, network timeouts, a dependency down, resource exhaustion) and are handled with retries, fallbacks, or an error response. Programmer errors are bugs (null dereference, wrong argument types, broken invariants). You fix them in code; at runtime you log them with context and fail the request or process safely instead of trying to recover from an unknown state.

### Q: Why is "check if the email exists, then insert" a bug, and what is the fix?

Two concurrent requests can both see "not exists" and both insert, producing duplicates. The fix is a unique index and catching the violation (Postgres `23505`) to return a 409. The pre-check can remain as a friendly fast path, but the constraint is the source of truth. The same reasoning applies to inventory and balances, which use transactions, row locks, or conditional updates.

### Q: How does validation relate to SQL injection prevention?

Validation narrows what can enter (types, lengths, formats), which reduces attack surface. But it does not make a string "safe" for SQL: the only reliable defense is parameterized queries, so data never becomes code. Likewise, HTML output needs encoding. Think "validate on input, encode or parameterize on output for each context".

### Q: A bulk endpoint receives 100 items and 3 are invalid. What do you return?

Decide and document the semantics. All-or-nothing is simplest: reject the whole batch with 422 and list each invalid item by index; nothing is applied. For partial success, process valid items and return per-item results (`207` or `200` with an array), and make each item idempotent so retrying only the failed ones is safe. Avoid ambiguous half-applied responses with a single status code.

## Further reading

- RFC 9457, *Problem Details for HTTP APIs* (obsoletes RFC 7807).
- RFC 9110, *HTTP Semantics*, sections on status codes (4xx and 5xx classes).
- OWASP Cheat Sheets: "Input Validation", "Mass Assignment", "Error Handling", "REST Security".
- Zod and Ajv documentation; JSON Schema specification (json-schema.org).
- Joyent, "Error Handling in Node.js" (operational vs programmer errors), and the Node.js best-practices repository's error-handling section.
- Google Cloud API Design Guide, "Errors"; Microsoft REST API Guidelines, "Error condition responses".
- Express documentation, "Error Handling".

## Hands-on practice

You will validate input at the boundary with a schema, and route every failure through one error handler that returns RFC 9457 Problem Details. This exercises boundary validation, error classification and safe error responses.

### Setup

```bash
mkdir validation-lab && cd validation-lab && npm init -y
npm i zod
```

### Steps

1. Write a `node:http` server with `POST /users` and a helper `readJson(req)` that enforces a 100 KB body limit and rejects invalid JSON.
2. Define a Zod schema: `email` (valid), `age` (integer 13 to 120), `name` (1 to 80 chars, trimmed), and `.strict()` so unknown fields are rejected.
3. Create an `AppError` class with `status`, `type`, `title`, and optional `errors`, and subclasses or factories for validation (`422`), not found (`404`) and conflict (`409`).
4. Write a single `handleError(err, res)` that emits `application/problem+json` with `type`, `title`, `status`, `detail` and an `errors` array of `{ field, message }` for validation failures.
5. For unexpected errors (throw one deliberately in a route), log the stack server-side with a request id and return a generic `500` body that leaks nothing.
6. Test with `node:test` and `fetch`: missing field, wrong type, extra field, bad JSON, oversize body, and the deliberate crash.

### Done when

- [ ] Every error response uses `application/problem+json` with the same top-level shape.
- [ ] A body with three invalid fields returns all three errors in one response.
- [ ] The `500` response contains no stack trace or internal message, but the log does, with the same request id.
- [ ] A body larger than the limit is rejected before it is fully buffered.

### Stretch

- Add a batch endpoint `POST /users/batch` returning `207`-style per-item results.
- Generate the validation messages in a second language chosen by `Accept-Language`.
