---
title: Auth, Settings & Config
slug: fastapi-auth-settings
category: ai-fastapi
order: 7
must: false
xp: 10
summary: "Secure FastAPI endpoints with API keys or JWT bearer tokens and load typed, validated configuration from the environment."
readingMinutes: 20
exercises: []
---

## TL;DR

- Keep **configuration** in typed `pydantic-settings` classes loaded from environment variables (12-factor); never hard-code keys, never commit `.env`.
- Authenticate with **API keys** (service-to-service, developer APIs) or **JWT bearer tokens / OAuth2** (users). Implement as dependencies so every route is covered.
- Authentication = who are you; authorization = what may you do (tenant, role, quota). AI services add a third concern: protecting **provider keys** and **budgets**.

## Typed settings

```python
from functools import lru_cache
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="APP_", extra="ignore")

    openai_api_key: SecretStr          # APP_OPENAI_API_KEY
    database_url: str
    jwt_public_key: str                # PEM public key used to verify RS256 tokens
    default_model: str = "fast"
    max_tokens_cap: int = 2048
    debug: bool = False

@lru_cache
def get_settings() -> Settings:
    return Settings()                  # raises ValidationError at startup if something is missing
```

Why this is good: missing or malformed config fails fast and loudly; `SecretStr` prints as `**********` in logs and reprs (call `.get_secret_value()` where needed); types are converted (`"true"` to `True`). Inject with `settings: Annotated[Settings, Depends(get_settings)]`, and override in tests with `dependency_overrides`. Package: `uv add pydantic-settings`.

Environment layering: defaults in code, `.env` for local dev only, real environment variables or a secret manager (AWS/GCP Secrets Manager, Vault, Kubernetes secrets) in production.

## API key authentication

```python
import hmac, hashlib
from typing import Annotated
from fastapi import Depends, HTTPException, Security, status
from fastapi.security import APIKeyHeader

api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

async def require_key(key: Annotated[str | None, Security(api_key_header)],
                      db: Annotated[Db, Depends(get_db)]) -> Tenant:
    if not key:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "missing API key")
    digest = hashlib.sha256(key.encode()).hexdigest()    # store only hashes of keys
    tenant = await db.tenant_by_key_hash(digest)
    if tenant is None or not hmac.compare_digest(digest, tenant.key_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid API key")
    return tenant
```

Practices: show a key once at creation, store a hash (high-entropy random keys are fine with SHA-256; passwords need a slow hash such as argon2/bcrypt), allow rotation and revocation, attach scopes and a budget, use a recognisable prefix (`sk_live_...`) so leaks can be detected by secret scanners. `Security(...)` also documents the scheme in OpenAPI.

## JWT bearer tokens

```python
import jwt                                    # PyJWT: uv add pyjwt
from fastapi.security import OAuth2PasswordBearer

oauth2 = OAuth2PasswordBearer(tokenUrl="token")

async def current_user(token: Annotated[str, Depends(oauth2)],
                       s: Annotated[Settings, Depends(get_settings)]) -> User:
    try:
        claims = jwt.decode(token, s.jwt_public_key, algorithms=["RS256"], audience="my-api")
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid token",
                            headers={"WWW-Authenticate": "Bearer"})
    return User(id=claims["sub"], roles=claims.get("roles", []))
```

Always pin the allowed `algorithms`, validate `exp`, `aud` and `iss`, and prefer verifying tokens issued by an identity provider (Auth0, Cognito, Keycloak) over building your own login. See [Session vs JWT Authentication](/chapters/session-vs-jwt) for token design.

```mermaid
flowchart LR
  C[Client] -->|Authorization: Bearer ...| A[FastAPI]
  A --> D[auth dependency: verify signature, exp, aud]
  D -->|ok| P[tenant/user with roles]
  P --> R[route: authorize + budget check]
  D -->|fail| E[401]
  R -->|forbidden| F[403]
```
*Figure: authenticate in a dependency, authorize in the route, fail with 401 versus 403 correctly.*

## Authorization and AI-specific controls

- **Scopes/roles**: `Security(current_user, scopes=["chat:write"])` or a simple `require_role("admin")` dependency.
- **Tenant isolation**: every query and every vector search filtered by `tenant_id`, derived from the token, never from the request body.
- **Budgets and rate limits** per key to stop runaway cost.
- **Never forward the client's credentials to providers**; your service holds provider keys server-side.
- **CORS** only for known origins, and do not put provider keys in browser code.

## Real-world examples

- A developer-facing LLM gateway issues per-team keys with monthly budgets, enforced in a dependency.
- A SaaS RAG app verifies Auth0 JWTs and uses the `org_id` claim to filter vector searches.
- A webhook endpoint authenticates by verifying an HMAC signature header rather than a user token ([Building an AI PR Reviewer](/chapters/building-ai-pr-reviewer)).

## Trade-offs

- **API key vs JWT**: keys are simple and revocable server-side but opaque and need a lookup; JWTs are stateless but hard to revoke before expiry, so keep them short-lived and use refresh tokens.
- **Settings in env vs secret manager**: env is simple, secret managers add rotation and auditing.
- **`.env` files** convenience vs risk of leaking; keep for dev only.

## Common pitfalls

- Committing `.env` or logging settings objects containing keys.
- `algorithms` not pinned (algorithm-confusion attacks) or accepting `none`.
- Comparing secrets with `==` (timing leaks); use `hmac.compare_digest`.
- Trusting `tenant_id` from the request body.
- Returning 403 for unauthenticated and 401 for forbidden (swapped).
- Reading settings at import time so tests cannot override them.

## Interview questions

### Q: 401 vs 403?
401: not authenticated (missing/invalid credentials), include `WWW-Authenticate`. 403: authenticated but not allowed.

### Q: How do you store API keys?
Generate high-entropy keys, show once, store only a hash plus metadata (owner, scopes, created, last used), support rotation and revocation, and compare in constant time.

### Q: Why use pydantic-settings?
Typed, validated, centralised config with fail-fast startup, secret masking and easy overrides, instead of scattered `os.environ.get`.

### Q: How do you stop one tenant from burning your LLM budget?
Authenticate each request to a tenant, check budget/quota before calling the provider, apply per-key rate limits, cap `max_tokens`, and record usage after each call.

## Further reading

- FastAPI docs: "Security", "Settings and Environment Variables".
- pydantic-settings documentation; OWASP API Security Top 10.
- Related chapters: [Session vs JWT Authentication](/chapters/session-vs-jwt), [Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy).

## Hands-on practice

Add typed settings and API-key auth with per-key budgets to a small service.

### Setup

```bash
uv init auth-lab && cd auth-lab && uv add "fastapi[standard]" pydantic-settings && uv add --dev httpx pytest
printf 'APP_DATABASE_URL=sqlite:///x.db\nAPP_OPENAI_API_KEY=sk-test\n' > .env
```

### Steps

1. Create `Settings` as above; add `.env` to `.gitignore`. Delete a required var and watch startup fail.
2. Print `repr(settings)` and confirm the key is masked.
3. Create an in-memory key table `{sha256(key): Tenant(id, budget_tokens)}` with two tenants.
4. Implement `require_key` and protect an `APIRouter`; add `/whoami`.
5. Add a budget check dependency returning 429 when a tenant's remaining tokens are 0.
6. Write tests: missing key 401, wrong key 401, valid key 200, budget exhausted 429, settings overridden via `dependency_overrides`.

### Done when

- [ ] No secret appears in logs or `repr`.
- [ ] All five test scenarios pass.
- [ ] Keys are only stored hashed in your table.
- [ ] You can explain why `hmac.compare_digest` is used.

### Stretch

- Replace API keys with JWT verification using a locally generated RSA key pair and test an expired token.
