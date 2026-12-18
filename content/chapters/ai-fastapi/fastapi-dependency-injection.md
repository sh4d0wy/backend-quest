---
title: Dependency Injection
slug: fastapi-dependency-injection
category: ai-fastapi
order: 3
must: true
xp: 20
summary: "Use Depends to share and swap clients, settings, auth and per-request resources, which also makes endpoints easy to test."
readingMinutes: 20
exercises: []
---

## TL;DR

- A **dependency** is a callable (function, class, or generator) that FastAPI calls for you and whose result is injected into your handler via `Depends(...)`.
- Dependencies can themselves have dependencies (a graph), are **cached per request**, and can run cleanup after the response with `yield`.
- They carry cross-cutting concerns: auth, DB sessions, LLM client, rate limits, pagination parameters.
- In tests you swap them with `app.dependency_overrides`, which is how you replace the real LLM with a fake.

## Basic usage

```python
from typing import Annotated
from fastapi import FastAPI, Depends, Query

app = FastAPI()

def pagination(skip: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(le=100)] = 20):
    return {"skip": skip, "limit": limit}

Page = Annotated[dict, Depends(pagination)]       # reusable alias

@app.get("/items")
async def items(page: Page):
    return page
```

The `Annotated[T, Depends(f)]` style keeps signatures readable and reusable. A dependency's parameters are parsed like handler parameters, so query/header/body inputs work inside dependencies and appear in OpenAPI.

## Resources with yield

```python
from collections.abc import AsyncIterator

async def get_session() -> AsyncIterator[Session]:
    async with SessionLocal() as session:
        yield session            # injected into the handler
    # leaving the block closes the session after the response is sent
```

Code after `yield` is cleanup (close sessions, release locks). Exceptions raised in the handler propagate into the dependency, so you can roll back there.

## Injecting an LLM client (app-level singleton)

```python
from fastapi import Request
import httpx

def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http            # created once in lifespan

class LLM:
    def __init__(self, http: httpx.AsyncClient):
        self.http = http
    async def complete(self, prompt: str) -> str: ...

def get_llm(http: Annotated[httpx.AsyncClient, Depends(get_http)]) -> LLM:
    return LLM(http)

@app.post("/summarize")
async def summarize(text: str, llm: Annotated[LLM, Depends(get_llm)]):
    return {"summary": await llm.complete(f"Summarize: {text}")}
```

```mermaid
flowchart TD
  H[handler summarize] --> L[get_llm]
  L --> HC[get_http]
  H --> A[get_current_user]
  A --> T[get_token from header]
  A --> DB[get_session]
```
*Figure: a dependency graph; each node is resolved once per request and its result is shared.*

## Auth as a dependency

```python
from fastapi import Header, HTTPException, status

async def require_api_key(x_api_key: Annotated[str | None, Header()] = None) -> str:
    if x_api_key is None or not is_valid(x_api_key):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid API key")
    return x_api_key

# apply to a whole router so no route can forget it
from fastapi import APIRouter
router = APIRouter(dependencies=[Depends(require_api_key)])
```

Dependencies can be attached at route, router or app level (`FastAPI(dependencies=[...])`). Details of authentication are in [Auth, Settings & Config](/chapters/fastapi-auth-settings).

## Overriding in tests

```python
from fastapi.testclient import TestClient

class FakeLLM:
    async def complete(self, prompt: str) -> str:
        return "fake summary"

app.dependency_overrides[get_llm] = lambda: FakeLLM()
client = TestClient(app)
assert client.post("/summarize", params={"text": "x"}).json() == {"summary": "fake summary"}
app.dependency_overrides.clear()
```

The override key is the *original callable*, so define dependencies as named module-level functions. This beats monkeypatching imports.

## Class dependencies and caching

A class is a callable, so `Depends(Pagination)` works and gives typed attributes. By default the same dependency used twice in one request is evaluated once (`use_cache=True`); pass `Depends(f, use_cache=False)` if you need a fresh value. Dependencies are **per request**; for process-wide singletons use lifespan state or a cached factory (`functools.lru_cache`).

## Real-world examples

- `get_current_tenant` reads an API key, loads the tenant and its budget, and every route receives `tenant` without repeating the logic.
- A rate-limit dependency counts requests per key in Redis and raises 429.
- An evaluation environment overrides `get_llm` with a recorded-responses client.

## Trade-offs

- **Depends vs plain imports/globals**: Depends is explicit, testable, and request-scoped; globals are simpler but hard to swap.
- **Depends vs a full DI container** (e.g. `dependency-injector`): FastAPI's is enough for most services; containers help in large codebases outside the request path (workers, CLIs).
- **Too many tiny dependencies** obscure the flow; group by concern.
- Dependencies run on every request: keep them cheap, cache what is expensive.

## Common pitfalls

- Creating an expensive object (DB engine, client, model) inside a request-scoped dependency instead of once in lifespan.
- Using a global mutable singleton and a dependency for the same thing.
- `yield` dependency swallowing exceptions or doing slow work after yield, delaying connection release.
- Overriding with a lambda but the code imports a *different* function object (override keys must match).
- Sync dependencies inside async routes run in a thread pool; a sync dependency doing slow I/O still occupies a thread.
- Forgetting to clear `dependency_overrides` between tests.

## Interview questions

### Q: What problem does Depends solve?
Reusable, declarative, per-request wiring of shared logic and resources, with automatic parameter parsing, caching and cleanup, plus a clean seam for tests.

### Q: How do you test an endpoint that calls a paid LLM?
Override the LLM dependency with a fake via `app.dependency_overrides` and assert on the response and the prompts the fake received.

### Q: What is the lifetime of a dependency's value?
One request by default (cached across the graph within that request). Process-lifetime objects belong in lifespan state or an `lru_cache`d factory.

### Q: How do you enforce auth on all routes in a router?
`APIRouter(dependencies=[Depends(auth)])` or the same on `include_router`, so individual routes cannot forget it.

## Further reading

- FastAPI docs: "Dependencies", "Dependencies with yield", "Testing Dependencies with Overrides".
- Martin Fowler, "Inversion of Control Containers and the Dependency Injection pattern".
- Related chapters: [Auth, Settings & Config](/chapters/fastapi-auth-settings), [Testing & Deploying FastAPI](/chapters/fastapi-testing-deploying).

## Hands-on practice

Wire a fake and a real LLM behind one dependency and test both paths.

### Setup

```bash
uv init di-lab && cd di-lab && uv add "fastapi[standard]" && uv add --dev httpx pytest
```

### Steps

1. Define a `Protocol` `LLM` and two classes: `EchoLLM` (returns the prompt reversed) and `UpperLLM`.
2. Write `get_llm` that picks the class from a `Settings` object read via another dependency.
3. Create `POST /complete` using `llm: Annotated[LLM, Depends(get_llm)]`.
4. Add `require_api_key` at the router level; routes return 401 without `X-API-Key`.
5. Add a `yield` dependency that logs "open" and "close" around each request; verify ordering with a failing handler.
6. Write tests overriding `get_llm`, including one that checks the dependency was only called once when used twice in one request.

### Done when

- [ ] Tests pass using only fakes and no network.
- [ ] Removing the API key header yields 401 on every route in the router.
- [ ] Logs show "close" even when the handler raises.
- [ ] You can demonstrate `use_cache=False` producing two instances.

### Stretch

- Add a per-key rate limit dependency using an in-memory sliding window and return 429 with `Retry-After`.
