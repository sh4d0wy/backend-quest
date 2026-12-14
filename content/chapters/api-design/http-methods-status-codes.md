---
title: HTTP Methods & Status Codes
slug: http-methods-status-codes
category: api-design
order: 2
must: true
xp: 20
summary: "The vocabulary of HTTP: which method to use for which intent, what safe and idempotent guarantee, and which status code tells the client the truth."
readingMinutes: 17
exercises: []
---

## TL;DR

- HTTP semantics are defined in **RFC 9110**. A method states *intent*; a status code states *outcome*. Clients, proxies, caches and retry libraries all act on them, so using them wrongly causes real bugs.
- Two properties matter: **safe** (no state change: `GET`, `HEAD`, `OPTIONS`) and **idempotent** (N identical requests = same effect as one: safe methods plus `PUT` and `DELETE`). `POST` and `PATCH` are neither guaranteed. See [Idempotency](/chapters/idempotency).
- Status classes: **1xx** informational, **2xx** success, **3xx** redirection/caching, **4xx** the client is at fault, **5xx** the server is at fault.
- The pairs people confuse: `401` (not authenticated) vs `403` (not allowed); `400` vs `422`; `404` vs `403` for hidden resources; `409` vs `412`; `200` vs `201` vs `202` vs `204`; `502` vs `503` vs `504`.
- Never return `200 OK` with an error in the body. Retries, circuit breakers, dashboards and alerts all key off the status code.

## Methods

```mermaid
flowchart TB
    M[HTTP methods] --> S["Safe (read only)"]
    M --> NS[Not safe]
    S --> GET
    S --> HEAD
    S --> OPTIONS
    NS --> I["Idempotent"]
    NS --> NI["Not idempotent"]
    I --> PUT
    I --> DELETE
    NI --> POST
    NI --> PATCH["PATCH (depends on the patch)"]
```
*Figure: method properties. Every safe method is idempotent; the reverse is false.*

| Method | Purpose | Safe | Idempotent | Request body | Cacheable |
|--------|---------|------|------------|--------------|-----------|
| `GET` | Retrieve a representation | yes | yes | no meaning | yes |
| `HEAD` | Same as GET, headers only | yes | yes | no | yes |
| `OPTIONS` | Describe communication options; CORS preflight | yes | yes | optional | no |
| `POST` | Create a subordinate resource, or run an action/processing | no | **no** | yes | rarely |
| `PUT` | Replace the target resource entirely (or create at that URL) | no | yes | yes | no |
| `PATCH` | Apply a partial modification (RFC 5789) | no | no (depends) | yes | no |
| `DELETE` | Remove the target resource | no | yes | rarely | no |

### GET

- Must not change state. Crawlers, link prefetchers and browsers assume this; a `GET /items/5/delete` link has destroyed real databases when a crawler followed it.
- Parameters go in the path or query string. Query strings end up in logs, proxies and browser history, so **never put secrets in them**.
- Responses are cacheable ([HTTP Caching](/chapters/http-caching)); use `ETag`/`Last-Modified` for conditional GETs that return `304 Not Modified`.
- A `GET` body has no defined semantics; avoid it. (`QUERY`, a safe method with a body, is an IETF draft and not yet something to rely on.)

### POST

The "everything else" method. Use it to create resources when the server assigns the ID (`POST /orders` returns `201` + `Location`), to run actions (`POST /orders/42/cancel`), and for complex searches whose parameters do not fit a URL. Because it is not idempotent, networks that time out leave the client unsure; protect creates with an `Idempotency-Key`.

### PUT vs PATCH

```http
PUT /users/7
{ "name": "Ada", "email": "ada@example.com", "phone": null }
```
`PUT` means "the resource now looks exactly like this". Omitted fields are removed or reset. Sending it ten times is the same as once.

```http
PATCH /users/7
Content-Type: application/merge-patch+json
{ "phone": "555-0100" }
```
`PATCH` changes only the named parts. With JSON Merge Patch (RFC 7396), `null` deletes a key. With JSON Patch (RFC 6902), you send operations: `[{"op":"replace","path":"/phone","value":"555-0100"}]`. `{"op":"add"...}` on an array element is *not* idempotent, which is why PATCH as a method is not guaranteed idempotent.

### DELETE

Idempotent: the first call deletes (`204`), later calls find nothing (`404`, or `204` if you choose). Either is acceptable because the server *state* after N calls is the same. Soft deletes (set `deletedAt`) keep the same contract from the client's side.

### OPTIONS and CORS

Browsers send an automatic **preflight** `OPTIONS` before cross-origin requests that are not "simple" (custom headers, `PUT`/`DELETE`, JSON content type). The server answers with `Access-Control-Allow-Origin`, `-Methods`, `-Headers`, and optionally `Access-Control-Max-Age` to cache the preflight.

## Status codes

```mermaid
flowchart TD
    R[Request arrives] --> P{Parseable and authenticated?}
    P -- "malformed syntax" --> C400[400 Bad Request]
    P -- "no or bad credentials" --> C401[401 Unauthorized]
    P -- ok --> A{Allowed?}
    A -- "authenticated, not permitted" --> C403[403 Forbidden]
    A -- yes --> X{Resource exists?}
    X -- no --> C404[404 Not Found]
    X -- yes --> V{Valid and consistent with state?}
    V -- "semantic errors" --> C422[422 Unprocessable Content]
    V -- "conflicts with current state" --> C409[409 Conflict]
    V -- yes --> L{Over rate limit?}
    L -- yes --> C429[429 Too Many Requests]
    L -- no --> OK["2xx: 200, 201, 202, 204"]
    OK --> E{Server failed?}
    E -- yes --> C5["5xx: 500, 502, 503, 504"]
```
*Figure: a typical order of checks in a request pipeline and the code each failure maps to. (Rate limiting usually runs first in practice, at the gateway.)*

### 1xx informational
- `100 Continue`: lets a client send headers with `Expect: 100-continue` and wait before uploading a large body.
- `101 Switching Protocols`: the upgrade to WebSocket ([WebSockets](/chapters/websockets-real-time)).

### 2xx success

| Code | Meaning | Typical use |
|------|---------|-------------|
| `200 OK` | Success with a body | GET, PUT/PATCH returning the resource |
| `201 Created` | A resource was created | POST; include `Location` header |
| `202 Accepted` | Accepted for processing, not finished | Async/long jobs; point to a status resource ([Async Processing](/chapters/async-processing-background-jobs)) |
| `204 No Content` | Success, no body | DELETE, PUT with nothing to return |
| `206 Partial Content` | Range response | Video, resumable downloads (`Range` header) |

### 3xx redirection and caching

| Code | Meaning | Notes |
|------|---------|-------|
| `301 Moved Permanently` | Resource has a new permanent URL | Clients may change POST to GET historically |
| `302 Found` | Temporary redirect | Same historical method quirk |
| `303 See Other` | Go GET another URL | Classic after a POST (Post/Redirect/Get) |
| `304 Not Modified` | Your cached copy is still valid | Response to conditional GET; no body |
| `307 Temporary Redirect` | Temporary; **method and body preserved** | Use instead of 302 for APIs |
| `308 Permanent Redirect` | Permanent; method and body preserved | Use instead of 301 for APIs |

Interview-grade detail: 301/302 let clients rewrite a POST into a GET; 307/308 forbid that. URL shorteners ([Design a URL Shortener](/chapters/design-url-shortener)) pick `301` (browsers cache it, fewer hits on your servers but you lose analytics) or `302` (every click reaches you).

### 4xx client errors

| Code | Meaning | Use it when |
|------|---------|-------------|
| `400 Bad Request` | The request is malformed or unparseable | Invalid JSON, wrong types; a generic validation failure if you do not use 422 |
| `401 Unauthorized` | Not authenticated | Missing, expired or invalid credentials. Send `WWW-Authenticate`. Despite its name, it is about *authentication* |
| `403 Forbidden` | Authenticated, but not permitted | Role or ownership check fails. Re-authenticating won't help |
| `404 Not Found` | No such resource | Also used deliberately instead of 403 to avoid revealing that a private resource exists |
| `405 Method Not Allowed` | Method not supported on this URL | Must send an `Allow` header |
| `406 Not Acceptable` | Cannot satisfy `Accept` | Content negotiation fails |
| `408 Request Timeout` | Server gave up waiting for the request | Slow clients |
| `409 Conflict` | Conflicts with current resource state | Duplicate unique value, illegal state transition, in-flight idempotency key |
| `410 Gone` | Permanently removed | Deprecated, sunset endpoints |
| `412 Precondition Failed` | `If-Match`/`If-Unmodified-Since` failed | Optimistic concurrency with ETags |
| `413 Content Too Large` | Body exceeds limit | Uploads |
| `415 Unsupported Media Type` | Content-Type not accepted | Sending XML to a JSON API |
| `422 Unprocessable Content` | Syntax is fine, semantics are not | Field-level validation errors |
| `428 Precondition Required` | Server demands a conditional request | Forcing `If-Match` to prevent lost updates |
| `429 Too Many Requests` | Rate limit exceeded | Include `Retry-After`. See [Rate Limiting](/chapters/rate-limiting) |

**401 vs 403** is the classic question. A request with no token: `401`. A request with a valid token of a normal user hitting an admin endpoint: `403`.

**400 vs 422**: both are used in industry. Rails and many REST guides use `422` for validation; GitHub uses `422 Unprocessable Entity` for validation errors, Stripe uses `400` for invalid parameters. The rule that matters is picking one and documenting it.

**409 vs 412**: `409` is a generic business-state conflict; `412` is specifically "your precondition header did not match".

### 5xx server errors

| Code | Meaning | Who retries |
|------|---------|-------------|
| `500 Internal Server Error` | Unhandled bug | Client may retry idempotent calls with backoff; fix the bug |
| `501 Not Implemented` | Server does not support the method | Rare |
| `502 Bad Gateway` | Proxy got an invalid response from upstream | Upstream crashed or sent garbage |
| `503 Service Unavailable` | Overloaded or in maintenance | Send `Retry-After`; used by [load shedding](/chapters/load-shedding) |
| `504 Gateway Timeout` | Proxy timed out waiting on upstream | The operation may have completed. Classic "unknown outcome" |

`5xx` should page someone; `4xx` generally should not (a spike in 4xx is a client or integration problem, though sudden `401`s may mean your auth service is broken). Keep that distinction in [alerting](/chapters/slos-slas-alerting): clients' errors do not burn your availability SLO, server errors do.

## Mapping real situations to codes

```js
// Express error-handling sketch showing intentional mapping
class HttpError extends Error {
  constructor(status, title, extra = {}) { super(title); this.status = status; this.extra = extra; }
}

app.post('/transfers', async (req, res, next) => {
  try {
    if (!req.get('Authorization')) throw new HttpError(401, 'Authentication required');
    const { from, to, amount } = req.body ?? {};
    if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(422, 'amount must be a positive integer');
    const acct = await db.accounts.find(from);
    if (!acct) throw new HttpError(404, 'Account not found');
    if (acct.ownerId !== req.user.id) throw new HttpError(404, 'Account not found'); // do not reveal existence
    if (acct.balance < amount) throw new HttpError(409, 'Insufficient funds');
    const t = await db.transfers.create({ from, to, amount });
    res.status(201).location(`/transfers/${t.id}`).json(t);
  } catch (e) { next(e); }
});

app.use((err, req, res, _next) => {
  const status = err.status ?? 500;                 // unknown errors become 500, never leak internals
  if (status >= 500) console.error(err);
  res.status(status).type('application/problem+json')
     .json({ title: status === 500 ? 'Internal error' : err.message, status, ...err.extra });
});
```

Situation table:

| Situation | Response |
|-----------|----------|
| Created a row | `201` + `Location` |
| Updated, nothing to return | `204` |
| Email already registered | `409` (or `422` with a field error) |
| Invalid JSON body | `400` |
| Field fails validation | `422` (or `400`) |
| Token expired | `401` |
| Valid user, not owner | `403` (or `404` to hide) |
| Idempotency key in flight | `409` |
| Same idempotency key, different body | `422` |
| Search returns nothing | `200` with empty list (not `404`) |
| Job queued | `202` + status URL |
| Downstream payment provider timed out | `504` (if you proxy) or `502`; or `500` with a retryable error code |
| Overloaded | `503` + `Retry-After` |

## Headers that go with the codes

- `Location` (201, 3xx, 202), `Retry-After` (429, 503, 3xx), `Allow` (405), `WWW-Authenticate` (401), `ETag`/`If-Match`/`If-None-Match`, `Cache-Control`, `Content-Type`, `Accept`.
- `Retry-After` takes either seconds (`120`) or an HTTP date.
- `Vary` tells caches which request headers affect the response (`Vary: Accept-Encoding, Authorization`), which matters for correct [CDN caching](/chapters/cdn-object-storage).

## Methods, retries and proxies

```mermaid
sequenceDiagram
    participant C as Client library
    participant P as Proxy / LB
    participant S as Server
    C->>P: GET /reports/9
    P->>S: GET /reports/9
    S--xP: connection reset
    Note over P: GET is idempotent, so the proxy may retry automatically
    P->>S: GET /reports/9
    S-->>P: 200
    P-->>C: 200
    C->>P: POST /payments
    P->>S: POST /payments
    S--xP: connection reset
    P-->>C: 502 (POST is not retried automatically)
    Note over C: Needs an Idempotency-Key to retry safely
```
*Figure: infrastructure retries idempotent methods on its own but treats POST as dangerous. This is why method semantics matter operationally.*

HTTP clients (Node's `undici`, browsers, gRPC-style retry policies, service meshes, [circuit breakers](/chapters/timeouts-retries-circuit-breakers)) use the method to decide if a retry is allowed. A `PUT` that is not really idempotent will be duplicated by infrastructure you do not control.

## Real-world examples

- **GitHub** returns `204` for successful no-content actions (starring a repo), `404` for private repositories you cannot see (to avoid leaking existence), `422` for validation failures with a field-level `errors` array, `403` plus `X-RateLimit-Remaining: 0` on primary rate-limit exhaustion, and `429` on secondary limits.
- **Stripe** uses `400` for invalid requests, `401` for a bad API key, `402 Request Failed` for card declines (a rare real use of 402), `409` for idempotency-key conflicts, `429` for rate limits, and `5xx` for its own failures, which are safe to retry with the same idempotency key.
- **S3** uses `206` for byte-range reads (parallel and resumable downloads), `304` on conditional GETs, `412` for failed `If-Match`, and `503 Slow Down` as a back-pressure signal.
- **URL shorteners** choose 301 vs 302 as described above; **Post/Redirect/Get** uses `303` so refreshing a form submission does not resubmit.

## Trade-offs

- **Specific codes vs a small stable set**: precise codes (`409`, `412`, `422`) give clients better control but expand the surface to document. Many teams use a dozen codes plus a machine-readable error `code` in the body for finer detail; the HTTP status gives the class, the body gives the reason.
- **403 vs 404 for hidden resources**: `404` prevents enumeration but makes debugging harder, since the legitimate user cannot tell "missing" from "forbidden". Use it for sensitive resource types.
- **Empty collection: `200 []` vs `404`**: `200` with an empty list is the right answer when the collection exists. `404` implies the URL itself is wrong.
- **PATCH vs PUT**: simplicity and idempotency vs bandwidth and partial-update ergonomics.
- **204 vs returning the resource**: 204 saves bytes; returning the new state saves a round trip and exposes server-computed fields (`updatedAt`, `version`).
- **301 vs 302 vs 307/308**: permanent redirects get cached by browsers (hard to undo if you change your mind); temporary ones keep control with you.
- **Always-200 APIs** (GraphQL's default, some RPC systems) simplify transport but hide failures from generic infrastructure; you need to build error observability yourself. See [GraphQL](/chapters/graphql).

## Common pitfalls

1. **`200 OK` carrying `{"success": false}`.** Load balancers, caches, retry logic and dashboards treat it as success. A cache may even store the error.
2. **`500` for client mistakes.** An unhandled `JSON.parse` exception becomes a 500 and pages the on-call. Validate input and map to `400`/`422`.
3. **`401` vs `403` mixed up**, causing clients to loop through re-login when the user simply lacks permission.
4. **`GET` with side effects** (deleting, incrementing a counter, one-click unsubscribe) which prefetchers and crawlers trigger.
5. **`POST` for reads** just because the query is long: you lose caching and idempotent retries. Acceptable only as a deliberate search endpoint.
6. **Treating `PUT` as partial update.** Clients that send half an object wipe the rest.
7. **Missing `Location` on `201`/`202`** and missing `Retry-After` on `429`/`503`, so clients guess and hammer you.
8. **Retrying non-idempotent calls blindly** after a `504`/timeout (double charge). See [Idempotency](/chapters/idempotency).
9. **Caching mistakes**: forgetting `Vary`, or caching a `5xx`/error body.
10. **Leaking internals in 5xx bodies** (stack traces, SQL). See [SQL Injection](/chapters/sql-injection) for why error messages are a gift to attackers.
11. **Redirect method rewrite**: returning `302` after a `POST` API call and watching the client re-issue a `GET`, losing the payload. Use `307`/`308`.
12. **Using `404` for "no data"** in a search, so clients cannot tell "wrong URL" from "no results".

## Interview questions

**1. What is the difference between safe and idempotent methods?**
Safe means no observable state change (`GET`, `HEAD`, `OPTIONS`). Idempotent means repeating the request has the same effect as sending it once (safe methods plus `PUT` and `DELETE`). `POST` is neither; `PATCH` is not guaranteed. The distinction decides what intermediaries may cache, prefetch and retry.

**2. 401 vs 403?**
`401`: the server does not know who you are (no/invalid credentials). `403`: it knows you, and you may not do this. Sometimes `404` replaces `403` to avoid disclosing a resource exists.

**3. When would you return 409? 412? 422? 400?**
`409`: conflicts with current state (duplicate, invalid transition, idempotency key in flight). `412`: conditional header failed (ETag mismatch). `422`: well-formed but semantically invalid input. `400`: malformed request that could not be parsed.

**4. PUT vs POST for creating a resource?**
`POST /orders` when the server assigns the ID; not idempotent. `PUT /orders/{client-id}` when the client chooses the ID; idempotent, so retries are safe. This is why client-generated UUIDs plus PUT is a neat idempotent-create pattern.

**5. A client times out calling `POST /payments`. What should it do?**
Not assume failure. Retry with the same `Idempotency-Key` using exponential backoff and jitter, or query the resource to find out. A `504` means the outcome is unknown. See [Idempotency](/chapters/idempotency) and [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers).

**6. 301 vs 302 vs 307 vs 308?**
301/308 permanent, 302/307 temporary. 301 and 302 allow clients to change POST into GET; 307 and 308 preserve method and body. Browsers cache permanent redirects aggressively.

**7. What does 304 mean and how do you trigger it?**
Client sends `If-None-Match: "<etag>"` (or `If-Modified-Since`); server compares and answers `304` with no body if unchanged. Saves bandwidth, still costs a round trip. See [HTTP Caching](/chapters/http-caching).

**8. What is the difference between 502, 503 and 504?**
`502`: gateway received an invalid response from upstream (crash, bad data). `503`: the service is unavailable, overloaded or in maintenance; `Retry-After` helps. `504`: gateway timed out waiting for upstream. In all three the proxy, not the origin handler, produced the error, but only `504` leaves the outcome unknown.

**9. What status do you return for a rate-limited request?**
`429 Too Many Requests` with `Retry-After` and optionally `RateLimit-*` headers. See [Rate Limiting](/chapters/rate-limiting).

**10. Why not return 200 for everything and put the error in the body?**
It breaks every generic tool: caches may store errors, retry policies and circuit breakers cannot detect failure, metrics report 100% success, and clients must parse bodies to learn the outcome. GraphQL does this by design and compensates with error fields and custom monitoring.

**11. Can DELETE have a body? Can GET?**
Both are allowed by the spec to carry a body but it has no defined semantics, and many servers, proxies and clients drop or reject it. Avoid it; use query parameters, or a `POST` action endpoint if you need a payload.

## Further reading

- RFC 9110, "HTTP Semantics": sections on methods and status codes (the authoritative text).
- RFC 5789 (PATCH), RFC 7396 (JSON Merge Patch), RFC 6902 (JSON Patch), RFC 9457 (Problem Details).
- MDN Web Docs: "HTTP request methods" and "HTTP response status codes".
- Stripe API docs: "Errors" and "Idempotent requests".

## Hands-on practice

You will build a small `/books` API where every route returns the correct method semantics and status code, and prove it with a table-driven test. This exercises the chapter's mapping of situations to methods and codes, and safe vs idempotent methods.

### Setup

```bash
mkdir http-lab && cd http-lab && npm init -y
```

Use only `node:http`, `node:test` and `fetch`.

### Steps

1. Implement an in-memory `/books` collection with `GET /books`, `GET /books/:id`, `POST /books`, `PUT /books/:id`, `PATCH /books/:id`, `DELETE /books/:id`.
2. Return `201` with a `Location` header on create, `204` with no body on delete, `404` for missing ids, `400` for malformed JSON, `422` for valid JSON that breaks a rule (for example empty title), and `409` for a duplicate ISBN.
3. Return `405` with an `Allow` header for unsupported methods on a path, and `415` when `Content-Type` is not `application/json` on writes.
4. Make `PUT` a full replace that creates when missing (`201`) or replaces (`200` or `204`), and make `DELETE` idempotent (decide what the second delete returns and justify it in a comment).
5. Write a `node:test` table: each row is `[method, path, body, expectedStatus, expectedHeader]`. Add at least 15 rows.
6. Use `curl -i -X OPTIONS` and `curl -I` to check `HEAD` and `OPTIONS` behavior.

### Done when

- [ ] All table rows pass.
- [ ] Sending the same `PUT` twice leaves the same state; sending the same `POST` twice creates two books.
- [ ] Every error response has a JSON body and the right status family (4xx vs 5xx).
- [ ] A handler that throws unexpectedly yields `500`, not a hung request.

### Stretch

- Add `If-None-Match` support on `GET /books/:id` returning `304`.
- Implement `PATCH` with JSON Merge Patch semantics (RFC 7396), where `null` removes a field.
