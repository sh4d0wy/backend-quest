---
title: Testing & Deploying FastAPI
slug: fastapi-testing-deploying
category: ai-fastapi
order: 8
must: false
xp: 10
summary: "Test FastAPI apps with TestClient and dependency overrides, then containerize and run them in production with workers, health checks and graceful shutdown."
readingMinutes: 20
exercises: []
---

## TL;DR

- Test with `fastapi.testclient.TestClient` (sync, built on httpx) for most cases and `httpx.AsyncClient` with `ASGITransport` for async tests; swap external services using `dependency_overrides`.
- Containerize with a slim Python image, install from the lockfile, run as a non-root user with `fastapi run` (Uvicorn) and several workers or replicas.
- Production checklist: health and readiness endpoints, structured logs, timeouts, graceful shutdown, secrets from the environment, resource limits, and a CI pipeline that runs tests (and evals).

## Testing

```python
# tests/test_chat.py
from fastapi.testclient import TestClient
from app.main import app
from app.deps import get_llm

class FakeLLM:
    async def complete(self, prompt: str) -> str:
        return "pong"

def test_chat_ok():
    app.dependency_overrides[get_llm] = lambda: FakeLLM()
    with TestClient(app) as client:          # `with` runs lifespan startup/shutdown
        r = client.post("/chat", json={"messages": [{"role": "user", "content": "ping"}]})
    app.dependency_overrides.clear()
    assert r.status_code == 200
    assert r.json()["answer"] == "pong"

def test_validation_error():
    with TestClient(app) as client:
        r = client.post("/chat", json={"messages": []})
    assert r.status_code == 422
```

Notes: use the client as a context manager so lifespan events run; put the override/cleanup in a fixture (`yield` then `.clear()`). For async tests:

```python
import httpx, pytest
from httpx import ASGITransport

async def test_async_client():
    async with httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        r = await ac.get("/health")
    assert r.status_code == 200
```

Test streaming by iterating `client.stream("POST", ...)` and `iter_lines()`; assert the first event arrives before the generator finishes. Cover: validation (422), auth (401/403), error mapping, rate-limit/budget responses, and the LLM-facing logic with a scripted fake. Use a real test database (Docker, transaction-per-test) for persistence code rather than mocking the ORM.

## Containerizing

```dockerfile
FROM python:3.12-slim AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
RUN useradd -m appuser
USER appuser
EXPOSE 8000
HEALTHCHECK CMD python -c "import urllib.request;urllib.request.urlopen('http://localhost:8000/health')"
CMD ["uv", "run", "--no-dev", "fastapi", "run", "app/main.py", "--port", "8000", "--workers", "2"]
```

Large models: either bake weights into the image (fast cold start, huge image) or download to a mounted volume at startup (small image, slow first start); consider a dedicated model server so the API image stays light.

```mermaid
flowchart LR
  I[Internet] --> LB[Load balancer / ingress: TLS, timeouts]
  LB --> A1[API replica: 2 workers]
  LB --> A2[API replica: 2 workers]
  A1 --> R[(Redis)]
  A1 --> DB[(Postgres + pgvector)]
  A2 --> R
  A2 --> DB
  A1 --> P[LLM providers]
```
*Figure: stateless API replicas behind a load balancer, state in managed stores.*

## Production concerns

- **Workers**: processes multiply memory (each loads your libraries); on Kubernetes prefer 1-2 workers per pod and scale pods. `--workers` is available on `fastapi run`; Gunicorn with Uvicorn workers is a traditional alternative.
- **Health**: `/health` (liveness: process is up) and `/ready` (readiness: DB and vector store reachable, models loaded). Do not make liveness depend on third-party APIs or a provider outage restarts every pod.
- **Graceful shutdown**: on SIGTERM the server stops accepting connections and drains; long SSE streams need a generous termination grace period or will be cut. Close clients in lifespan.
- **Timeouts**: ingress/load-balancer idle timeouts (often 60 s) versus long generations; use keep-alives for streams.
- **Behind a proxy**: run with `--proxy-headers` and trusted forwarded IPs so client IPs and HTTPS scheme are correct.
- **Logging**: JSON logs with request id, tenant, model, token counts and latency; never log prompts containing PII unless policy allows (see [PII & Data Privacy](/chapters/pii-data-privacy), [Observability & Tracing](/chapters/llm-observability-tracing)).
- **Config and secrets**: from environment or a secret manager ([Auth, Settings & Config](/chapters/fastapi-auth-settings)).
- **CI/CD**: lint (ruff), types (pyright/mypy), pytest, build image, run eval suite on prompt changes, deploy with rolling or canary strategy ([Canary Releases](/chapters/canary-releases)).

## Real-world examples

- A team ships a RAG API as a 150 MB image plus a separate GPU-backed embedding service; the API scales on CPU and request rate, the model server on GPU queue depth.
- CI runs unit tests with fakes on every commit and an eval gate on prompt changes before merging ([Offline vs Online Evals & CI Regression Gating](/chapters/offline-online-evals-ci)).
- A rolling deploy drops streaming responses because the pod's grace period was 5 s; raising it to 120 s fixed it.

## Trade-offs

- **Workers vs replicas**: workers share a pod's resources cheaply; replicas give isolation and finer autoscaling.
- **Fat image with models vs download at start**: cold start versus image size.
- **Serverless (Lambda/Cloud Run)**: scale-to-zero and no ops, but cold starts, request timeouts, and awkward long streams.
- **Mocks vs real dependencies in tests**: speed versus fidelity; use both layers.

## Common pitfalls

- Using `TestClient` without `with`, so lifespan never ran and `app.state` is missing.
- Leaving `dependency_overrides` set across tests.
- Running as root, shipping dev dependencies, or baking secrets into the image.
- Liveness probes that call the LLM provider.
- `--reload` in production.
- In-memory state (rate limits, caches) silently per-worker.
- Ignoring SIGTERM timing so deploys cut active streams.

## Interview questions

### Q: How do you test an endpoint that depends on an external LLM?
Override the dependency that provides the client with a fake in `dependency_overrides`, assert on response and recorded prompts, and keep live-model checks in a separate eval job.

### Q: Liveness vs readiness probes?
Liveness says the process should be restarted if failing; readiness says whether it can take traffic now (dependencies up, warmed). Failing readiness removes the pod from the load balancer without killing it.

### Q: How many Uvicorn workers should you run?
Roughly one per available CPU core for CPU-influenced workloads; for I/O-bound LLM proxies one or two per pod is often enough, scaling pods instead. Measure memory per worker and provider limits.

### Q: How do you deploy without breaking in-flight streams?
Graceful shutdown with a termination grace period longer than the longest expected stream, stop routing new requests (readiness fails) first, and let existing connections finish.

## Further reading

- FastAPI docs: "Testing", "Deployment" (Docker, workers, HTTPS behind a proxy).
- Uvicorn and Kubernetes docs on probes and termination.
- Related chapters: [Dependency Injection](/chapters/fastapi-dependency-injection), [Docker](/chapters/docker-containers), [Deployment, Scaling & Versioning Prompts/Models](/chapters/llm-deployment-versioning).

## Hands-on practice

Test and containerize a small FastAPI app, then verify graceful behaviour.

### Setup

```bash
uv init deploy-lab && cd deploy-lab && uv add "fastapi[standard]" && uv add --dev httpx pytest
docker --version
```

### Steps

1. Write `app/main.py` with lifespan (sets `app.state.ready = True`), `/health`, `/ready` (503 until ready) and `/chat` using an injected `get_llm`.
2. Write tests: happy path with override, 422, readiness before and after lifespan (use `with TestClient`).
3. Write the Dockerfile above; build with `docker build -t deploy-lab .`.
4. Run it, call `/health`, and confirm it runs as non-root (`docker exec ... whoami`).
5. Add a 10 second SSE endpoint; start a `curl -N` stream, then `docker stop` and observe whether the stream is cut; set `--stop-timeout` and a lifespan shutdown log to compare.
6. Run `uv run pytest` in CI form: `uv sync --frozen && uv run pytest -q`.

### Done when

- [ ] Tests pass locally and inside `docker run --rm deploy-lab uv run pytest` (if you include dev deps in a test stage).
- [ ] The container runs as non-root and `/ready` flips as expected.
- [ ] You observed the effect of the stop timeout on an open stream.
- [ ] Image has no `.env` or dev dependencies.

### Stretch

- Add a GitHub Actions workflow with `uv sync --frozen`, `ruff`, `pytest` and a Docker build.
