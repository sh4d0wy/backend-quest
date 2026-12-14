---
title: Refresh Tokens
slug: refresh-tokens
category: auth-security
order: 4
must: false
xp: 10
summary: A long-lived, revocable credential that mints short-lived access tokens, and the rotation and reuse-detection rules that make it safe.
readingMinutes: 12
exercises: []
---

## TL;DR

- An **access token** is short-lived (minutes) and sent to the API on every request. A **refresh token** is long-lived (days to months), sent only to the authorization server to get a *new* access token.
- Why two tokens: a stolen access token is useful for minutes; the refresh token is exposed rarely (one endpoint, back channel) and, unlike a self-contained JWT, can be **revoked server-side**.
- Best practice is **refresh token rotation**: every refresh returns a new refresh token and invalidates the old one. Presenting an already-used token signals theft, so you revoke the whole **token family**.
- Store refresh tokens **hashed** server-side, as opaque random strings. In browsers keep them in an `HttpOnly; Secure; SameSite` cookie (or behind a BFF), not `localStorage`.
- Tie them to a session or device so users can "log out of all devices", and cap both idle and absolute lifetime.

## Why not just one long-lived token?

A single JWT valid for 30 days cannot be revoked (see [Session vs JWT](/chapters/session-vs-jwt)); a single token valid for 5 minutes forces a login every 5 minutes. Splitting the roles solves both:

| | Access token | Refresh token |
|---|--------------|---------------|
| Lifetime | 5 to 15 minutes | days to months |
| Sent to | resource servers, every request | authorization server only, token endpoint |
| Format | JWT (verified locally) or opaque | opaque random string, looked up in a DB |
| Revocation | by expiry | immediate, delete the row |
| Exposure | high (every call, many services) | low (one endpoint) |

## The refresh flow with rotation

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant AS as Auth server
    participant DB as Token store
    participant API as Resource API
    C->>API: request with access token (expired)
    API-->>C: 401 invalid_token
    C->>AS: POST /token grant_type=refresh_token, refresh_token=R1
    AS->>DB: find hash(R1): family F, status active?
    DB-->>AS: active
    AS->>DB: mark R1 used, insert R2 (family F)
    AS-->>C: new access token A2 + refresh token R2
    C->>API: retry with A2
    API-->>C: 200
```
*Figure: each refresh consumes one refresh token and issues the next one in the same family.*

### Reuse detection

If R1 shows up again after R2 was issued, either the legitimate client or a thief holds a stale copy, and the server cannot tell which. The safe response is to **revoke the entire family**, forcing a fresh login.

```mermaid
flowchart TD
    A[POST /token with refresh token X] --> B{hash X found?}
    B -- no --> R401[400 invalid_grant]
    B -- yes --> C{expired or revoked?}
    C -- yes --> R401
    C -- no --> D{already used?}
    D -- yes --> E[Reuse detected:<br/>revoke whole family,<br/>log security event] --> R401
    D -- no --> F[Mark used, issue new access + refresh token<br/>same family] --> OK[200]
```
*Figure: server-side decision on a refresh request. The "already used" branch is what turns rotation into theft detection.*

A small **grace window** (a few seconds) for the previous token tolerates a client that lost the response of a successful refresh, or two tabs refreshing at once. Without it, flaky networks log users out.

## Implementation sketch

```js
import crypto from "node:crypto";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

async function refresh(presented) {
  const row = await db.oneOrNone(
    "SELECT * FROM refresh_tokens WHERE token_hash = $1", [sha256(presented)]
  );
  if (!row || row.expires_at < new Date() || row.revoked_at) throw invalidGrant();

  if (row.used_at) {
    // Reuse: someone has a stale copy. Burn the family.
    await db.none("UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1", [row.family_id]);
    throw invalidGrant();
  }

  const next = crypto.randomBytes(32).toString("base64url"); // 256-bit opaque
  await db.tx(async (t) => {
    // The WHERE used_at IS NULL makes concurrent refreshes race safely: one wins.
    const { rowCount } = await t.result(
      "UPDATE refresh_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL", [row.id]
    );
    if (!rowCount) throw invalidGrant();
    await t.none(
      `INSERT INTO refresh_tokens (family_id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [row.family_id, row.user_id, sha256(next), row.expires_at] // keep the ABSOLUTE expiry
    );
  });
  return { access_token: signAccessJwt(row.user_id), refresh_token: next, expires_in: 900 };
}
```

Notes: a fast hash (SHA-256) is fine here because the token has 256 bits of entropy, unlike passwords (see [Password Hashing](/chapters/password-hashing)). Re-check that the user is still active when refreshing, so a disabled account stops at the next refresh.

## Client side

- **Refresh on `401`** (single flight: one in-progress refresh promise shared by concurrent requests), or proactively shortly before `expires_in`.
- Browser SPAs: keep the access token in memory and the refresh token in an `HttpOnly` cookie scoped to the token endpoint path. A BFF that holds both server-side is safer (see [Backend for Frontend](/chapters/backend-for-frontend)).
- Mobile: use the OS keystore (Keychain, Keystore), never plain preferences.
- Public clients cannot use a client secret, so rotation plus reuse detection (or sender-constrained tokens with DPoP) is what protects them.

## Lifetimes and policy

- **Idle (sliding) timeout** such as 30 days, and an **absolute maximum** such as 90 days, after which the user must authenticate again. Rotation must not extend the absolute limit forever.
- Revoke on logout, password change, MFA reset, and "sign out everywhere". Show active sessions (device, IP, last used).
- Scopes: a refresh grants at most the originally granted scopes.
- `offline_access` is the OIDC scope that asks for a refresh token (see [OAuth 2.0 & OpenID Connect](/chapters/oauth2-openid-connect)).

## Real-world examples

- **Auth0 and Okta** offer rotating refresh tokens with reuse detection and a configurable leeway.
- **Google OAuth** issues refresh tokens for offline access; they can be revoked in the account's security page, and unused ones expire.
- **Mobile banking and social apps** stay logged in for months through refresh tokens kept in the secure enclave or keystore.
- **GitHub** user-to-server tokens from GitHub Apps expire in hours and come with refresh tokens that rotate.

## Trade-offs

- **Short access TTL vs refresh load.** Shorter means a smaller theft window and more calls to the auth server.
- **Rotation vs complexity.** Rotation catches theft but needs a grace window, concurrency handling and a store; static refresh tokens are simple but a stolen one works until it expires.
- **Stateful refresh tokens vs "stateless".** You accept one DB lookup per refresh (rare) to gain revocation.
- **Long absolute lifetime vs security.** Longer is friendlier; stricter is safer for high-risk apps.

## Common pitfalls

1. Refresh tokens in `localStorage` where any XSS can steal a months-long credential.
2. Storing them in plaintext in the database; store hashes.
3. Rotation without a grace window, so network blips and multi-tab races log users out.
4. Rotation that resets the absolute lifetime, creating immortal sessions.
5. Concurrent refresh requests all sent by the client, tripping reuse detection against yourself.
6. Not revoking on password change or logout.
7. Using a JWT as the refresh token and then having no way to revoke it.
8. Sending refresh tokens to resource servers, which should only ever see access tokens.
9. Forgetting to re-evaluate the user's status and roles when refreshing.

## Interview questions

### Q: Why have both access and refresh tokens?

To get short exposure windows without constant logins. The access token is sent everywhere and verified statelessly, so it must be short-lived. The refresh token is used rarely, only against the auth server, and is stored server-side so it can be revoked. Theft of an access token is limited to minutes.

### Q: What is refresh token rotation and what does it give you?

Each use of a refresh token returns a new one and invalidates the old. If an old token is presented again, the server knows two parties hold copies, revokes the whole family and forces re-login. It turns silent, long-term token theft into a detectable event.

### Q: How do you handle two tabs refreshing at the same time?

Serialize on the client (a shared in-flight promise, or a lock via `BroadcastChannel`/Web Locks) and tolerate it on the server with a short grace window for the previous token, plus an atomic "mark used" update so only one request wins.

### Q: Where do you store a refresh token in a browser app?

In an `HttpOnly; Secure; SameSite` cookie restricted to the refresh endpoint, or keep it on a BFF and give the browser only a session cookie. Not `localStorage`, because XSS would expose a long-lived credential.

### Q: Should the refresh token be a JWT?

Normally no. It is only ever validated by the authorization server, so an opaque random string looked up by hash gives revocation and leaks nothing. A JWT refresh token adds size and no benefit unless you deliberately want stateless validation, which defeats the purpose.

### Q: A refresh token was stolen. What happens with and without rotation?

Without rotation the thief refreshes until the token expires or is manually revoked. With rotation, whichever party uses the old token second triggers reuse detection, the family is revoked and both are logged out; the attacker's access ends at the current access token's expiry.

## Further reading

- RFC 6749 section 1.5 and section 6 (refresh tokens); RFC 9700 (OAuth security BCP, rotation and sender-constraining).
- RFC 9449 *OAuth 2.0 Demonstrating Proof of Possession (DPoP)*.
- Auth0 docs, "Refresh Token Rotation"; OWASP Session Management Cheat Sheet.

## Hands-on practice

You will implement refresh token rotation with reuse detection: short-lived access tokens, single-use refresh tokens stored hashed, and a token family that is revoked when an old refresh token is replayed.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `auth.js` with an in-memory `families` Map: `familyId -> { userId, currentHash, revoked }`.
2. Implement `login(userId)`: create a family, issue an access token (a signed value using HMAC from `node:crypto`, `exp` 60 seconds) and a random refresh token `familyId.secret`, storing `sha256(secret)` as `currentHash`.
3. Implement `refresh(token)`: split the token, look up the family, reject if revoked, compare the hash in constant time, then rotate by issuing a new secret and replacing `currentHash`.
4. On a hash mismatch for an existing family (a reuse of an old token), set `revoked = true` and reject.
5. Expose `POST /login` and `POST /refresh` with `node:http` and drive them with curl or a `fetch` script.
6. Simulate theft: refresh once to get token B, then replay the original token A. Then try token B. Both must now fail.

### Done when

- [ ] A refresh returns a new refresh token and the old one stops working.
- [ ] Replaying an already rotated token revokes the whole family, so even the latest token fails.
- [ ] Only hashes of refresh secrets are stored.
- [ ] Expired access tokens are rejected and refreshed successfully through `/refresh`.

### Stretch

- Add a grace window of a few seconds for concurrent refreshes from the same client.
- Add an absolute lifetime of the family (for example 30 days) independent of rotation.
