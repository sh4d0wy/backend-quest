---
title: Async/Await & asyncio
slug: python-asyncio
category: ai-python
order: 3
must: true
xp: 20
summary: "Run many I/O-bound LLM and database calls concurrently on one thread with coroutines, tasks, semaphores and timeouts."
readingMinutes: 25
exercises: []
---

## TL;DR

- LLM apps are **I/O-bound**: most wall time is waiting on a network call. `asyncio` lets one thread juggle hundreds of waiting calls.
- `async def` makes a coroutine; `await` yields control to the **event loop** while waiting. Nothing runs concurrently until you schedule it (`asyncio.gather`, `TaskGroup`, `create_task`).
- One blocking call (`time.sleep`, `requests.get`, CPU-heavy loop) inside a coroutine **freezes every other task**.
- Bound concurrency with `asyncio.Semaphore` so you respect provider rate limits; add `asyncio.timeout`.

## The mental model

```mermaid
sequenceDiagram
  participant L as Event loop
  participant A as task A (LLM call)
  participant B as task B (LLM call)
  L->>A: run until first await
  A-->>L: await http (suspend)
  L->>B: run until first await
  B-->>L: await http (suspend)
  Note over L: socket ready for A
  L->>A: resume with response
```
*Figure: a single thread interleaves tasks at `await` points; waiting costs no thread.*

```python
import asyncio, time

async def fake_llm(prompt: str) -> str:
    await asyncio.sleep(1)               # stands in for a network call
    return f"answer to {prompt}"

async def main():
    t = time.perf_counter()
    answers = await asyncio.gather(*(fake_llm(p) for p in ["a", "b", "c"]))
    print(answers, round(time.perf_counter() - t, 1))   # ~1.0s, not 3.0s

asyncio.run(main())
```

Awaiting three calls one after another takes 3s; gathering them takes about 1s.

## Structured concurrency with TaskGroup (3.11+)

```python
async def fan_out(prompts: list[str]) -> list[str]:
    async with asyncio.TaskGroup() as tg:
        tasks = [tg.create_task(fake_llm(p)) for p in prompts]
    return [t.result() for t in tasks]
```

If any task raises, the group cancels the others and raises an `ExceptionGroup` (catch with `except*`). Unlike bare `gather`, no orphan tasks are left running. `gather(..., return_exceptions=True)` is the alternative when you want partial results.

## Limiting concurrency and timeouts

```python
sem = asyncio.Semaphore(8)                # at most 8 in-flight provider calls

async def guarded(prompt: str) -> str:
    async with sem:
        async with asyncio.timeout(30):   # 3.11+: raises TimeoutError, cancels the body
            return await fake_llm(prompt)
```

Semaphore is the simplest client-side throttle; pair it with retries and backoff (see [Rate Limits, Retries & Backoff for LLM APIs](/chapters/llm-api-rate-limits-retries)).

## Blocking code and threads

```python
import asyncio

def cpu_or_blocking(x):                    # e.g. a sync SDK call, PDF parsing
    ...

async def handler(x):
    return await asyncio.to_thread(cpu_or_blocking, x)   # runs in a thread pool
```

`to_thread` fits blocking I/O (sync SDKs, file reads). It does **not** speed up CPU-bound pure-Python work because of the GIL; use `ProcessPoolExecutor` via `loop.run_in_executor` or move work to a worker service. (Free-threaded builds exist but are not the default assumption.)

## Async iteration (streaming)

```python
async def token_stream():
    for tok in ["Hel", "lo", "!"]:
        await asyncio.sleep(0.1)
        yield tok                          # async generator

async def consume():
    async for tok in token_stream():
        print(tok, end="", flush=True)
```

Streaming LLM responses are async iterators; see [HTTP Clients & Streaming](/chapters/httpx-streaming-sse).

## Cancellation

Cancelling a task raises `asyncio.CancelledError` inside it at the next `await`. Do cleanup in `finally`, and **re-raise** `CancelledError`; swallowing it breaks timeouts and shutdown. When a user disconnects from a streaming endpoint, cancellation is how you stop paying for tokens.

## Real-world examples

- A batch job embeds 50,000 chunks: a semaphore of 16 and batches of 100 saturate the provider quota without 429s.
- A RAG request runs retrieval from the vector DB and a metadata lookup in parallel with `gather`, cutting latency by the slower of the two instead of the sum.
- An agent runs independent tool calls concurrently (parallel tool calls) and joins results before the next model turn.

## Trade-offs

| Approach | Best for | Cost |
|----------|----------|------|
| asyncio | many concurrent I/O waits | whole call chain must be async; one blocking call hurts everyone |
| threads | wrapping blocking libraries | memory per thread, GIL for CPU |
| processes | CPU-bound work | serialisation, memory |
| task queue (Celery/RQ/arq) | long or retryable jobs | extra infrastructure |

## Common pitfalls

- Calling `requests.get` or `time.sleep` inside `async def`. Use `httpx.AsyncClient` and `asyncio.sleep`.
- Forgetting `await`: you get a coroutine object and a "never awaited" warning, not a result.
- `asyncio.create_task` without keeping a reference: the task can be garbage-collected mid-flight. Hold references or use a `TaskGroup`.
- Unbounded `gather` over 10,000 items: sockets and rate limits explode. Use a semaphore or chunking.
- Creating a new `AsyncClient` per call, losing connection pooling.
- Calling `asyncio.run()` inside an already running loop (Jupyter, FastAPI handlers).

## Interview questions

### Q: Concurrency vs parallelism, and which does asyncio give?
Concurrency means multiple tasks in progress, interleaved; parallelism means simultaneous execution on multiple cores. asyncio gives concurrency on one thread, ideal for I/O waiting, not CPU parallelism.

### Q: What happens if you call a blocking function in a coroutine?
The event loop cannot run any other task until it returns: latency spikes for all requests. Fix with an async library, `asyncio.to_thread`, or a process pool.

### Q: `gather` vs `TaskGroup`?
`gather` returns results (optionally collecting exceptions) but on error leaves siblings running unless handled. `TaskGroup` provides structured concurrency: all child tasks finish or are cancelled before the block exits.

### Q: How do you stop 1,000 coroutines from hammering an API?
A `Semaphore` (or a worker-pool pattern with an `asyncio.Queue`), plus retry with backoff on 429, plus timeouts.

### Q: Does `async` make my code faster?
Only if there is waiting to overlap. A single sequential request is not faster, and CPU-bound code gets slower from overhead.

## Further reading

- Python docs: "Coroutines and Tasks", "asyncio.TaskGroup", "asyncio.timeout".
- Real Python and Łukasz Langa's asyncio talks for mental models.
- Related chapters: [Async Endpoints & Concurrency](/chapters/fastapi-async-concurrency), [HTTP Clients & Streaming](/chapters/httpx-streaming-sse).

## Hands-on practice

Measure the speed-up from concurrency and break it with a blocking call.

### Setup

```bash
uv init async-lab && cd async-lab   # Python 3.12 or newer
```

### Steps

1. Write `fake_llm` that sleeps a random 0.5 to 1.5 s. Time 20 sequential awaits, then 20 with `gather`.
2. Add a `Semaphore(5)` and show total time is about `20/5 * mean_latency`; print the max in-flight count using a shared counter.
3. Replace `asyncio.sleep` with `time.sleep` inside the coroutine and re-time; explain the result.
4. Fix it with `asyncio.to_thread(time.sleep, 1)`.
5. Wrap calls in `asyncio.timeout(1.0)` and count how many time out; handle `TimeoutError` without crashing the group.
6. Cancel a task mid-flight and confirm its `finally` block runs.

### Done when

- [ ] Sequential is about 20 s, gathered about 1.5 s, semaphore-limited matches your formula within 20 percent.
- [ ] The blocking version is as slow as sequential, and you can say why.
- [ ] Max in-flight never exceeds 5.
- [ ] The cancelled task printed its cleanup message and re-raised `CancelledError`.

### Stretch

- Implement a worker pool using `asyncio.Queue` and N workers instead of a semaphore.
