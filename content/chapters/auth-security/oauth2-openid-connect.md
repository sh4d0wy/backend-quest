---
title: OAuth 2.0 & OpenID Connect
slug: oauth2-openid-connect
category: auth-security
order: 3
must: true
xp: 20
summary: OAuth 2.0 lets an app act on a user's behalf with limited, revocable access tokens; OpenID Connect adds a standard identity layer on top so it can also be used for login.
readingMinutes: 22
exercises: []
---

## TL;DR

- **OAuth 2.0** is a *delegated authorization* framework (RFC 6749): a user lets app A access some of their data at service B **without giving A their password**. The result is an **access token** with limited **scopes** and a short life.
- OAuth by itself says nothing about *who the user is*. **OpenID Connect (OIDC)** is a thin identity layer on OAuth 2.0 that adds an **ID token** (a JWT about the authentication event), a `userinfo` endpoint and standard scopes (`openid`, `profile`, `email`). "Log in with Google" is OIDC.
- Four roles: **resource owner** (user), **client** (app), **authorization server** (issues tokens), **resource server** (API).
- The flow to know cold is the **Authorization Code flow with PKCE**. It is the recommended flow for web apps, SPAs and mobile apps. Implicit flow and Resource Owner Password flow are deprecated.
- Security hinges on details: exact **redirect URI** matching, the **`state`** parameter (CSRF), **PKCE** (code interception), **`nonce`** (ID token replay), validating ID token claims, keeping client secrets out of public clients.
- Access tokens are for the *API*; ID tokens are for the *client*. Never use an ID token to call an API, and never accept an access token as proof of login unless the flow guarantees it.

## The problem OAuth solves

Before OAuth, a photo-printing site wanting your Google contacts asked for your Google password and logged in as you. That meant full account access, no way to limit or revoke per app short of changing your password, and a site storing your most valuable credential.

OAuth replaces the password with a **token**:

- **Scoped**: "read contacts" and nothing else.
- **Time-limited**.
- **Revocable per app** without touching the password.
- Issued by the party that owns the account, after the *user* consents there.

## Roles and vocabulary

| Term | Meaning | Example |
|------|---------|---------|
| Resource owner | the user | you |
| Client | the application requesting access | a calendar-sync app |
| Authorization server (AS) | authenticates the user, gets consent, issues tokens | `accounts.google.com` |
| Resource server (RS) | the API holding the data; accepts access tokens | Google Calendar API |
| Access token | credential for calling the RS; usually short-lived | opaque string or JWT |
| Refresh token | long-lived credential to get new access tokens (see [Refresh Tokens](/chapters/refresh-tokens)) | |
| Scope | a named permission the client asks for | `calendar.readonly` |
| Client ID / secret | identifies the client / proves a *confidential* client's identity | |
| Redirect URI | where the AS sends the user back; pre-registered | `https://app.example/callback` |

**Confidential clients** (a server-side web app) can keep a secret. **Public clients** (SPA, mobile, desktop) cannot: anything shipped to the user's device can be extracted, so they get no usable client secret and rely on PKCE instead.

## Authorization Code flow with PKCE

```mermaid
sequenceDiagram
    autonumber
    participant U as User (browser)
    participant C as Client app
    participant AS as Authorization server
    participant RS as Resource server (API)
    C->>C: generate state, nonce, code_verifier,<br/>code_challenge = BASE64URL(SHA256(code_verifier))
    C->>U: redirect to AS /authorize?response_type=code&client_id&redirect_uri<br/>&scope=openid email calendar.readonly&state&nonce&code_challenge&code_challenge_method=S256
    U->>AS: follow redirect, log in, see consent screen
    AS->>U: redirect to redirect_uri?code=abc&state=...
    U->>C: GET /callback?code=abc&state=...
    C->>C: check state matches the one it stored
    C->>AS: POST /token grant_type=authorization_code, code, redirect_uri,<br/>code_verifier (+ client auth if confidential)
    AS->>AS: verify SHA256(code_verifier) == stored code_challenge
    AS-->>C: access_token, id_token, refresh_token, expires_in
    C->>RS: GET /events (Authorization: Bearer access_token)
    RS-->>C: data
```
*Figure: the Authorization Code flow with PKCE. The front channel (browser redirects) only carries a short-lived, single-use code; tokens travel on the back channel (direct HTTPS from client to AS).*

### Why two steps (code, then token)?

The browser redirect is the **front channel**: URLs land in history, logs, referrers, and are visible to browser extensions and other apps on a phone. Putting tokens there is risky. So the AS returns only a short-lived one-time **authorization code** in the redirect; the client then exchanges it over a direct **back-channel** HTTPS call, where it can also authenticate itself.

### PKCE (RFC 7636, "pixie")

If an attacker steals the `code` (a malicious app registering the same custom URL scheme on a phone, or a leaked URL), plain code flow would let them redeem it. PKCE binds the code to the client instance that started the flow:

1. Client creates a random `code_verifier` and sends only its SHA-256 hash, the `code_challenge`, in the authorize request.
2. When redeeming the code, the client sends the original `code_verifier`.
3. The AS hashes it and compares. An attacker with only the code lacks the verifier.

PKCE was written for public clients, but OAuth 2.1 and current best practice recommend it for **all** clients, including confidential ones.

### `state`

A random value the client stores (in the session) before redirecting and compares on return. It ties the callback to a flow *this* user started, preventing login-CSRF, where an attacker makes your browser complete the attacker's authorization and links the attacker's account to yours. (PKCE also provides this protection, but `state` is still standard and carries app state.)

### Redirect URI validation

The AS must match the `redirect_uri` **exactly** against pre-registered values (no wildcards, no prefix matching). Loose matching is the classic way to steal codes via open redirects.

### Code in Node.js (confidential web client)

```js
import crypto from "node:crypto";

const b64url = (buf) => buf.toString("base64url");

// Step 1: start login
app.get("/login", (req, res) => {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  req.session.oauth = {
    state: b64url(crypto.randomBytes(16)),
    nonce: b64url(crypto.randomBytes(16)),
    verifier,
  };
  const url = new URL("https://accounts.example.com/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: process.env.CLIENT_ID,
    redirect_uri: "https://app.example.com/callback",
    scope: "openid email profile",
    state: req.session.oauth.state,
    nonce: req.session.oauth.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  res.redirect(url.toString());
});

// Step 2: callback
app.get("/callback", async (req, res) => {
  const saved = req.session.oauth;
  delete req.session.oauth;                       // single use
  if (!saved || req.query.state !== saved.state) return res.status(400).send("bad state");

  const tokenRes = await fetch("https://accounts.example.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: req.query.code,
      redirect_uri: "https://app.example.com/callback",
      client_id: process.env.CLIENT_ID,
      client_secret: process.env.CLIENT_SECRET,   // confidential client only
      code_verifier: saved.verifier,
    }),
  });
  const tokens = await tokenRes.json();
  const claims = await verifyIdToken(tokens.id_token, { nonce: saved.nonce }); // see below
  // Log the user in by OUR session, keyed on (iss, sub), not on email alone.
  req.session.userId = await upsertUserByIdentity(claims.iss, claims.sub, claims);
  res.redirect("/");
});
```

In production use a maintained library (`openid-client`, Passport strategies, Auth.js) rather than hand-rolling, but you should know every step.

## OpenID Connect: identity on top of OAuth

OAuth tells an API "this token may read calendars", not "this person is alice@example.com". Apps used OAuth for login anyway by calling a profile endpoint, with inconsistent and insecure results (a token issued to a *different* app could log an attacker in). OIDC standardizes it:

- Request scope **`openid`** (plus `profile`, `email`, ...).
- The token response includes an **ID token**: a signed JWT describing the **authentication event**.
- Discovery: `/.well-known/openid-configuration` lists endpoints and the `jwks_uri` for signature keys.
- A **`userinfo`** endpoint returns claims when called with the access token.

Typical ID token claims:

| Claim | Meaning |
|-------|---------|
| `iss` | issuer URL of the identity provider |
| `sub` | stable, unique user ID **at that issuer** |
| `aud` | the client ID(s) this token is for |
| `exp`, `iat` | expiry and issue time |
| `nonce` | echoes the request's `nonce` (replay protection) |
| `auth_time`, `acr`, `amr` | when and how the user authenticated (MFA?) |
| `email`, `email_verified`, `name` | profile data, if scopes allow |

### Validating an ID token (client side)

1. Signature against the issuer's JWKS, with a pinned algorithm (see [Session vs JWT](/chapters/session-vs-jwt)).
2. `iss` equals the expected issuer; `aud` contains **your** client ID.
3. `exp` not passed; `nonce` equals the one you sent.
4. Identify the user by **`(iss, sub)`**, not by email: emails change and can be reassigned, and `email_verified` must be true if you rely on it at all.

### ID token vs access token

| | ID token | Access token |
|---|----------|--------------|
| Audience | the **client** | the **resource server** |
| Purpose | tells the client who logged in | authorizes API calls |
| Format | always a JWT | opaque or JWT (the client must not parse it) |
| Sent to the API? | **No** | Yes, as `Authorization: Bearer` |

```mermaid
flowchart LR
    subgraph OAuth2[OAuth 2.0: authorization]
      AT[Access token<br/>scopes: calendar.readonly]
      RT[Refresh token]
    end
    subgraph OIDC[OpenID Connect: authentication]
      IDT[ID token<br/>sub, iss, aud, nonce, email]
      UI[userinfo endpoint]
    end
    OIDC -->|built on| OAuth2
    IDT -->|read by| Client
    AT -->|presented to| API[Resource server]
```
*Figure: OIDC reuses OAuth 2.0's flows and adds identity artifacts. The ID token is for the client; the access token is for the API.*

## Other grant types

| Grant | Use | Status |
|-------|-----|--------|
| Authorization Code + PKCE | user-facing apps of every kind | **recommended** |
| Client Credentials | machine to machine, no user; client authenticates with secret or private-key JWT and gets a token for itself | recommended for service accounts |
| Device Authorization (RFC 8628) | TVs, CLIs with no browser: user approves on another device via a short code | recommended for input-constrained devices |
| Refresh Token | exchange a refresh token for a new access token | see [Refresh Tokens](/chapters/refresh-tokens) |
| Implicit | tokens straight in the redirect fragment | **deprecated** (token leakage, no PKCE) |
| Resource Owner Password | app collects the user's password and trades it for tokens | **deprecated** (defeats OAuth's purpose, breaks MFA/SSO) |

## Scopes and consent

Scopes name what the client may do (`orders:read`, `orders:write`). The user consents to them on the AS's screen. Remember that scopes only *narrow* what the user could do: the API must still apply the user's own permissions (see [Authentication vs Authorization](/chapters/authentication-vs-authorization)). Request the minimum scopes and add more later ("incremental authorization").

## Running your own authorization server

You usually should not write an authorization server. Run Keycloak, Ory Hydra, Auth0, Okta, Cognito, or a cloud IdP, and make your services resource servers that validate tokens: verify JWT access tokens locally via JWKS, or call the **introspection endpoint** (RFC 7662) for opaque ones. A **BFF** (see [Backend for Frontend](/chapters/backend-for-frontend)) can run the code flow on the server so tokens never reach browser JavaScript.

## Real-world examples

- **"Sign in with Google / GitHub / Apple"** on countless sites: OIDC (Apple and Google) or plain OAuth plus a profile call (GitHub).
- **Slack, Notion, Zapier integrations**: Authorization Code flow, with scopes shown on the consent screen and revocation under app settings.
- **GitHub Apps and Actions**: short-lived installation tokens and client credentials style machine access.
- **Enterprise SSO** via Okta or Entra ID: OIDC (or SAML in older estates) in front of internal apps.
- **Service-to-service in Kubernetes**: client credentials grant against an internal IdP to get tokens for APIs.
- **`gh auth login` and smart TVs**: the device authorization flow.

## Trade-offs

- **Delegate to an IdP vs build your own login.** Delegation gives MFA, passkeys, breach monitoring and SSO for free but creates a dependency (outage, vendor lock-in, per-user pricing) and a single point of account compromise.
- **JWT vs opaque access tokens.** JWTs verify locally and scale; opaque tokens need introspection but revoke instantly and leak no claims.
- **Browser-held tokens vs BFF.** A BFF removes tokens from JavaScript but adds a server to run and a session to manage.
- **Broad vs narrow scopes.** Fine scopes limit damage and annoy developers; coarse scopes are easier but over-grant.
- **Social login vs email/password.** Lower friction and no password to store, but users without the provider, and account-linking edge cases.

## Common pitfalls

1. **Using OAuth access tokens as proof of login** without OIDC: an access token minted for another app can be replayed to yours (the "confused deputy" login bug). Use the ID token, check `aud`.
2. **Skipping `state`** or not verifying it on callback.
3. **Loose redirect URI matching** (wildcards, substring) leading to code theft through open redirects.
4. **No PKCE** for public clients, or shipping a client secret in a mobile app or SPA bundle.
5. **Implicit flow** in new code: tokens in URL fragments.
6. **Keying users on email** rather than `(iss, sub)`, enabling account takeover when an IdP lets unverified emails through, or when emails are recycled.
7. **Not validating ID token claims** (`aud`, `iss`, `exp`, `nonce`) or trusting unpinned algorithms.
8. **Parsing the access token** in the client; it is meant for the API and its format may change.
9. **Storing tokens in `localStorage`** with XSS exposure (see [XSS & CSRF](/chapters/xss-csrf)).
10. **Over-broad scopes** requested "just in case".
11. **Long-lived access tokens** instead of short access tokens plus refresh tokens.
12. **Skipping TLS** anywhere in the flow (see [HTTPS & TLS](/chapters/https-tls)).

## Interview questions

### Q: What is OAuth 2.0, and what problem does it solve?

A delegated-authorization framework: it lets a user grant a third-party app limited access to their resources at another service without sharing their password. The app receives a scoped, short-lived, revocable access token issued by an authorization server after the user consents. It replaces the password anti-pattern where apps stored and used your actual credentials.

### Q: What is the difference between OAuth 2.0 and OpenID Connect?

OAuth 2.0 is about *authorization* (what an app may access); it does not define who the user is. OIDC is an identity layer on top: adding the `openid` scope returns an ID token (a signed JWT with `iss`, `sub`, `aud`, `nonce`, optional profile claims), a `userinfo` endpoint and discovery metadata, so a client can authenticate users in a standard, secure way.

### Q: Walk me through the Authorization Code flow with PKCE.

The client generates a random `code_verifier` and sends its SHA-256 `code_challenge` plus `state` in a redirect to the AS's `/authorize` endpoint. The user authenticates and consents at the AS, which redirects back to the pre-registered `redirect_uri` with a one-time `code` and the `state`. The client verifies `state`, then POSTs the `code` and the `code_verifier` to `/token` over the back channel. The AS checks the verifier against the stored challenge and returns the access token (and ID token and refresh token). The client calls the API with `Authorization: Bearer`.

### Q: Why is the implicit flow deprecated?

It returned access tokens directly in the redirect URL fragment, exposing them to browser history, referrers, extensions and injected scripts, with no client authentication and no binding to the requester, which makes replay and injection easier. Authorization Code with PKCE gives SPAs the same capability without tokens in the front channel.

### Q: What does PKCE protect against?

Authorization code interception: someone who obtains the code (malicious app on the same device, leaked URL, compromised redirect) cannot redeem it because the redemption requires the `code_verifier`, which never left the legitimate client. It is mandatory for public clients and recommended for all.

### Q: What are `state` and `nonce` for?

`state` binds the callback to the user session that started the flow and prevents CSRF on the redirect endpoint (an attacker injecting their own code). `nonce` is put in the ID token and compared by the client, preventing replay of a captured ID token. Different attacks, different values; use both with OIDC.

### Q: How should an API validate an access token?

If it is a JWT: verify signature using the issuer's JWKS with a fixed algorithm, check `iss`, `aud` (the API's own identifier), `exp`/`nbf`, and the required scope. If opaque: call the introspection endpoint (cache results briefly). Then still apply the user's own permissions and object-level checks.

### Q: When do you use the client credentials grant?

For machine-to-machine calls with no user involved, such as a cron service calling an internal API. The client authenticates with its secret or a signed assertion and receives a token representing the client itself. Scope it narrowly, keep the secret in a secret manager (see [Secrets Management](/chapters/secrets-management)) and rotate it.

### Q: How would you implement "Login with Google" safely in your backend?

Use OIDC Authorization Code with PKCE through a maintained library: validate `state`, exchange the code server-side, verify the ID token (signature, `iss`, `aud` = your client ID, `exp`, `nonce`), require `email_verified` if you use email, and key the account on `(iss, sub)`. Then create your own session (see [Session vs JWT](/chapters/session-vs-jwt)); do not pass the Google tokens to the browser unless you need Google APIs.

### Q: A user links "Sign in with Google" and "Sign in with GitHub" with the same email. What can go wrong?

Automatically merging accounts on email match enables account takeover if either provider issues unverified emails or an attacker can register that email at one provider. Link only on verified emails from trusted issuers and preferably require the user to prove control of the existing account (log in) before linking a new identity.

## Further reading

- RFC 6749 *The OAuth 2.0 Authorization Framework*; RFC 6750 (Bearer tokens); RFC 7636 (PKCE); RFC 8628 (Device Authorization); RFC 7662 (Introspection).
- RFC 9700 *Best Current Practice for OAuth 2.0 Security* and the OAuth 2.1 draft.
- OpenID Connect Core 1.0 and Discovery 1.0 (openid.net/specs).
- Aaron Parecki, *OAuth 2.0 Simplified* (oauth.com).
- OWASP OAuth 2.0 and OIDC cheat sheets; `openid-client` and Auth.js docs.

## Hands-on practice

You will implement the Authorization Code flow with PKCE against a mock authorization server you write yourself, so you see the code, verifier, challenge and token exchange on the wire.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `as.js` on port 4000 with `GET /authorize` (takes `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`) that immediately redirects to `redirect_uri?code=<random>&state=<state>` and stores `{ code, challenge }`.
2. Add `POST /token` that takes `code`, `code_verifier`, `redirect_uri`. Verify `base64url(sha256(code_verifier)) === challenge`, delete the code (single use), and return `{ access_token, token_type: 'Bearer', expires_in: 300 }`.
3. Create `client.js` on port 3000 with `GET /login`: generate `state` and a 43+ char `code_verifier` with `crypto.randomBytes`, derive the challenge, remember both in a cookie-less in-memory session, and redirect to `/authorize`.
4. Add `GET /callback` in the client: check `state` matches, exchange the code with `fetch` against `/token`, and print the access token.
5. Attack it: replay the same `code` a second time, send a wrong `code_verifier`, and send a wrong `state`. Each must fail.
6. Write down in a comment in `client.js` what each of these protects against (CSRF, code interception, replay).

### Done when

- [ ] The happy path ends with an access token shown at `/callback`.
- [ ] Reusing a code fails with `invalid_grant`.
- [ ] A wrong verifier fails and a wrong `state` is rejected by the client.
- [ ] You can state which attack each of `state` and PKCE blocks.

### Stretch

- Add an `id_token` as a signed JWT with `sub`, `aud`, `exp`, `nonce` and validate `nonce` in the client.
- Restrict redirect URIs to an exact-match allow list on the authorization server.
