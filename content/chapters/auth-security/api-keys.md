---
title: API Keys
slug: api-keys
category: auth-security
order: 6
must: false
xp: 10
summary: Long-lived secrets that identify a calling application; simple and ubiquitous, but they need hashing, scoping, rotation and rate limits to be safe.
readingMinutes: 12
exercises: []
---

## TL;DR

- An **API key** is a long random string that identifies (and weakly authenticates) a **client application or service**, not a person. It is sent with each request, usually in a header.
- It is a **bearer credential**: anyone holding it can use it. Therefore: HTTPS only, never in URLs, never in client-side code you ship, and never logged.
- Server side: generate with a CSPRNG, show it **once**, store only a **hash**, keep a short non-secret **prefix** for lookup and display, attach **scopes**, an **owner**, an **expiry** and a **last-used** timestamp.
- Use API keys for simple server-to-server access and developer platforms. For acting on behalf of users, use [OAuth 2.0](/chapters/oauth2-openid-connect); for browser sessions, use [sessions or JWTs](/chapters/session-vs-jwt).
- Pair keys with per-key [rate limiting](/chapters/rate-limiting), rotation without downtime (two active keys) and leak detection.

## What an API key is (and isn't)

An API key answers "which application is calling?" It is typically used for:

- **Identification and metering**: billing, quotas and analytics per customer.
- **Coarse authentication** of server-to-server calls.
- **Access control** via scopes attached to the key.

It is *not* user authentication, carries no user consent, and has no built-in expiry or standard format (unlike OAuth tokens). A key shipped in a mobile app or browser JavaScript is public: anyone can extract it. Such "publishable" keys (Stripe, Google Maps) are safe only because they are restricted by origin, app ID or very narrow scope.

## How clients send it

| Method | Verdict |
|--------|---------|
| `Authorization: Bearer sk_live_...` | Preferred; standard header, redacted by most log tooling |
| Custom header, e.g. `X-API-Key: ...` | Common and fine |
| Query string `?api_key=...` | Avoid: lands in access logs, browser history, referrer headers, proxies |
| Request body | Awkward; mixes credentials with payload |

Always over TLS (see [HTTPS & TLS](/chapters/https-tls)).

## Designing key issuance and storage

```mermaid
flowchart TD
    A[User clicks Create API key] --> B[Generate 32 random bytes<br/>crypto.randomBytes]
    B --> C[Format: prefix + id + secret<br/>sk_live_a1b2c3d4_XXXXXXXX]
    C --> D[Store: id, prefix, SHA-256 hash of secret,<br/>owner, scopes, expires_at]
    C --> E[Show full key ONCE to the user]
    D --> F[(Database)]
    G[Request with key] --> H[Parse id from key, load row]
    H --> I{hash matches<br/>timing-safe compare?}
    I -- no --> R[401]
    I -- yes --> J{expired, revoked,<br/>scope ok?}
    J -- no --> R2[401 or 403]
    J -- yes --> K[Set principal = key owner + scopes<br/>update last_used, apply rate limit]
```
*Figure: issuance shows the key once and stores only a hash; verification looks up by the public id, then compares hashes.*

Key points:

- **High entropy**: 128 to 256 bits from `crypto.randomBytes`. Never derive from user data or `Math.random`.
- **Store a hash, not the key.** Because the key is random and long, a fast hash such as SHA-256 is sufficient (slow password hashes are for low-entropy human passwords, see [Password Hashing](/chapters/password-hashing)). A database leak then does not expose usable keys.
- **Structured, recognizable format**: `sk_live_<id>_<secret>`. The id enables an indexed lookup (no scanning every hash), the prefix tells users and humans which environment, and a distinctive prefix lets secret scanners (GitHub secret scanning, TruffleHog) detect leaked keys and notify you.
- **Constant-time comparison** (`crypto.timingSafeEqual`) of hashes.
- **Metadata**: owner, name, scopes, created, expires, last used, last IP, status.

```js
import crypto from "node:crypto";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest();

export async function createApiKey(ownerId, scopes) {
  const id = crypto.randomBytes(6).toString("hex");
  const secret = crypto.randomBytes(32).toString("base64url");
  const key = `sk_live_${id}_${secret}`;
  await db.none(
    "INSERT INTO api_keys (id, owner_id, secret_hash, scopes, expires_at) VALUES ($1,$2,$3,$4, now() + interval '1 year')",
    [id, ownerId, sha256(secret), scopes]
  );
  return key; // returned once, never retrievable again
}

export async function authenticateKey(req, res, next) {
  const m = /^Bearer sk_live_([0-9a-f]{12})_([\w-]{43})$/.exec(req.get("authorization") ?? "");
  const row = m && (await db.oneOrNone("SELECT * FROM api_keys WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()", [m[1]]));
  const ok = row && crypto.timingSafeEqual(sha256(m[2]), row.secret_hash);
  if (!ok) return res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "invalid_api_key" });
  req.principal = { type: "api_key", ownerId: row.owner_id, scopes: row.scopes };
  next();
}
```

## Operating keys safely

- **Scopes and least privilege**: read-only keys, per-resource keys, restricted by IP allowlist or origin where possible. A key's permissions should be modelled like a role (see [RBAC](/chapters/rbac)).
- **Rotation without downtime**: allow two active keys per client; the client deploys the new key, then revokes the old. Set expiry and remind owners.
- **Revocation**: immediate, by flipping `revoked_at`. This is the advantage over self-contained JWTs.
- **Rate limits and quotas per key** so one leaked or runaway key cannot take you down (see [Rate Limiting](/chapters/rate-limiting)).
- **Audit logging** of use (never of the secret), anomaly alerts on unusual volume or geography.
- **Leak response**: register your key format with secret scanning programs, offer one-click revoke, notify the owner.
- **Secret handling by clients**: environment variables or a secret manager, not source control (see [Secrets Management](/chapters/secrets-management)).
- **Sandbox vs live keys**: separate prefixes and environments so test code can't hit production.

## API key vs OAuth vs JWT vs mTLS

| | API key | OAuth 2.0 access token | JWT session token | mTLS client cert |
|---|---------|------------------------|-------------------|------------------|
| Identifies | an app/service | an app acting for a user (or itself) | a user session | a service/device |
| Lifetime | long (months) | short, refreshable | short | per certificate |
| Scoped consent | by key config | by user at consent time | claims | by cert subject |
| Revocation | instant (DB flag) | refresh revoke / introspection | hard | CRL/OCSP, short certs |
| Complexity | very low | high | medium | high (PKI) |
| Best for | simple server-to-server, developer APIs | third-party access to user data | first-party apps | internal service meshes |

## Real-world examples

- **Stripe**: secret keys (`sk_live_`, `sk_test_`), publishable keys (`pk_`) for client-side use, and restricted keys with per-resource permissions; keys are shown once and can be rolled with an expiry for the old one.
- **GitHub personal access tokens**: prefixed (`ghp_`, `github_pat_`) so secret scanning can find and auto-revoke leaked ones; fine-grained tokens add per-repo scope and expiry.
- **Google Maps / Firebase web keys**: public by design and protected by HTTP-referrer or app restrictions plus quotas.
- **OpenAI, Twilio, SendGrid**: bearer keys per project with usage metering and dashboards.
- **AWS**: long-term access keys exist but are discouraged in favour of short-lived role credentials.

## Trade-offs

- **Simplicity vs security.** One header and a table is the easiest auth to build and use, but long-lived bearer secrets leak (CI logs, repos, screenshots).
- **Revocability vs statelessness.** A DB lookup per request gives instant revocation; cache by key id for short TTLs to cut cost, accepting a brief delay.
- **Per-user vs per-app keys.** Keys tied to a person break when they leave; tie them to a project or service account.
- **Hashing choice.** SHA-256 is fast for per-request verification and safe given high entropy; HMAC with a server-side pepper adds protection if the DB leaks but not the app secrets.

## Common pitfalls

1. **Storing keys in plaintext** so a database leak compromises every customer.
2. **Keys in URLs**, ending up in logs and referrers.
3. **Embedding secret keys in mobile apps, SPAs or public repos.**
4. **One god-key** with full access instead of scoped keys.
5. **No expiry or rotation story**, so keys live for years.
6. **Comparing with `===`** (timing leak) or doing a full table scan of hashes.
7. **No per-key rate limit or usage visibility.**
8. **Logging request headers** including `Authorization`.
9. **Showing the key again later** (implies you stored it recoverably).
10. **Using API keys for end-user authentication**; they say nothing about which person acted.

## Interview questions

### Q: What is an API key and when would you use one?

A long random string issued per client app that is sent with each request to identify and authenticate it. Good for server-to-server integrations, developer platforms, metering and rate limiting. Not suitable for user login or delegated access to user data, where OAuth or sessions fit.

### Q: How should an API provider store API keys?

Generate them with a CSPRNG, show them once, and store only a hash (SHA-256 is adequate because the key has high entropy), plus an id or prefix for lookup, owner, scopes, expiry and last-used. Compare in constant time. A leaked database then does not reveal usable keys.

### Q: Why not put the API key in the query string?

URLs are logged by servers, proxies and CDNs, saved in browser history and sent in `Referer` headers. A header over TLS keeps the secret out of those places.

### Q: How do you rotate keys without breaking clients?

Support multiple active keys per client. The client creates a new key, deploys it, verifies traffic, then revokes the old one; optionally give the old key a grace expiry. Enforce maximum age and notify owners before expiry.

### Q: API keys vs OAuth 2.0: when would you pick each?

API keys when the caller is your customer's backend acting as itself and simplicity matters. OAuth when a third-party app acts on behalf of an end user who must consent, with short-lived, scoped, refreshable and revocable tokens. Machine-to-machine OAuth (client credentials) is a more rigorous replacement for keys when you need short lifetimes and standard tooling.

### Q: A customer committed their secret key to a public GitHub repo. What do you do?

Revoke or roll it immediately, review usage logs for abuse, notify the customer, and issue a replacement with narrower scope. Prevention: distinctive key prefixes so GitHub secret scanning detects and alerts you, scoped and expiring keys, per-key rate limits and anomaly alerts.

### Q: Is a public "publishable" key a vulnerability?

No, if it can only perform harmless, narrow actions (create a payment token, load a map) and is restricted by origin or app and quotas. The risk is a publishable key with a powerful scope, which is just a leaked secret.

## Further reading

- RFC 6750 (Bearer Token Usage); OWASP REST Security and Secrets Management cheat sheets.
- Stripe docs, "API keys" and "Restricted API keys".
- GitHub docs, "About secret scanning" and token prefixes (GitHub blog, "Behind GitHub's new authentication token formats").
- Google Cloud docs, "Best practices for managing API keys".

## Hands-on practice

You will build a tiny `node:http` API that issues, verifies and revokes API keys the way the chapter describes: a prefixed random key shown once, only a hash stored, and constant-time comparison on lookup.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `server.js` with an in-memory `Map` of key records: `{ id, prefix, hash, scopes, revokedAt }`.
2. Implement `POST /keys`: generate `sk_live_` + 32 bytes from `crypto.randomBytes` (base64url), store only `sha256(key)`, and return the full key in the response exactly once.
3. Implement an `authenticate(req)` helper that reads `Authorization: Bearer <key>`, hashes it, looks it up by hash, and compares with `crypto.timingSafeEqual` on equal-length buffers.
4. Add `GET /data` (requires scope `read`) and `POST /data` (requires scope `write`); return 401 for missing or unknown keys and 403 for a valid key lacking the scope.
5. Add `DELETE /keys/:id` to revoke, and make `authenticate` reject revoked keys immediately.
6. Exercise it with curl:

```bash
curl -s -XPOST localhost:3000/keys -d '{"scopes":["read"]}'
curl -s -H 'Authorization: Bearer <key>' localhost:3000/data
```
7. Dump the `Map` to the console and confirm no plaintext key appears anywhere in it.

### Done when

- [ ] The full key is returned only by `POST /keys` and never again, and the store holds only hashes.
- [ ] A read-only key gets 403 on `POST /data` but 200 on `GET /data`.
- [ ] A revoked key returns 401 on the very next request.
- [ ] A missing header and a wrong key return the same 401 body.

### Stretch

- Add a short visible `prefix` plus last-4 so users can identify keys in a list endpoint without exposing them.
- Add a per-key rate limit of 5 requests per 10 seconds.
