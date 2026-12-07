---
title: Idempotency-Key Store
slug: idempotency-key-store
chapter: idempotency
difficulty: medium
xp: 50
---

## Problem

You're building the idempotency layer of a payments API, like the `Idempotency-Key` header in the [Idempotency](/chapters/idempotency) chapter. Implement the in-memory key store that decides, for each incoming request, whether the handler should run, replay a stored response, or be refused.

Implement `run(options, ops)`. It creates **one** store with `options = { ttlMs, lockTimeoutMs }`, applies every operation in `ops` in order, and returns an array with one result per operation.

Records are identified by **(scope, key)**: `scope` is the account (always a non-empty string), `key` is the client's idempotency key. The same key in two scopes means two unrelated records. `now` is a timestamp in milliseconds; it never decreases from one op to the next.

### Operations

**`["begin", scope, key, payload, now]`**: a request arrives. `payload` is any JSON value (the request body). Return an object, checking in this order:

1. `key` isn't a string of 1 to 255 characters: `{ "type": "invalid" }`. Nothing is stored.
2. If a record exists and has **expired** (`now >= createdAt + ttlMs`, where `createdAt` is the `now` of the `begin` that created it), delete it and continue as if it never existed.
3. No record: create one in state `in_progress` (`createdAt = lockedAt = now`) and return `{ "type": "execute" }`.
4. The record's payload differs from `payload`: `{ "type": "mismatch" }`. Two payloads are the same if they're equal as JSON values **ignoring object key order** (array order and value types still matter: `1` and `"1"` differ).
5. The record is `completed`: `{ "type": "replay", "status": <stored status>, "body": <stored body> }`.
6. The record is `in_progress`:
   - if the lock is stale (`now - lockedAt >= lockTimeoutMs`; the first attempt probably crashed), set `lockedAt = now` and return `{ "type": "execute" }`;
   - otherwise `{ "type": "in_progress" }`.

**`["complete", scope, key, status, body, now]`**: the handler finished; store its response. If a live (unexpired, see rule 2) record exists and is `in_progress`, mark it `completed`, store `status` and `body`, and return `true`. Otherwise (invalid key, no record, expired, already completed) return `false` and change nothing. Any status is stored, including `500`s.

**`["fail", scope, key, now]`**: the handler failed *before* any side effect, so the key should be released. If a live record exists and is `in_progress`, delete it and return `true`; otherwise return `false`. A completed record can never be released.

## Example

```js
run({ ttlMs: 86400000, lockTimeoutMs: 30000 }, [
  ["begin",    "acct_1", "key-1", { amount: 500 }, 0],
  ["begin",    "acct_1", "key-1", { amount: 500 }, 5],
  ["complete", "acct_1", "key-1", 201, { id: "pay_1" }, 10],
  ["begin",    "acct_1", "key-1", { amount: 500 }, 20],
  ["begin",    "acct_1", "key-1", { amount: 900 }, 30],
]);
// => [
//   { type: "execute" },                                  first time: run the handler
//   { type: "in_progress" },                              concurrent retry: 409
//   true,                                                 response stored
//   { type: "replay", status: 201, body: { id: "pay_1" } },
//   { type: "mismatch" }                                  same key, different body: 422
// ]
```

## Constraints

- `0 <= ops.length <= 1000`; `1 <= ttlMs, lockTimeoutMs <= 10^9`.
- Return plain objects, arrays, booleans; results are compared as JSON.
- Keys and scopes are arbitrary strings: make sure `("ab", "c")` and `("a", "bc")` are different records.

## Hints

- Think about which checks a real server must do *atomically*; here everything is single-threaded, but the order of the rules above is what a database transaction would enforce.
- For rule 4 you need a canonical form of a JSON value. `JSON.stringify` alone isn't enough, because it keeps object key order.
