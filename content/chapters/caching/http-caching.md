---
title: Client-Side / HTTP Caching
slug: http-caching
category: caching
order: 7
must: false
xp: 10
summary: Let browsers, proxies and CDNs reuse responses using Cache-Control, ETag and conditional requests, so most requests never reach your servers.
readingMinutes: 12
exercises: []
---

## TL;DR

- HTTP caching is the cheapest cache you will ever build: the response is stored **at the client or at an intermediary** (browser, proxy, [CDN](/chapters/cdn-object-storage)), and a hit costs your backend nothing.
- Two mechanisms: **freshness** (`Cache-Control: max-age=N` says "reuse without asking for N seconds") and **validation** (`ETag` / `Last-Modified` let the client ask "is my copy still good?" and get a tiny `304 Not Modified`).
- `no-cache` does **not** mean "don't store"; it means "store, but revalidate before use". `no-store` means "never store". `private` limits storage to the browser; `public` allows shared caches.
- For static assets, use **fingerprinted URLs** (`app.3f9c1a.js`) with `max-age=31536000, immutable`. You never invalidate; you change the URL.
- `Vary` tells caches which request headers select a variant (for example `Accept-Encoding`). A wrong `Vary` serves the wrong response to the wrong user.

## The model: who caches and for how long

A response can be held by several caches between the user and your origin.

```mermaid
flowchart LR
    U["Browser (private cache)"] --> P["Corporate / ISP proxy (shared)"]
    P --> C["CDN edge (shared)"]
    C --> R["Reverse proxy / app cache"]
    R --> O["Origin server"]
    O -. "Cache-Control, ETag, Vary" .-> R
    R -.-> C
    C -.-> P
    P -.-> U
```
*Figure: every hop may store the response; the origin's headers decide who is allowed to and for how long.*

A **private** cache serves one user (the browser). A **shared** cache serves many (CDN, proxy), so it must never store a response containing one user's data unless told it is safe.

The origin controls all of this through response headers. The cache does not know your business rules; the headers are the whole contract.

## Freshness: Cache-Control

```http
HTTP/1.1 200 OK
Cache-Control: public, max-age=300
Content-Type: application/json
```

A stored response is **fresh** while its age is below `max-age`. A fresh response is served straight from cache with no network request at all. Once stale, the cache must revalidate (or refetch).

| Directive | Meaning |
|-----------|---------|
| `max-age=N` | Fresh for N seconds (for any cache) |
| `s-maxage=N` | Like `max-age` but only for shared caches; overrides it there |
| `public` | Shared caches may store it, even if the request had `Authorization` |
| `private` | Only the end user's browser may store it |
| `no-cache` | May store, but **must revalidate** with the origin before every reuse |
| `no-store` | Do not write it to any cache (sensitive data) |
| `must-revalidate` | Once stale, never serve it without successful revalidation |
| `immutable` | Will never change while fresh; don't revalidate even on reload |
| `stale-while-revalidate=N` | Serve stale for N more seconds while refreshing in the background |
| `stale-if-error=N` | Serve stale if the origin errors |

The older `Expires` header is an absolute date; `Cache-Control` wins when both exist. If a response has no explicit freshness but has `Last-Modified`, caches may apply a **heuristic** (commonly 10% of the time since last modification). This surprises people: forgetting headers does not mean "no caching".

## Validation: ETag and conditional requests

When a response goes stale, the client need not download the body again. It sends the validator it remembered.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant S as Server
    B->>S: GET /api/profile
    S-->>B: 200, ETag: "v42", Cache-Control: max-age=0, must-revalidate, body (2 KB)
    Note over B: later, response is stale
    B->>S: GET /api/profile, If-None-Match: "v42"
    alt unchanged
        S-->>B: 304 Not Modified (no body)
    else changed
        S-->>B: 200, ETag: "v43", new body
    end
```
*Figure: a conditional GET costs a round trip but saves the body when nothing changed.*

- **`ETag`**: an opaque version identifier (a hash of the body, or a row version). Compared with `If-None-Match`.
- **`Last-Modified`**: a timestamp, compared with `If-Modified-Since`. One-second resolution, so ETag is more precise.
- **Strong vs weak** ETags: `"abc"` means byte-identical; `W/"abc"` means semantically equivalent (for example differently compressed).

Validation saves **bandwidth and serialization**, not latency: the round trip still happens. If computing the ETag requires running the full query, you saved only the network bytes. A cheap ETag (a row `version` column or `updated_at`) lets you answer `304` before doing any heavy work.

ETags also help writes. `If-Match: "v42"` on a `PUT` gives you [optimistic concurrency](/chapters/optimistic-vs-pessimistic-locking): the server rejects with `412 Precondition Failed` if the resource changed.

### Implementing it in Node.js

```js
const crypto = require('node:crypto');
const express = require('express');
const app = express();

app.get('/api/products/:id', async (req, res) => {
  const product = await db.getProduct(req.params.id);
  if (!product) return res.sendStatus(404);

  const etag = `"${product.id}-${product.version}"`; // cheap: no body hashing
  res.set({
    'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    ETag: etag,
    Vary: 'Accept-Encoding',
  });
  if (req.headers['if-none-match'] === etag) return res.sendStatus(304);
  res.json(product);
});
```

Express adds weak ETags automatically by hashing the body, which is fine for small payloads but means the work is still done before the `304`.

## Cache keys and Vary

A shared cache keys on the method and URL. If the same URL returns different bytes depending on a request header, the origin must say so:

```http
Vary: Accept-Encoding, Accept-Language
```

Now the cache stores one variant per distinct combination. Pitfalls:

- `Vary: *` or `Vary: Cookie` effectively disables shared caching (each user is a variant).
- Forgetting `Vary: Accept-Encoding` can serve a gzip body to a client that cannot decode it.
- Personalised content on a URL with `public` caching leaks one user's data to another. Use `private` or `no-store`, or move personalisation to a separate request.

## Strategies by content type

| Content | Headers | Why |
|---------|---------|-----|
| Fingerprinted JS/CSS/images | `public, max-age=31536000, immutable` | URL changes on every deploy, so it never goes stale |
| `index.html` (references the fingerprinted files) | `no-cache` (or `max-age=0, must-revalidate`) + ETag | Must pick up new deploys instantly, but 304s are cheap |
| Public API, tolerant of staleness (catalog, config) | `public, max-age=60, stale-while-revalidate=300` | Absorbs traffic spikes |
| Per-user API response | `private, max-age=0` or `no-store` | Never in shared caches |
| Tokens, banking pages | `no-store` | Must not touch disk |

### Cache busting

You cannot recall a response from a browser you do not control. So for long-lived assets the trick is to **never reuse the URL**: the build adds a content hash to the filename, and the HTML that references it is revalidated. The same idea applies for API versioning in a path (`/v2/...`). A CDN can additionally be purged by URL or tag (see [CDN & Object Storage](/chapters/cdn-object-storage)), but the browser copy cannot.

## Reload behaviour and what browsers actually do

- Normal navigation uses fresh cache entries without asking.
- A regular reload revalidates the main resource (sends conditional requests); a hard reload bypasses the cache.
- Back/forward navigation can reuse stale entries without revalidating.
- `immutable` tells browsers not to revalidate on reload.

Because of this, "I deployed but users still see old code" almost always traces to a long `max-age` on a non-fingerprinted URL.

## Real-world examples

- **Static asset pipelines** (webpack, Vite, Next.js) emit hashed filenames and serve them with one-year immutable caching; the HTML shell is revalidated.
- **GitHub API** returns `ETag` and supports `If-None-Match`; a `304` response does not count against the primary rate limit for authenticated requests, which rewards clients that cache.
- **CDNs** such as Cloudflare, Fastly and CloudFront honour `s-maxage` and `stale-while-revalidate`, letting a news site keep a homepage fresh within seconds while the origin sees roughly one request per edge per interval.
- **Service workers** add a programmable layer in the browser (cache-first, network-first, stale-while-revalidate strategies) beyond what HTTP headers express.

## Trade-offs

| Benefit | Cost |
|---------|------|
| Zero origin load on a hit; lowest possible latency | You lose control: you cannot invalidate a browser's copy |
| Cheap `304` revalidation saves bandwidth | Still a round trip; latency not saved |
| Shared caches multiply savings across users | Risk of leaking private data if headers are wrong |
| Free scalability for read-heavy public data | Debugging staleness across browser, CDN and origin is hard |

The core decision is the **staleness you can tolerate**. If a product price may be a minute stale, `max-age=60` is nearly free. If it may not, use revalidation (`no-cache` + ETag) and accept the round trip.

## Common pitfalls

- Believing `no-cache` means "do not cache". It means "revalidate". Use `no-store` for secrets.
- Long `max-age` on non-fingerprinted URLs, so fixes cannot reach users.
- Caching a response that contains `Set-Cookie` or user data under `public`.
- Missing or too broad `Vary`: either wrong variants served, or a cache hit rate near zero.
- Computing the ETag by running the whole expensive query, then returning `304` anyway.
- Caching error responses accidentally. `5xx` should not be cacheable; give `404` a short TTL deliberately.
- Relying on `Last-Modified` heuristics instead of explicit headers.

## Interview questions

### Q: What is the difference between `no-cache` and `no-store`?
`no-store` forbids storing the response anywhere, for sensitive data. `no-cache` allows storing but requires the cache to revalidate with the origin (usually via `If-None-Match`) before every reuse. So `no-cache` still saves bandwidth through `304`, while `no-store` saves nothing.

### Q: How do you cache a single-page app's assets so deploys are instant and repeat visits are fast?
Fingerprint every JS/CSS/image filename with a content hash and serve them `public, max-age=31536000, immutable`. Serve `index.html` with `no-cache` and an ETag so every visit revalidates cheaply and picks up the new hashed URLs. Nothing ever needs invalidation because changed content has a new URL.

### Q: How does an ETag-based conditional request work, and what does it save?
The server returns an `ETag` with the response. After the entry goes stale, the client sends `If-None-Match` with that value. If it still matches, the server returns `304` with no body and the client reuses its copy. It saves transfer and serialization, but not the round trip, so it is a bandwidth optimisation, not a latency one.

### Q: What does `Vary` do and how can it go wrong?
It lists request headers that were used to choose the response, so a cache stores a variant per header value. Missing it serves wrong variants (for example wrong encoding or language); listing something high-cardinality such as `Cookie` or `User-Agent` fragments the cache until the hit rate collapses.

### Q: Users report seeing stale data after you fixed a bug server-side. How do you debug it?
Inspect response headers at each layer (`Cache-Control`, `Age`, `Via`, CDN-specific hit headers). `Age` shows how long a shared cache held it. Determine which layer served the copy: browser (check devtools "from disk cache"), CDN (purge or lower `s-maxage`), or app cache. Then fix the policy so it cannot recur, for example by fingerprinting or shortening freshness, not just purging once.

### Q: Why is `stale-while-revalidate` useful?
It lets a cache answer immediately with a slightly stale copy while it refreshes in the background, so users never wait on a revalidation and the origin sees one refresh instead of a burst. It is the HTTP-level cousin of the fix described in [Cache Stampede](/chapters/cache-stampede).

## Further reading

- RFC 9111, "HTTP Caching" (the current standard, obsoletes RFC 7234).
- MDN, "HTTP caching" guide and the `Cache-Control` reference.
- web.dev, "Prevent unnecessary network requests with the HTTP Cache".
- Related chapters: [Caching Strategies](/chapters/caching-strategies), [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl), [CDN & Object Storage](/chapters/cdn-object-storage), [HTTP Methods & Status Codes](/chapters/http-methods-status-codes).

## Hands-on practice

Build a small `node:http` server that uses `Cache-Control`, `ETag` and conditional requests, and watch the behavior with curl. This exercises the chapter's core idea: validators let clients revalidate cheaply with a 304 instead of re-downloading.

### Setup

Node.js 24 and curl. No packages are needed; use `node:http` and `node:crypto`.

### Steps

1. Serve `/data.json` returning a JSON body with `Cache-Control: max-age=10`.
2. Compute an ETag as a hash of the body and send it in the `ETag` header.
3. Handle `If-None-Match`: when it matches, respond `304` with no body.
4. Run `curl -i localhost:3000/data.json` and note the headers, then `curl -i -H 'If-None-Match: "<etag>"' localhost:3000/data.json`.
5. Add `/api/me` with `Cache-Control: private, no-store` and `Vary: Authorization` on a shared endpoint; explain each header.
6. Add `/app.<hash>.js` with `Cache-Control: public, max-age=31536000, immutable` and describe how a new deploy changes the URL.
7. Open the server in a browser, reload and hard-reload, and compare the Network tab (from cache, 304, 200).

### Done when

- [ ] The second curl with `If-None-Match` returns `304` and an empty body.
- [ ] Changing the data changes the ETag and returns `200` again.
- [ ] `/api/me` is never stored (no cache hits in the browser).
- [ ] You can explain `no-cache` versus `no-store`.

### Stretch

- Add `Last-Modified` and `If-Modified-Since` handling.
- Add `stale-while-revalidate=30` and observe the browser behavior.
