---
title: Background Tasks & Workers
slug: fastapi-background-tasks-workers
category: ai-fastapi
order: 6
must: false
xp: 10
summary: "Run work after the response with BackgroundTasks, and move long, retryable or heavy jobs to a real queue and workers."
readingMinutes: 20
exercises: []
---

## TL;DR

- `BackgroundTasks` runs a function **after the response is sent**, in the same process. Great for small, best-effort work (send an email, write an audit log). Not durable: if the process dies, the task is lost.
- Anything long (document ingestion, batch embedding, eval runs), retryable, or heavy needs a **queue + worker** (arq, Celery, RQ, Dramatiq, or a cloud queue), with a job id the client can poll.
- Pattern: `POST /jobs` returns **202 Accepted** with a `job_id`; a worker processes; `GET /jobs/{id}` (or a webhook/SSE) reports status.

## BackgroundTasks

```python
from fastapi import FastAPI, BackgroundTasks

app = FastAPI()

def log_usage(tenant: str, tokens: int) -> None:
    ...   # write to DB / metrics

@app.post("/ask")
async def ask(q: str, bg: BackgroundTasks):
    answer, tokens = await answer_question(q)
    bg.add_task(log_usage, "acme", tokens)       # runs after the response is delivered
    return {"answer": answer}
```

Facts: tasks may be `def` (run in the thread pool) or `async def` (run on the loop); they run after the response is sent, but still **inside the worker process**, consuming its CPU and memory; an exception in a task is logged and not visible to the client; there is no retry, no persistence, no visibility.

## When it is not enough

```mermaid
flowchart LR
  C[Client] -->|POST /documents| A[API]
  A -->|enqueue job| Q[(Queue: Redis / SQS)]
  A -->|202 + job_id| C
  Q --> W1[Worker 1]
  Q --> W2[Worker 2]
  W1 --> S[(Result store + status)]
  C -->|GET /jobs/id| A
  A --> S
```
*Figure: API accepts and enqueues, workers consume independently, client polls status.*

Use a queue when you need: durability across restarts, retries with backoff, scheduling, rate limiting per provider, independent scaling of workers (GPU box), priorities, or work that outlives a request by minutes.

### Sketch with arq (async Redis queue)

```python
# worker.py
from arq import create_pool
from arq.connections import RedisSettings

async def ingest_document(ctx, doc_id: str):
    # parse, chunk, embed, upsert to vector DB; must be idempotent
    ...

class WorkerSettings:
    functions = [ingest_document]
    redis_settings = RedisSettings()
    max_tries = 5
```

```python
# api.py: enqueue
from arq import create_pool
from arq.connections import RedisSettings

@app.post("/documents", status_code=202)
async def upload(doc_id: str):
    pool = await create_pool(RedisSettings())
    job = await pool.enqueue_job("ingest_document", doc_id)
    return {"job_id": job.job_id}
```

(In a real app create the pool once in lifespan.) Celery is the heavyweight, sync-first alternative with a bigger ecosystem; RQ is simple; Dramatiq is a middle ground. Check each project's documentation for current setup details.

## Designing jobs well

- **Idempotent**: the same job delivered twice (at-least-once delivery) must not duplicate vectors or charges. Use deterministic ids (hash of doc + chunk index) and upserts; see [Idempotency](/chapters/idempotency).
- **Small payloads**: pass ids, not documents; workers load data themselves.
- **Status model**: `queued, running, succeeded, failed` plus progress and error message stored in DB/Redis.
- **Retries with backoff and a dead-letter queue** for poison messages.
- **Timeouts and cancellation** per job; per-provider concurrency caps inside workers.
- **Observability**: propagate a trace/request id from the API into the job.

## Real-world examples

- Ingestion: upload a 300-page PDF, return 202, workers extract, chunk, embed in batches and upsert to the vector DB; the UI polls progress ([Ingestion Pipelines & Freshness](/chapters/rag-ingestion-freshness)).
- A PR reviewer webhook must answer GitHub in seconds; it enqueues the review and returns 200, and a worker posts comments later ([Building an AI PR Reviewer](/chapters/building-ai-pr-reviewer)).
- Nightly eval runs executed by a scheduled worker, results stored for dashboards.

## Trade-offs

| | BackgroundTasks | Queue + workers |
|---|-----|------|
| Setup | zero | broker, worker process, deploy |
| Durability | none | yes (broker persistence) |
| Retries | manual | built in |
| Scaling | tied to API | independent |
| Visibility | logs only | status, metrics, DLQ |

- Workers add operational surface (another deploy, broker monitoring) but decouple API latency from job time.
- At-least-once delivery means you must write idempotent handlers; exactly-once is generally not available.

## Common pitfalls

- Using BackgroundTasks for a 5-minute job: it competes with API traffic and dies on deploy.
- Non-idempotent jobs, so retries duplicate embeddings or send two emails.
- Sending large blobs through the queue.
- No status endpoint, leaving users guessing.
- Workers sharing one rate limit budget with the API, starving interactive traffic; separate queues or keys.
- Losing the job on graceful shutdown: ensure workers finish or requeue in-flight jobs.

## Interview questions

### Q: BackgroundTasks vs Celery?
BackgroundTasks is in-process, post-response, non-durable and has no retries; fine for tiny best-effort work. Celery (or any queue) is durable, distributed, retryable and independently scalable; use for long or critical work.

### Q: How do you expose a long-running operation in a REST API?
Return `202 Accepted` with a job id and a status URL (or webhook). The client polls `GET /jobs/{id}` or subscribes via SSE; the job record holds state, progress, result or error.

### Q: Why must queue consumers be idempotent?
Delivery is typically at-least-once: crashes, timeouts and retries cause duplicates. Idempotent handlers (deterministic ids, upserts, dedupe keys) make duplicates harmless.

### Q: Why separate ingestion workers from the API?
Different resource profiles and scaling needs (CPU/GPU/memory heavy, bursty), isolation of failures, and the ability to rate-limit external providers independently.

## Further reading

- FastAPI docs: "Background Tasks".
- arq, Celery and Dramatiq documentation; the "Transactional outbox" pattern.
- Related chapters: [Idempotency](/chapters/idempotency), [Message Queues & Kafka Basics](/chapters/message-queues-kafka-basics), [Ingestion Pipelines & Freshness](/chapters/rag-ingestion-freshness).

## Hands-on practice

Compare BackgroundTasks with a real queue by killing the process mid-job.

### Setup

```bash
uv init bg-lab && cd bg-lab && uv add "fastapi[standard]" arq redis
docker run -d --name bg-redis -p 6379:6379 redis:7
```

### Steps

1. Implement `POST /fast-job` using `BackgroundTasks` that writes 10 lines to `out.txt`, one per second.
2. Start the server, call it, then kill the server after 3 seconds; count lines written.
3. Implement `ingest_document` as an arq job that appends progress to Redis (`job:<id>`), and `POST /jobs` returns 202 with the id.
4. Run the worker (`uv run arq worker.WorkerSettings`), submit a job, kill the worker mid-way, restart, and observe retry behaviour.
5. Make the job idempotent: store processed step numbers so a retry resumes without duplicates.
6. Add `GET /jobs/{id}` returning status and progress.

### Done when

- [ ] The BackgroundTasks run lost work after the kill; you can show the partial file.
- [ ] The queued job completed after worker restart with no duplicated output.
- [ ] Status endpoint shows `queued`, `running`, `succeeded`.
- [ ] You can explain which guarantees changed between the two designs.

### Stretch

- Add a max-tries limit with a dead-letter list for jobs that always fail.
