---
title: Authentication vs Authorization
slug: authentication-vs-authorization
category: auth-security
order: 1
must: true
xp: 20
summary: Authentication proves who the caller is; authorization decides what that caller may do, and confusing the two is the root of most access-control bugs.
readingMinutes: 18
exercises: []
---

## TL;DR

- **Authentication (AuthN)** answers "who are you?" It verifies an identity claim with credentials: a password, a passkey, a one-time code, a signed token.
- **Authorization (AuthZ)** answers "what are you allowed to do?" It takes an already-established identity and checks it against a policy for a specific action on a specific resource.
- Authentication happens once per session or token; authorization happens on **every request**, for every resource. Passing the first never implies passing the second.
- HTTP status codes are famously misnamed: `401 Unauthorized` really means "unauthenticated" (no or bad credentials); `403 Forbidden` means "authenticated, but not allowed". Use `404` instead of `403` when even revealing that a resource exists is a leak.
- The most common real-world vulnerability class is **broken access control** (OWASP Top 10 number one since 2021): the user is logged in, but the server never checked that *this* order belongs to *this* user (IDOR / BOLA).
- Authorization belongs on the server, close to the data, and must be **deny by default**. Hiding a button in the UI is not access control.

## Two questions, two layers

Every protected request answers two separate questions in order:

1. **Who is making this request?** (identification and authentication) The result is a *principal*: a user ID, a service account, an API client.
2. **Is that principal allowed to do this to that thing?** (authorization) The result is allow or deny.

```mermaid
flowchart LR
    R[Incoming request] --> A{Authenticated?<br/>valid credential}
    A -- no --> E401[401 Unauthorized<br/>WWW-Authenticate header]
    A -- yes --> P[Principal: user 42, roles, tenant]
    P --> Z{Authorized?<br/>policy: action + resource}
    Z -- no --> E403[403 Forbidden<br/>or 404 to hide existence]
    Z -- yes --> H[Run handler]
```
*Figure: authentication produces a principal; authorization evaluates that principal against a policy for the specific action and resource.*

An airport is a good mental model. The passport check at the gate establishes who you are (authentication). Your boarding pass decides which plane you may board, which lounge you may enter, and which seat is yours (authorization). A valid passport does not let you board any plane, and a valid boarding pass for flight A does not let you walk into the cockpit of flight B.

A third word often appears: **accounting/auditing**, recording who did what. Together, AuthN, AuthZ and audit are called AAA.

## Authentication

### Factors

Authentication proves possession of something an attacker should not have. Credentials fall into factors:

| Factor | Examples | Weakness |
|--------|----------|----------|
| Knowledge (something you know) | password, PIN, security answers | phishable, reusable, guessable, leaked in breaches |
| Possession (something you have) | phone with TOTP app, hardware key (FIDO2), SMS code | theft, SIM swap (SMS), phishing of OTP codes |
| Inherence (something you are) | fingerprint, face | cannot be rotated if leaked; usually local to a device |

**Multi-factor authentication (MFA)** combines factors from *different* categories. Two passwords are not MFA. **Passkeys / WebAuthn** replace the password with a public-key credential: the server stores a public key, the device holds the private key and signs a server challenge, and the signature is bound to the site's origin, which makes phishing largely ineffective.

### What the server actually does

For password login, the server looks up the user, verifies the password against a stored slow hash (see [Password Hashing](/chapters/password-hashing)), and, on success, issues something the client presents on later requests so it does not need to send the password again: a session cookie or a token (see [Session vs JWT](/chapters/session-vs-jwt)). For third-party login, authentication is delegated to an identity provider (see [OAuth 2.0 & OpenID Connect](/chapters/oauth2-openid-connect)). All of it must run over TLS (see [HTTPS & TLS](/chapters/https-tls)).

Details that interviewers like:

- **Do not reveal which half failed.** "Invalid email or password" for both unknown user and wrong password, and similar timing, so attackers cannot enumerate accounts. (Registration and password reset flows leak the same way; return a generic message and email the real result.)
- **Throttle and lock out** repeated failures per account and per IP (see [Rate Limiting](/chapters/rate-limiting)), but beware lockout as a denial-of-service lever; prefer progressive delays or CAPTCHA.
- **Rotate the session identifier on login** to prevent session fixation.
- **Re-authenticate for sensitive operations** (change email, add payee) even in a live session: "step-up" authentication.

### Authentication is not identity proof forever

A token proves that authentication happened *at some time*. The longer a token lives, the more stale that proof is, and the harder it is to revoke. This tension drives most of the session-versus-JWT debate.

## Authorization

Authorization is the decision function:

```
allow = policy(principal, action, resource, context)
```

- **Principal**: who (user, roles, group memberships, tenant, scopes of the token).
- **Action**: what (`read`, `update`, `refund`).
- **Resource**: which object (`order #1234`, owned by user 42, in tenant `acme`).
- **Context**: environment (time, IP, device, MFA level).

### Levels of authorization checks

Checks exist at several levels and you need all of them:

1. **Coarse, endpoint level**: "only logged-in users may call `/orders`", "only admins may call `/admin/*`". Cheap, done in middleware or at the API gateway (see [API Gateway](/chapters/api-gateway)).
2. **Function level**: "may this role call `POST /refunds`?" This is where [RBAC](/chapters/rbac) usually lives.
3. **Object level**: "may this user read *this specific* order?" This must be checked in the handler or data-access layer, because only it knows which object is addressed. Skipping it is **IDOR** (Insecure Direct Object Reference), OWASP calls it **BOLA** (Broken Object Level Authorization).
4. **Field level**: "may this user see `salary` on this record?" Also guards **mass assignment**, where a client sets `isAdmin: true` in a JSON body and the ORM happily saves it.

### Authorization models

| Model | Decision based on | Fits |
|-------|-------------------|------|
| ACL (access control list) | per-resource list of who may do what | file shares, "share this doc with Bob" |
| RBAC | the principal's roles | most business apps (see [RBAC](/chapters/rbac)) |
| ABAC | attributes of user, resource, environment | rules like "managers may approve expenses below their limit during business hours" |
| ReBAC (relationship-based) | graph of relationships (owner, member, parent folder) | Google Drive-like sharing (Zanzibar, SpiceDB, OpenFGA) |
| Scopes (OAuth) | what the *user delegated to an app* | third-party API access |

Real systems combine them: roles for function-level access, ownership checks for object-level, scopes to cap what a delegated token may do.

### Where to enforce it

```mermaid
flowchart TB
    C[Client UI<br/>hides buttons: convenience only] --> GW[API gateway<br/>authN, coarse authZ, rate limits]
    GW --> S[Service handler<br/>function-level check]
    S --> D[Data access layer<br/>object-level check:<br/>WHERE id = ? AND owner_id = ?]
    D --> DB[(Database<br/>optionally row-level security)]
```
*Figure: authorization is layered. The data layer is the last line of defense because it sees the actual object being touched.*

The client is attacker-controlled, so UI checks are cosmetic. A gateway can check the token and coarse scopes but rarely knows ownership. The strongest pattern for object-level checks is to make the *query itself* tenant- and owner-scoped, so a forbidden row is simply never loaded. PostgreSQL row-level security pushes this into the database.

## Code: authN and authZ as separate steps

```js
import express from "express";

const app = express();

// Authentication: establish WHO. Fails with 401.
function authenticate(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer /, "");
  const principal = token && verifyToken(token); // returns { id, roles, tenantId } or null
  if (!principal) {
    return res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "unauthenticated" });
  }
  req.principal = principal;
  next();
}

// Authorization, function level: may this principal do this kind of action? Fails with 403.
const requireRole = (...roles) => (req, res, next) =>
  roles.some((r) => req.principal.roles.includes(r))
    ? next()
    : res.status(403).json({ error: "forbidden" });

app.use(authenticate); // deny by default: everything below needs a principal

// Object level: the query is scoped to the caller, so other users' rows do not exist for them.
app.get("/orders/:id", async (req, res) => {
  const order = await db.oneOrNone(
    "SELECT * FROM orders WHERE id = $1 AND tenant_id = $2 AND (user_id = $3 OR $4)",
    [req.params.id, req.principal.tenantId, req.principal.id, req.principal.roles.includes("support")]
  );
  if (!order) return res.status(404).json({ error: "not found" }); // 404, not 403: don't confirm existence
  res.json(order);
});

app.post("/refunds", requireRole("finance"), async (req, res) => { /* ... */ });
```

Note what the `/orders/:id` handler does *not* do: it never loads the order first and then checks ownership in application code, a pattern that is easy to forget on one of fifty endpoints. Scoping the SQL makes the safe behavior the default.

## 401 vs 403 vs 404

| Situation | Status |
|-----------|--------|
| No credentials, expired token, bad signature | `401` plus `WWW-Authenticate` |
| Valid credentials, role lacks permission | `403` |
| Valid credentials, object is someone else's and its existence is itself sensitive | `404` |
| Valid credentials but the action requires stronger authentication (MFA) | `401` or `403` with a machine-readable reason, e.g. `insufficient_user_authentication` |

## Real-world examples

- **Optus data breach (2022) and countless bug-bounty reports**: an API reachable without proper access control returned customer records for sequential IDs. IDOR-style bugs like this are authorization failures, even when the caller was legitimately logged in.
- **GitHub**: authentication via password + 2FA or SSH key; authorization is layered: org roles, repo permissions, and per-token scopes (fine-grained personal access tokens limit a token to chosen repos and actions).
- **AWS IAM**: a pure authorization engine: identity policies, resource policies, permission boundaries and explicit deny, evaluated on every API call; authentication is SigV4-signed requests.
- **Google Drive**: relationship-based authorization (Zanzibar): "viewer of a folder is viewer of everything in it".
- **Spring Security / Passport.js / Auth0 / Keycloak**: frameworks that centralize authentication and give you hooks for authorization, but object-level rules remain your code.

## Trade-offs

- **Centralized vs distributed enforcement.** A gateway or policy engine (OPA, Cedar, OpenFGA) gives consistent, auditable rules but adds a network hop and a dependency; in-service checks are fast and context-rich but drift between services. Typical answer: authenticate and do coarse checks at the edge, object checks in each service.
- **Stateless claims vs fresh lookups.** Putting roles inside a signed token avoids a database hit per request but means role changes take effect only when the token expires (see [Session vs JWT](/chapters/session-vs-jwt)).
- **Security vs friction.** MFA, step-up and short sessions protect more and annoy more. Apply them by risk: login from a new device, changing payout details.
- **Fine-grained vs simple.** ABAC/ReBAC express anything but are hard to reason about and test; RBAC is easy to explain and audit but suffers role explosion.
- **Fail closed vs fail open.** If the policy service is down, denying everything is safe but an outage; allowing is available but unsafe. Default to closed for writes and sensitive reads.

## Common pitfalls

1. **Authenticating but not authorizing**: any logged-in user can read any ID (IDOR/BOLA). Test every endpoint with a second user's token.
2. **Trusting client-supplied identity**: reading `userId` from the body, query or a hidden form field instead of from the verified token.
3. **Enforcing only in the UI** or only on the "list" endpoint but not the "get by id", "export" or "PDF download" endpoints.
4. **Mass assignment**: binding the whole request body to a model so users can set `role`, `isAdmin`, `ownerId`. Use allow-listed DTOs.
5. **Inconsistent checks across paths**: REST says no, GraphQL or a background job or an internal admin route says yes. Put the check in shared code, not per route.
6. **Default allow**: a new endpoint is open until someone remembers to lock it. Install authentication globally and opt *out* explicitly.
7. **Using 401 and 403 interchangeably**, which breaks clients that refresh a token on `401` (see [Refresh Tokens](/chapters/refresh-tokens)) and loop on `403`.
8. **Leaking through error messages and timing**: "user not found" vs "wrong password".
9. **Confused deputy**: a service uses its own broad privileges on behalf of a user without checking that the user is allowed. Propagate the end user's identity and check it.
10. **Stale authorization**: a fired employee's JWT keeps working for its remaining lifetime.

## Interview questions

### Q: Explain authentication versus authorization with an example.

Authentication verifies identity: logging in with a password plus a TOTP code proves you are user 42. Authorization decides what user 42 may do: they may read their own orders but not user 43's, and only finance staff may issue refunds. Authentication produces the principal; authorization is evaluated on every request against a policy using the principal, action and resource. One is not a substitute for the other: a valid login does not grant access to everything.

### Q: What is the difference between 401 and 403?

`401` means the request lacks valid authentication (missing, expired or invalid credentials) and should include `WWW-Authenticate`; the client can fix it by authenticating or refreshing a token. `403` means the server knows who you are and refuses; re-authenticating will not help. When the existence of a resource is itself sensitive, return `404` instead of `403`.

### Q: What is an IDOR/BOLA vulnerability and how do you prevent it?

The API accepts an object identifier (`/invoices/1001`) and returns it without checking that the caller may access that object, so changing the ID exposes other users' data. Prevent it with object-level checks in a shared layer: scope every query by owner/tenant (`WHERE id=? AND tenant_id=?`), use row-level security, deny by default, and write automated tests that call each endpoint with another user's token. Unguessable IDs (UUIDs) reduce enumeration but are not authorization.

### Q: Where would you put authorization checks in a microservice system?

Authenticate at the edge (gateway validates the token and attaches identity), do coarse role/scope checks there or in middleware, and enforce object-level rules inside each service next to the data, because only the owning service knows the relationships. Propagate the end user's identity (signed token or headers from a trusted gateway), not just a service identity, to avoid confused-deputy problems. Optionally centralize policy in a decision engine such as OPA or OpenFGA while keeping enforcement points in the services.

### Q: Why is "deny by default" important?

Mistakes happen when new code is added. If the default is allow, every forgotten check is a vulnerability; if the default is deny, a forgotten check is a bug report ("I can't access X"). Apply authentication globally, require explicit permission declarations per route, and make the data layer return nothing unless the caller's scope matches.

### Q: Is hiding the "Delete" button for non-admins enough?

No. The client is untrusted, and attackers call the API directly with curl. Hiding the button is UX; the server must check the permission on the `DELETE` endpoint. Both together are fine; the UI alone is a vulnerability.

### Q: Can you do authorization using only claims in a JWT? What goes wrong?

You can for coarse decisions (roles, scopes, tenant ID), and it saves a lookup. But claims are a snapshot: revoked roles stay valid until expiry, large permission sets bloat the token, and object-level rules (does this user own order 7?) cannot be in the token at all. Keep tokens short-lived, put only stable coarse claims in them, and check ownership against the database.

### Q: What is the difference between a scope and a role?

A role describes what a *user* is in your system (`admin`, `support`); permissions flow from it. An OAuth scope describes what a *user delegated to a specific app* (`read:orders`). Effective access is the intersection: an app with `write` scope acting for a user who lacks write permission is still denied, because scopes only narrow what the user could already do.

### Q: How do you prevent account enumeration?

Return identical responses and similar timing for "unknown user" and "wrong password" at login, for "email already registered" at signup and for password-reset requests ("if that address exists, we sent an email"). Add rate limiting and monitoring; hash a dummy password when the user is not found so response times match.

## Further reading

- OWASP Top 10 (2021) A01 Broken Access Control; OWASP API Security Top 10, API1 Broken Object Level Authorization.
- OWASP Authentication, Authorization and Access Control Cheat Sheets.
- RFC 9110 section 15.5.2 (401) and 15.5.4 (403); RFC 6750 (Bearer token usage, error responses).
- NIST SP 800-63B, *Digital Identity Guidelines: Authentication and Lifecycle Management*.
- Google, "Zanzibar: Google's Consistent, Global Authorization System" (USENIX ATC 2019).
- W3C WebAuthn specification and passkeys.dev.

## Hands-on practice

You will build a small `node:http` API with a separate authentication step (who are you?) and authorization step (may you do this?), and verify that each failure produces the right status code.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `server.js` with two hard-coded users (`alice` is an `admin`, `bob` is a regular user) and static tokens `tok-alice` and `tok-bob` in a `Map`.
2. Write `authenticate(req)` that reads the `Authorization: Bearer` header and returns the user or `null`. A missing or unknown token must produce 401.
3. Add a notes store where each note has an `ownerId`. Implement `GET /notes/:id`, `DELETE /notes/:id`.
4. Write `authorize(user, action, note)` as a separate function: owners may read and delete their notes, admins may read any note, only owners may delete.
5. Return 401 when unauthenticated, 403 when authenticated but not allowed on a note the caller may know exists, and 404 when the note should be hidden from the caller. Pick one policy for other users' notes and write it in a comment.
6. Test the matrix with curl:

```bash
curl -i -H 'Authorization: Bearer tok-bob' localhost:3000/notes/1
```
Try no token, bad token, owner, other user, and admin against both endpoints.

### Done when

- [ ] Your table of (caller, action) combinations produces the expected status for all of them, written in a comment or README.
- [ ] `authenticate` and `authorize` are separate functions and `authorize` never reads headers.
- [ ] No response reveals whether a hidden note exists to a caller who may not see it.

### Stretch

- Add a `PATCH /notes/:id` that lets admins edit but not delete, changing only `authorize`.
- Log each denial with user id and action for auditing.
