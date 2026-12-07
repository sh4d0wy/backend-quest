---
title: API Gateway Router
slug: api-gateway-router
chapter: api-gateway
difficulty: medium
xp: 50
---

## Problem

Every request to your company's API passes through an [API gateway](/chapters/api-gateway). Implement its request pipeline: match the request to a route, reject what can't be served, authenticate API keys, and build the request that is forwarded to the upstream service.

Implement `routeRequests(config, requests)`. Handle each request independently and return an array with one result per request, in order.

### Config

`config.apiKeys` maps API keys to consumer names, e.g. `{ "k-123": "mobile-app" }`.

`config.routes` is an array of routes:

| Field | Meaning |
|-------|---------|
| `methods` | Non-empty array of uppercase HTTP methods, e.g. `["GET", "POST"]`. |
| `path` | A pattern such as `/api/users/:id` (see below). |
| `upstream` | Base URL of the service, without a trailing `/`, e.g. `"http://users:8080"` or `"http://legacy/v1"`. |
| `stripPrefix` | Optional. Leading part of the pattern made only of static segments, e.g. `"/api/users"`. Those segments are removed before forwarding. |
| `auth` | `true` if the route requires a valid API key. |

**Patterns and paths** are split on `/` into segments; empty segments are ignored, so `/a//b/` has the segments `a`, `b`, and `/` has none. A pattern segment is one of:
- **static** (e.g. `users`): matches exactly that segment, case-sensitive;
- **param** `:name`: matches any one segment and captures it as `params[name]`;
- **wildcard** `*` (only ever the last segment): matches zero or more remaining segments and captures them joined with `/` as `params["*"]` (`""` when zero).

### Requests

A request is `{ method, path, headers }`. `method` is uppercase. `path` may contain a query string: everything from the first `?` on is the query, and the part before it is the path. `headers` maps header names to string values; names may use any letter case (no two names differ only in case).

Before matching, **normalize** the path's segments: drop empty segments and `.`, and let `..` remove the previous segment (at the root, `..` is simply dropped). No percent-decoding happens: `%2e%2e` is an ordinary segment.

### The pipeline

For each request:

1. Find all routes whose pattern matches the normalized segments. None: `{ "status": 404 }`.
2. Keep the matching routes whose `methods` include the request method. None left: `{ "status": 405, "allow": [...] }`, where `allow` is every method of the routes from step 1, without duplicates, sorted with JavaScript's default sort.
3. Pick the **most specific** remaining route. Compare the two patterns' segment kinds from left to right, where static beats param and param beats wildcard; the first position where they differ decides. If one pattern's kinds are a prefix of the other's, the shorter pattern wins. If both are identical in kinds, the route listed first in `config.routes` wins.
4. Build the forwarded headers: every request header with its name **lowercased**, except that `x-api-key` and `x-consumer` are always removed (a client must never be able to set the identity header itself).
5. If the route has `auth: true`, the request must have an `x-api-key` header (name in any case) whose value is a key of `config.apiKeys`. Otherwise the result is `{ "status": 401 }`. If it's valid, add the header `x-consumer` with the consumer name.
6. Forward: return
   ```js
   { forward: upstream + "/" + remainingSegments.join("/") + query, params, headers }
   ```
   where `remainingSegments` are the normalized segments after removing as many leading segments as `stripPrefix` has (none if it is absent), and `query` is the original query string including its `?` (or `""`). `params` holds the captured params (`{}` if none).

## Example

```js
routeRequests(
  {
    apiKeys: { "k-123": "mobile-app" },
    routes: [
      { methods: ["GET"], path: "/api/users/:id", upstream: "http://users:8080", stripPrefix: "/api/users", auth: true },
      { methods: ["GET", "POST"], path: "/api/catalog/*", upstream: "http://catalog", auth: false },
    ],
  },
  [
    { method: "GET", path: "/api/users/42?expand=orders", headers: { "X-Api-Key": "k-123", Accept: "application/json" } },
    { method: "GET", path: "/api/users/42", headers: {} },
    { method: "DELETE", path: "/api/catalog/items/7", headers: {} },
    { method: "GET", path: "/api/orders", headers: {} },
  ],
);
// => [
//   { forward: "http://users:8080/42?expand=orders", params: { id: "42" },
//     headers: { accept: "application/json", "x-consumer": "mobile-app" } },
//   { status: 401 },
//   { status: 405, allow: ["GET", "POST"] },
//   { status: 404 },
// ]
```

## Constraints

- `0 <= routes.length <= 200`, `0 <= requests.length <= 2000`. Param names within one pattern are unique.
- Results are compared as JSON: key order inside an object doesn't matter, array order does.

## Hints

- Matching must be per segment. A string prefix check would let `/api/users` match `/api/usersettings`.
- Look up keys with `Object.hasOwn`. Plain `config.apiKeys[key]` finds things like `toString` on the prototype.
