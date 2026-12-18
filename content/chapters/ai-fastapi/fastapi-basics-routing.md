---
title: FastAPI Basics & Routing
slug: fastapi-basics-routing
category: ai-fastapi
order: 1
must: true
xp: 20
summary: "Build typed HTTP APIs with FastAPI: path operations, parameters, routers, lifespan and auto-generated OpenAPI docs."
readingMinutes: 25
exercises: []
---

## TL;DR

- FastAPI is an ASGI web framework: you write typed Python functions, and it gives you routing, request parsing, validation, serialisation and interactive OpenAPI docs (`/docs`).
- It sits on Starlette (web layer) and Pydantic (validation). Run it with an ASGI server (`uvicorn`, via `fastapi dev` / `fastapi run`).
- Parameters come from the **function signature**: path, query, header, cookie, body.
- Use `APIRouter` to split an app into modules, and the **lifespan** hook to create and close shared resources (HTTP clients, DB pools, loaded models) once.

## A first service

```python
from fastapi import FastAPI

app = FastAPI(title="Summarizer")

@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
```

```bash
uv add "fastapi[standard]"
uv run fastapi dev main.py     # auto-reload dev server; docs at http://127.0.0.1:8000/docs
uv run fastapi run main.py     # production-style run
```

```mermaid
flowchart LR
  C[Client] --> U[ASGI server: uvicorn]
  U --> M[Middleware stack]
  M --> R[Router: match path + method]
  R --> D[Dependencies]
  D --> V[Validate params and body]
  V --> H[Your function]
  H --> S[Serialize response model]
  S --> C
```
*Figure: request lifecycle in FastAPI, from ASGI server to serialised response.*

## Parameters

```python
from typing import Annotated
from fastapi import FastAPI, Query, Path, Header

app = FastAPI()

@app.get("/documents/{doc_id}")
async def get_doc(
    doc_id: Annotated[int, Path(ge=1)],                        # path parameter
    limit: Annotated[int, Query(le=100)] = 10,                 # query: /documents/3?limit=20
    x_request_id: Annotated[str | None, Header()] = None,      # header X-Request-Id
):
    return {"id": doc_id, "limit": limit, "request_id": x_request_id}
```

Rules: names in the path template are path params; scalars not in the path are query params; a Pydantic model parameter is the JSON body (see [Pydantic Models & Validation in FastAPI](/chapters/fastapi-pydantic-validation)). Invalid input produces an automatic **422** with details.

## Status codes, errors, response models

```python
from fastapi import HTTPException, status
from pydantic import BaseModel

class Doc(BaseModel):
    id: int
    title: str

DOCS = {1: Doc(id=1, title="intro")}

@app.get("/docs-api/{doc_id}", response_model=Doc)
async def read_doc(doc_id: int):
    if doc_id not in DOCS:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="doc not found")
    return DOCS[doc_id]

@app.post("/docs-api", status_code=201)
async def create_doc(doc: Doc) -> Doc:
    DOCS[doc.id] = doc
    return doc
```

The response type filters and documents output (it prevents leaking fields such as password hashes). Custom exception handlers (`@app.exception_handler(...)`) map domain errors to a consistent JSON error shape.

## Routers and project layout

```python
# app/routers/chat.py
from fastapi import APIRouter
router = APIRouter(prefix="/chat", tags=["chat"])

@router.post("/")
async def chat(): ...

# app/main.py
from fastapi import FastAPI
from app.routers import chat
app = FastAPI()
app.include_router(chat.router, prefix="/v1")
```

Typical layout: `app/main.py`, `app/routers/`, `app/schemas/` (Pydantic), `app/services/` (business logic, LLM calls), `app/deps.py`, `app/config.py`. Keep route functions thin; put logic in services you can test without HTTP.

## Lifespan: shared resources

```python
from contextlib import asynccontextmanager
import httpx
from fastapi import FastAPI, Request

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient(timeout=30)    # startup
    yield
    await app.state.http.aclose()                     # shutdown

app = FastAPI(lifespan=lifespan)

@app.get("/ping-upstream")
async def ping(request: Request):
    r = await request.app.state.http.get("https://example.com")
    return {"status": r.status_code}
```

Code before `yield` runs at startup, after it at shutdown. This replaces the older `@app.on_event("startup")` handlers. Load embedding models, create DB pools and clients here, not per request.

## Middleware

```python
import time
@app.middleware("http")
async def add_timing(request, call_next):
    t = time.perf_counter()
    response = await call_next(request)
    response.headers["X-Process-Time"] = f"{time.perf_counter() - t:.4f}"
    return response
```

Also built in: `CORSMiddleware` (needed when a browser app on another origin calls your API), `GZipMiddleware`. Keep heavy logic out of middleware; note that `BaseHTTPMiddleware`-style middleware interacts awkwardly with streaming bodies.

## Real-world examples

- An internal "LLM gateway" service exposes `POST /v1/chat`, validates a model name from a whitelist, and forwards to providers.
- A RAG API with `POST /ask`, `POST /documents` (ingest) and `GET /health` used by the load balancer.
- An MCP or webhook receiver (for example a GitHub App) is just a FastAPI route that verifies a signature and enqueues work.

## Trade-offs

- **FastAPI vs Flask**: FastAPI has built-in validation, async, docs. Flask is simpler and sync-first with a huge extension set.
- **FastAPI vs Django**: Django brings ORM, admin and auth in a monolith; FastAPI is lighter and API-focused.
- **Auto docs are free, but** your OpenAPI is only as accurate as your type hints and response models.
- **Single process per worker**: scale with multiple Uvicorn workers or replicas; see [Testing & Deploying FastAPI](/chapters/fastapi-testing-deploying).

## Common pitfalls

- Creating clients or loading models at import time or per request instead of in lifespan.
- Putting blocking calls in `async def` (see [Async Endpoints & Concurrency](/chapters/fastapi-async-concurrency)).
- Returning ORM or internal objects without a `response_model`, leaking fields.
- Mutable global state shared across workers: each worker process has its own copy.
- Forgetting CORS, then debugging "network error" in the browser.
- Catching all exceptions and returning 200 with an error body; use proper status codes.

## Interview questions

### Q: What are ASGI and Uvicorn, and how do they differ from WSGI?
ASGI is the async successor to WSGI, supporting async handlers, WebSockets and streaming. Uvicorn is an ASGI server that runs the app; FastAPI itself is only the framework.

### Q: How does FastAPI know where each parameter comes from?
From the signature: names matching the path template are path params, Pydantic models are body, `Query`, `Header`, `Cookie` markers override defaults, other scalars are query params.

### Q: Why use lifespan instead of creating resources in a route?
Resources like connection pools, HTTP clients and model weights are expensive. Lifespan creates them once per worker process and guarantees cleanup on shutdown.

### Q: What does `response_model` do?
Validates and filters the returned data against a model, documents the schema in OpenAPI, and strips undeclared fields.

### Q: `def` vs `async def` handlers?
`def` handlers run in a thread pool so they do not block the loop; `async def` run on the loop and must never block.

## Further reading

- FastAPI documentation: tutorial sections "First Steps", "Path/Query Parameters", "Bigger Applications", "Lifespan Events".
- Starlette docs for middleware and the ASGI model.
- Related chapters: [Dependency Injection](/chapters/fastapi-dependency-injection), [Async/Await & asyncio](/chapters/python-asyncio).

## Hands-on practice

Build a small API with a router, validation and a lifespan-managed client.

### Setup

```bash
uv init fastapi-lab && cd fastapi-lab && uv add "fastapi[standard]" httpx
```

### Steps

1. Create `app/main.py` with `/health` and run `uv run fastapi dev app/main.py`; open `/docs`.
2. Add a `routers/notes.py` `APIRouter` with `POST /notes` (201), `GET /notes/{id}` (404 when missing) and `GET /notes?limit=` with `Query(le=50)`.
3. Use a `Note` Pydantic model for input and a separate `NoteOut` response model that omits an internal field.
4. Add a lifespan that creates an `httpx.AsyncClient` on `app.state` and a `/upstream` route using it.
5. Add timing middleware and verify the `X-Process-Time` header with `curl -i`.
6. Send invalid input (`limit=1000`, bad JSON) and read the 422 body.

### Done when

- [ ] `/docs` lists all routes with correct schemas.
- [ ] Missing note gives 404, invalid limit gives 422, creation gives 201.
- [ ] The internal field never appears in any response.
- [ ] The client is created once (log in lifespan) and closed on Ctrl+C.

### Stretch

- Add `CORSMiddleware` for `http://localhost:3000` and verify the preflight response.
