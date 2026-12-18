---
title: Async Endpoints & Concurrency
slug: fastapi-async-concurrency
category: ai-fastapi
order: 4
must: true
xp: 20
summary: "Know when FastAPI runs a handler on the event loop versus a thread pool, and how to avoid blocking the loop."
readingMinutes: 20
exercises: []
---

## TL;DR

- `async def` handlers run **on the event loop**; `def` handlers run in a **thread pool** (default 40 threads via AnyIO). Both are valid; mixing up their rules is the top FastAPI performance bug.
- Inside `async def`, never call blocking code (sync SDKs, `requests`, `time.sleep`, heavy CPU, big file reads). One blocked handler stalls every concurrent request on that worker.
- Use async libraries (`httpx.AsyncClient`, async DB drivers), `asyncio.to_thread` for blocking calls, and separate processes/workers for CPU-heavy work.
- Scale out with multiple worker processes or replicas; bound outbound concurrency with semaphores.

## Two execution paths

```mermaid
flowchart TD
  R[Request] --> Q{handler kind}
  Q -->|async def| L[run on the event loop thread]
  Q -->|def| T[run in AnyIO thread pool]
  L --> W[await I/O: loop serves others]
  T --> B[blocking is OK, uses one pool thread]
```
*Figure: FastAPI picks the execution path from how you declared the handler.*

```python
import time, asyncio, httpx
from fastapi import FastAPI

app = FastAPI()

@app.get("/bad")
async def bad():
    time.sleep(2)                 # blocks the loop: every other request waits 2 s
    return "done"

@app.get("/ok-async")
async def ok_async():
    await asyncio.sleep(2)        # yields; other requests proceed
    return "done"

@app.get("/ok-sync")
def ok_sync():
    time.sleep(2)                 # runs in a worker thread; loop stays free (limited by pool size)
    return "done"
```

Rule: if you can `await` everything you call, use `async def`. If you call a blocking library, either use plain `def` or wrap the call with `await asyncio.to_thread(...)`.

## Fan-out inside a request

```python
@app.post("/ask")
async def ask(q: str):
    # retrieval and moderation are independent: run them concurrently
    docs, verdict = await asyncio.gather(retrieve(q), moderate(q))
    if verdict.flagged:
        return {"answer": "I can't help with that."}
    return {"answer": await generate(q, docs)}
```

Latency becomes `max(retrieve, moderate) + generate` rather than the sum. Pair with timeouts (`asyncio.timeout`) so a slow dependency cannot hold the request.

## Bounding concurrency

```python
LLM_SLOTS = asyncio.Semaphore(20)          # per process

async def call_llm(prompt):
    async with LLM_SLOTS:
        return await client.post(...)
```

With 4 workers this allows up to 80 in-flight provider calls total. Combine with queueing or `429` with `Retry-After` to shed load instead of piling up unbounded tasks.

## CPU-bound work

Embedding with a local model, PDF parsing, tokenising megabytes of text, or regex over huge strings are CPU-bound. Options:

| Option | Use when |
|--------|----------|
| `def` handler or `to_thread` | brief CPU, library releases the GIL (numpy, torch) |
| `ProcessPoolExecutor` | pure-Python CPU, moderate volume |
| Separate worker service / queue | heavy, retryable, or GPU work; see [Background Tasks & Workers](/chapters/fastapi-background-tasks-workers) |
| Model server (vLLM, Triton, TEI) | GPU inference behind its own API |

## Workers and processes

One Uvicorn process = one event loop = one core for Python code. In production run several processes (`fastapi run --workers 4`, or Gunicorn with Uvicorn workers, or multiple container replicas under Kubernetes). Each process has its own memory: in-process caches, semaphores and global state are **per worker**. Share state through Redis or a database.

## Disconnects and cancellation

When a client drops, Starlette cancels the handler task (for streaming, the generator stops). Release resources in `finally` and let `asyncio.CancelledError` propagate. For long non-streaming work, check `await request.is_disconnected()` periodically if wasted work is costly.

## Real-world examples

- A RAG endpoint originally used the sync `openai` client inside `async def` and capped at about 10 req/s per worker; switching to the async client (or a `def` handler) tripled throughput with no hardware change.
- An embedding endpoint runs `sentence-transformers` in a `def` handler with 2 workers, because the model releases the GIL in torch ops, and gates concurrency with a semaphore to keep memory stable.
- A PDF ingestion route returns `202 Accepted` and offloads parsing to a queue worker rather than a request thread.

## Trade-offs

- **Async everywhere** gives the best concurrency for I/O, but one sync library call can undo it; **sync handlers** are forgiving but limited by the thread pool size.
- **Threads vs processes**: threads share memory, processes bypass the GIL but cost memory (each loads your model).
- **Fan-out parallelism** cuts latency but multiplies provider load and cost.
- **Workers per core**: more workers raises throughput until memory or provider limits bind.

## Common pitfalls

- Sync SDK or `requests` inside `async def`.
- Awaiting sequentially when calls are independent.
- Thinking `async def` makes CPU code faster.
- Global `asyncio.Semaphore` created at import time before the loop exists; create it in lifespan (or lazily).
- Shared in-memory state assumed global with multiple workers.
- Holding a DB connection while waiting on a slow LLM call; fetch, release, then call.

## Interview questions

### Q: What happens if you call `time.sleep(5)` in an `async def` endpoint?
It blocks the event loop thread, so all other requests on that worker are frozen for 5 s. Use `await asyncio.sleep`, or a `def` endpoint / `to_thread` for truly blocking calls.

### Q: Is a `def` endpoint bad in FastAPI?
No. It runs in a thread pool, ideal for blocking libraries. The cost is thread overhead and a pool cap (40 by default).

### Q: How do you scale a FastAPI app for CPU-heavy work?
Multiple processes/replicas, offload to worker queues or model servers, and keep the API process for I/O orchestration.

### Q: How do you reduce latency of a RAG request?
Run independent steps concurrently (retrieval, moderation, metadata), stream the answer, set per-step timeouts, and cache embeddings and frequent answers.

## Further reading

- FastAPI docs: "Concurrency and async / await".
- AnyIO docs on thread limiters; Uvicorn deployment docs.
- Related chapters: [Async/Await & asyncio](/chapters/python-asyncio), [Streaming Responses](/chapters/fastapi-streaming-sse-websocket).

## Hands-on practice

Prove the effect of blocking the loop with a load test.

### Setup

```bash
uv init conc-lab && cd conc-lab && uv add "fastapi[standard]" httpx
```

### Steps

1. Write the three endpoints `/bad`, `/ok-async`, `/ok-sync` (each a 1 s delay) plus `/ping` returning immediately.
2. Run with a single worker. In a script, send 20 concurrent requests to each slow endpoint with `httpx.AsyncClient` and `asyncio.gather`; record total time.
3. While `/bad` is running, time a request to `/ping`; compare with the same during `/ok-async`.
4. Reduce the thread limit (`anyio.to_thread.current_default_thread_limiter().total_tokens = 5` in lifespan) and re-test `/ok-sync` with 20 concurrent calls.
5. Add `/fan-out` that gathers three 1 s awaits and confirm about 1 s total.
6. Run with `fastapi run --workers 2` and observe changes.

### Done when

- [ ] `/bad` with 20 concurrent calls takes about 20 s; `/ok-async` about 1 s.
- [ ] `/ping` is delayed only during `/bad`.
- [ ] Thread limit 5 makes `/ok-sync` about 4 s for 20 calls.
- [ ] You can explain each number.

### Stretch

- Add a semaphore-limited upstream call and show queueing under load instead of failures.
