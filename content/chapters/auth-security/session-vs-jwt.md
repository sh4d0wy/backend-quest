---
title: Session vs JWT Authentication
slug: session-vs-jwt
category: auth-security
order: 2
must: true
xp: 20
summary: Server-side sessions store state and are trivially revocable; JWTs carry signed state and scale statelessly but are hard to revoke, so the choice is really about where state lives.
readingMinutes: 20
exercises: []
---

## TL;DR

- HTTP is stateless, so after login the server must recognize the client on every later request. There are two families: **server-side sessions** (an opaque random ID in a cookie, the data lives on the server) and **self-contained tokens** such as **JWTs** (the data is inside the token, signed so it cannot be forged).
- **Sessions**: easy revocation and small cookie, but a store lookup per request and shared storage (Redis) once you have more than one server.
- **JWTs**: no lookup, any service holding the key can verify, ideal across services and domains; but **you cannot revoke one before it expires** without reintroducing state, and everything inside is readable by the client.
- A JWT is **signed, not encrypted** (unless you use JWE). Never put secrets in it.
- Default advice for a typical first-party web app: **server-side sessions in an `HttpOnly; Secure; SameSite` cookie**. Reach for JWTs for service-to-service calls, third-party APIs and mobile or SPA clients of a separate API, paired with short lifetimes and [refresh tokens](/chapters/refresh-tokens).
- "Stateless JWT sessions" is mostly a myth at scale: once you need logout, ban, or password-change invalidation you add a denylist or version check, which is state again.

## The problem: remembering who you are

After [authentication](/chapters/authentication-vs-authorization), the server hands the client something to present on each request. Whatever it is, it must be:

- **Unforgeable**: only the server can create valid ones.
- **Verifiable** on every request, cheaply.
- **Limited in lifetime** and ideally **revocable**.
- **Protected in transit and at rest** on the client.

Sessions and JWTs satisfy these in two different ways: sessions by making the credential a meaningless random key into server state; JWTs by making it a cryptographically signed statement that is its own proof.

## Server-side sessions

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant S as App server
    participant R as Session store (Redis)
    B->>S: POST /login (email, password)
    S->>S: verify password hash
    S->>R: SET sess:9f2c... {userId:42, roles, createdAt} EX 3600
    S-->>B: 200, Set-Cookie: sid=9f2c... (HttpOnly, Secure, SameSite=Lax)
    B->>S: GET /orders (Cookie: sid=9f2c...)
    S->>R: GET sess:9f2c...
    R-->>S: {userId:42, ...}
    S-->>B: 200 orders for user 42
    B->>S: POST /logout
    S->>R: DEL sess:9f2c...
    S-->>B: Set-Cookie: sid cleared (Max-Age=0)
```
*Figure: the session ID is just a key. All authority lives in the store, so deleting the entry logs the user out everywhere, immediately.*

### How it works

1. On login, generate a **cryptographically random** ID (at least 128 bits from a CSPRNG: `crypto.randomBytes(32)`). Predictable IDs are session-hijack bait.
2. Store `sessionId -> { userId, roles, createdAt, lastSeen, ip, userAgent, ... }` in a store with TTL.
3. Send the ID in a cookie with the right flags (below).
4. On every request, look it up; missing or expired means `401`.
5. On logout, password change or admin action, delete the entry.

### Where to store sessions

| Store | Pros | Cons |
|-------|------|------|
| In-process memory | zero latency | lost on restart, not shared between instances (needs sticky sessions, see [Load Balancing](/chapters/load-balancing)) |
| Redis / Memcached | fast, TTL built in, shared | extra dependency; loss of the store logs everyone out unless persisted (see [Redis Basics](/chapters/redis-basics)) |
| SQL database | durable, queryable ("list my devices") | slower, needs cleanup of expired rows |
| Signed/encrypted cookie holding the data ("cookie session") | no server store | size limit ~4 KB, revocation problem again: it is a token |

### Cookie flags

```
Set-Cookie: sid=9f2c...; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600
```

- `HttpOnly`: JavaScript cannot read it, so an XSS bug cannot steal the session ID directly (the attacker can still act *as* the user from the page).
- `Secure`: only sent over HTTPS (see [HTTPS & TLS](/chapters/https-tls)).
- `SameSite=Lax` (or `Strict`): the browser does not attach the cookie to most cross-site requests, which blunts [CSRF](/chapters/xss-csrf). Cookies are sent automatically, so CSRF defenses are mandatory with sessions.
- `__Host-` prefix (`__Host-sid`): forces `Secure`, `Path=/`, and no `Domain`, so subdomains cannot overwrite it.

### Session security measures

- **Rotate the ID on login** (and privilege change) to stop session fixation, where an attacker plants a known ID before the victim logs in.
- **Idle timeout and absolute timeout**: e.g. 30 min idle, 12 h absolute.
- **Keep the data server-side.** The lookup returns fresh roles, so permission changes apply at once.
- **Hash the ID in the store** if a store leak should not hand out live sessions (store `sha256(id)`).

## JWT

A **JSON Web Token** (RFC 7519) is three Base64URL parts joined by dots:

```
eyJhbGciOiJSUzI1NiIsImtpZCI6IjIwMjYtMDEifQ.eyJzdWIiOiI0MiIsInJvbGVzIjpbInVzZXIiXSwiZXhwIjoxNzY1MDAwMDAwfQ.<signature>
   header                                       payload (claims)                                                  signature
```

- **Header**: algorithm (`alg`) and key ID (`kid`).
- **Payload**: claims. Registered ones: `iss` (issuer), `sub` (subject), `aud` (audience), `exp` (expiry), `nbf` (not before), `iat` (issued at), `jti` (unique ID). Plus your own (`roles`, `tenant`).
- **Signature**: over `base64url(header) + "." + base64url(payload)`.

Signed JWTs are technically **JWS**. Anyone can decode the payload (it is only Base64, not encryption); the signature just proves it was not changed and who made it. An encrypted JWT (**JWE**) exists but is rare in practice.

### Signing algorithms

| Algorithm | Type | Use |
|-----------|------|-----|
| HS256 | HMAC with a shared secret | single service, or services that all may *issue* tokens |
| RS256 / ES256 / EdDSA | asymmetric: private key signs, public key verifies | many verifiers, one issuer; publish the public keys at a **JWKS** endpoint so services verify without being able to mint tokens |

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as Auth service (private key)
    participant API as Orders API (public key via JWKS)
    C->>A: POST /login
    A-->>C: access JWT (exp: 15 min), signed with private key
    C->>API: GET /orders, Authorization: Bearer <jwt>
    API->>API: verify signature, exp, iss, aud (no network call)
    API-->>C: 200 orders
    Note over API: Roles come from the token.<br/>If the user is banned now, the token still works until exp.
```
*Figure: JWT verification is local. That is the scalability win and the revocation weakness.*

### Verifying a JWT correctly

Verification is more than checking the signature. The checklist:

1. **Pin the algorithm.** Accept only the algorithm(s) you expect. Historic bugs: `alg: none` accepted as "unsigned token is valid", and **algorithm confusion** where an RS256 public key is fed as an HMAC secret to a verifier that trusts the header's `alg`.
2. Verify the signature with the key identified by `kid` from *your* trusted key set.
3. Check `exp`, `nbf` (small clock-skew leeway), `iss` and `aud`. A token meant for service A must not be accepted by service B.
4. Treat all claims as untrusted input until 1 to 3 pass.

```js
import { jwtVerify, SignJWT, createRemoteJWKSet } from "jose";

// Issuer side
const token = await new SignJWT({ roles: ["user"], tenant: "acme" })
  .setProtectedHeader({ alg: "ES256", kid: "2026-12" })
  .setSubject("42")
  .setIssuer("https://auth.example.com")
  .setAudience("orders-api")
  .setIssuedAt()
  .setExpirationTime("15m")
  .setJti(crypto.randomUUID())
  .sign(privateKey);

// Verifier side (any service): keys fetched and cached from the JWKS endpoint
const jwks = createRemoteJWKSet(new URL("https://auth.example.com/.well-known/jwks.json"));

async function authenticate(req, res, next) {
  try {
    const token = req.get("authorization")?.replace(/^Bearer /, "");
    const { payload } = await jwtVerify(token, jwks, {
      issuer: "https://auth.example.com",
      audience: "orders-api",
      algorithms: ["ES256"],          // pin it
      clockTolerance: 5,              // seconds
    });
    req.principal = { id: payload.sub, roles: payload.roles, tenant: payload.tenant };
    next();
  } catch {
    res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "invalid_token" });
  }
}
```

## The revocation problem

A JWT is valid until `exp` because verification is purely local. Suppose an employee is fired, a user logs out, a device is stolen or a password is changed. The token still verifies. Options:

| Approach | How | Cost |
|----------|-----|------|
| Short expiry (5-15 min) + [refresh token](/chapters/refresh-tokens) | damage window is minutes; revoke the refresh token | an extra flow; still a window |
| Denylist of `jti` | store revoked IDs until their `exp` | a lookup per request: you rebuilt sessions, but the set is small |
| Per-user token version | `tokenVersion` claim compared to a DB/cache value | lookup per request |
| Rotate signing key | invalidates everyone | blunt emergency tool |
| Introspection (OAuth, RFC 7662) | the API asks the auth server "is this token active?" | a network call per request |

Each of these puts state back. That is the honest summary: **statelessness and instant revocation are in direct tension**.

## Where the client keeps the token

| Storage | XSS risk | CSRF risk | Notes |
|---------|----------|-----------|-------|
| `localStorage` / `sessionStorage` | any injected script can read and exfiltrate the token | none (not auto-sent) | the common SPA default and the common mistake |
| `HttpOnly` cookie | script cannot read it | yes: auto-sent, so use `SameSite` and CSRF tokens | the sturdier browser choice; a JWT in a cookie is fine |
| In memory (JS variable) | script can still use it while the page lives | none | lost on reload, so pair with a refresh cookie |

Putting a JWT in an `HttpOnly` cookie gives you the signed-claims format with the cookie's browser protections. Whether the payload is a random ID or a JWT, the transport hardening is the same.

## Head-to-head

| Aspect | Server session | JWT (stateless) |
|--------|----------------|-----------------|
| State | on server | in the token |
| Per-request cost | store lookup (sub-millisecond on Redis) | signature check (CPU only) |
| Revocation / logout | instant: delete the entry | not until expiry, unless you add state |
| Permission changes | next request | next token (minutes) |
| Size on the wire | ~32-byte ID | 300 bytes to several KB, sent on every request |
| Cross-service / cross-domain | needs shared store or a gateway | natural: any holder of the public key verifies |
| Browser auto-protections | cookie flags | only if put in a cookie |
| Data visible to client | no | yes (signed, not secret) |
| Horizontal scale | needs shared store | needs nothing extra |
| Typical fit | first-party web apps | APIs, mobile, microservices, third-party access |

## Hybrid patterns most production systems use

- **Opaque session cookie at the edge, JWT internally.** The gateway/BFF holds the session (see [Backend for Frontend](/chapters/backend-for-frontend)), looks up the user and mints a short-lived JWT to pass to internal services. Browsers never see JWTs; services never query the session store.
- **Short-lived access JWT + long-lived rotating opaque refresh token**: the standard for mobile and SPA clients (see [Refresh Tokens](/chapters/refresh-tokens)).
- **Opaque (reference) access tokens + introspection**: what many OAuth providers offer when instant revocation matters more than latency (see [OAuth 2.0 & OpenID Connect](/chapters/oauth2-openid-connect)).

## Real-world examples

- **Rails, Django, Laravel, Express-session** default to server-side sessions in cookies; Django and Rails also support signed-cookie sessions.
- **Auth0, Okta, AWS Cognito, Keycloak** issue JWT access and ID tokens and expose JWKS endpoints so APIs verify locally.
- **Google / GitHub web login** keeps you logged in with opaque session cookies, while their APIs accept OAuth bearer tokens.
- **Microservices at scale** commonly use a gateway that validates the external credential and forwards a signed internal identity (see [API Gateway](/chapters/api-gateway)).
- **Kubernetes service accounts** use signed JWTs that workloads present to the API server and to cloud identity federation.

## Trade-offs

- **Revocation vs scalability.** Sessions win revocation; JWTs win verification cost. Short TTLs narrow the JWT gap at the cost of refresh traffic.
- **Simplicity vs flexibility.** Sessions: one cookie, one store, few ways to go wrong. JWTs: algorithms, key rotation, claim validation, storage: many sharp edges.
- **Payload size vs lookups.** Embedding many permissions bloats every request; fetching them costs a lookup.
- **Freshness vs speed.** Claims are a snapshot; a lookup is current.
- **Coupling.** Session stores couple every service to one store; JWTs couple them to the claim schema and key distribution.

## Common pitfalls

1. **Using JWTs "because they're modern"** for a monolith with one database, then needing logout and building a denylist.
2. **Long-lived JWTs** (days or weeks) with no revocation path.
3. **Not pinning `alg`**, accepting `none`, or letting the token pick the key.
4. **Skipping `aud` and `iss` checks**, so a token from another service or tenant is accepted.
5. **Secrets or PII in the payload** (it is only Base64 encoded).
6. **Weak HS256 secrets** that can be brute-forced offline; use 256 bits of randomness.
7. **JWT in `localStorage`** on a site with any XSS exposure.
8. **Predictable session IDs** (counters, timestamps, `Math.random`).
9. **No rotation at login** (fixation) and no invalidation on password change.
10. **Forgetting CSRF protection** when using cookies for either approach.
11. **Treating the roles in a token as always current**, then being surprised that a demoted admin still acts as admin for 15 minutes.

## Interview questions

### Q: What is the difference between session-based and JWT-based authentication?

With sessions the server stores the user's state and the client holds only an opaque random ID in a cookie; each request is a lookup. With JWTs the state (claims) is inside a signed token the client stores and sends; the server verifies the signature and trusts the claims with no lookup. Sessions revoke instantly and keep data private; JWTs verify statelessly across services but cannot be revoked before expiry without adding state.

### Q: How do you log a user out with JWTs?

You cannot truly invalidate a self-contained token. Practical answers: keep access tokens short-lived and revoke the refresh token on logout; delete the token client-side (which does not stop a stolen copy); maintain a denylist of `jti` values until their `exp`; or keep a per-user token version that is checked. All except client deletion reintroduce server state.

### Q: Is a JWT encrypted?

A standard signed JWT is not: the header and payload are Base64URL encoded and readable by anyone. The signature guarantees integrity and authenticity, not confidentiality. JWE exists for encryption, but the usual guidance is to keep sensitive data out of tokens entirely.

### Q: What is the "alg: none" attack and algorithm confusion?

Some early libraries trusted the token's `alg` header. An attacker could set `alg: none` and strip the signature, or take an RS256 public key (public by design) and use it as the HMAC secret with `alg: HS256`, signing a forged token the server accepted. Defence: the verifier fixes the allowed algorithms and key type itself and never lets the token choose.

### Q: Where should a SPA store its token, localStorage or cookie?

`localStorage` is readable by any script, so one XSS bug leaks a long-lived credential. An `HttpOnly; Secure; SameSite` cookie cannot be read by script but is sent automatically, so you add CSRF protection (SameSite, CSRF token or custom header check). In-memory access token plus an `HttpOnly` refresh cookie is a strong combination. A BFF that keeps tokens server-side and gives the browser only a session cookie is stronger still.

### Q: How do sessions scale horizontally?

Move the session state out of the app servers: a shared Redis (or database) keyed by session ID, so any instance can serve any request. Alternatives are sticky sessions at the load balancer (fragile: lost on restart, uneven load) or signed-cookie sessions (stateless but with the same revocation problem as JWTs). Redis lookups are sub-millisecond, so the "sessions don't scale" claim is usually overstated.

### Q: How would you design auth for microservices?

Authenticate once at the gateway: the browser has a session cookie or the mobile app has an access token. The gateway validates it and passes a short-lived internal JWT (with `sub`, `aud`, scopes, tenant) to services, which verify it locally with the issuer's public key from a JWKS endpoint, rotating keys by `kid`. Each service enforces its own authorization. Use mTLS between services to authenticate the calling service itself (see [Service Mesh](/chapters/service-mesh)).

### Q: What is session fixation and how do you prevent it?

An attacker obtains or sets a valid session ID, tricks the victim into using it (link, injected cookie), and after the victim logs in the attacker's known ID is now authenticated. Prevent it by issuing a new session ID at login and at any privilege change, never accepting IDs from URLs, and using strict cookie flags.

### Q: Why use short-lived access tokens?

Because they bound the damage from theft and the staleness of claims: a stolen token works for minutes, a role change takes effect at the next refresh. The cost is a refresh round-trip, which is why they are paired with refresh tokens that can be revoked server-side.

## Further reading

- RFC 7519 *JSON Web Token*; RFC 7515 (JWS); RFC 8725 *JWT Best Current Practices*; RFC 7662 (token introspection).
- RFC 6265bis, *Cookies: HTTP State Management Mechanism* (SameSite, prefixes).
- OWASP Session Management Cheat Sheet; OWASP JWT Cheat Sheet.
- Auth0 blog, "Critical vulnerabilities in JSON Web Token libraries" (2015).
- jose library docs (panva/jose) for modern JWT handling in Node.js.

## Hands-on practice

You will implement both approaches side by side in one `node:http` server and compare revocation: a server-side session store with an opaque cookie versus a signed stateless token you cannot easily revoke.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `server.js` with a hard-coded user and `POST /session/login` that creates a random session id (`crypto.randomUUID()`), stores it in a `Map`, and sets `Set-Cookie: sid=...; HttpOnly; SameSite=Lax; Path=/`.
2. Add `GET /session/me` that reads the cookie and returns the user, and `POST /session/logout` that deletes the entry.
3. Add `POST /jwt/login` that builds a JWT by hand: base64url header and payload (`sub`, `exp` in 5 minutes), signed with HMAC-SHA256 from `node:crypto`. Return it in JSON.
4. Add `GET /jwt/me` that verifies the signature with `timingSafeEqual`, checks `exp`, and rejects `alg` values other than `HS256`.
5. Test revocation: log out of the session and call `/session/me` with the old cookie (fails). Then there is no equivalent for the JWT: call `/jwt/me` with the old token and see it still works.
6. Implement a denylist of `jti` values for JWTs and note what that does to the statelessness advantage.
7. Tamper with the JWT payload (change `sub`) and confirm verification fails.

### Done when

- [ ] After logout the old session cookie is rejected immediately.
- [ ] A tampered JWT or one with `alg: none` is rejected.
- [ ] Before adding the denylist a logged-out JWT still works, and you can explain why.
- [ ] The session cookie has `HttpOnly` and `SameSite` attributes visible in `curl -i`.

### Stretch

- Add short-lived JWT access tokens in front of the session as a hybrid.
- Sign the JWT with RS256 using `crypto.generateKeyPairSync` so verifiers need only the public key.
