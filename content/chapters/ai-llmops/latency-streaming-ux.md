---
title: Latency & Streaming UX
slug: latency-streaming-ux
category: ai-llmops
order: 2
must: false
xp: 10
summary: Understand where LLM latency comes from (queueing, prefill, decode) and cut perceived and real latency with streaming, smaller prompts and models, parallelism and good UX.
readingMinutes: 15
exercises: []
---

## TL;DR

- LLM latency = network + queueing + **prefill** (processing the prompt, grows with input tokens) + **decode** (one token at a time, grows with output tokens). Decode usually dominates for long answers.
- Key metrics: **time to first token (TTFT)**, **inter-token latency / tokens per second**, and total latency. Track p50 and p95/p99.
- **Streaming** does not make generation faster; it makes it *feel* faster by showing tokens as they arrive. Use SSE or WebSocket ([Streaming Responses](/chapters/fastapi-streaming-sse-websocket)).
- Real latency levers: shorter prompts, shorter outputs, smaller or faster models, prompt caching, parallel independent calls, speculative/predicted outputs, avoiding sequential agent hops.
- UX levers: stream, show progress for tools ("searching docs..."), optimistic UI, skeletons, and let users stop generation.

## Anatomy of one request

```mermaid
sequenceDiagram
    participant U as User
    participant A as App server
    participant M as Model API
    U->>A: send message
    A->>A: retrieve, build prompt (ms to s)
    A->>M: request
    M->>M: queue + prefill (TTFT)
    M-->>A: token 1
    A-->>U: token 1 (first paint)
    loop decode
        M-->>A: next token
        A-->>U: next token
    end
    M-->>A: finish_reason, usage
```
*Figure: TTFT covers queueing and prefill; the decode loop streams one token at a time.*

Rules of thumb: prefill cost scales with prompt length (large RAG contexts slow TTFT); decode time is roughly `output_tokens / tokens_per_second`; a 500-token answer at 50 tokens/s takes 10 s. Reasoning models add hidden "thinking" tokens before the first visible token, raising TTFT.

## Streaming the response through your API

```python
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from openai import AsyncOpenAI
import json

app = FastAPI()
client = AsyncOpenAI()

async def sse(prompt: str):
    stream = await client.chat.completions.create(
        model="gpt-4o-mini", stream=True,
        messages=[{"role": "user", "content": prompt}])
    async for chunk in stream:
        delta = chunk.choices[0].delta.content if chunk.choices else None
        if delta:
            yield f"data: {json.dumps({'t': delta})}\n\n"
    yield "event: done\ndata: {}\n\n"

@app.get("/chat")
async def chat(q: str):
    return StreamingResponse(sse(q), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
```

Gotchas: reverse proxies and CDNs may **buffer** the stream (`X-Accel-Buffering: no` for nginx, disable response buffering/compression for the route); handle client disconnects so you stop paying for tokens nobody reads; measure TTFT on the server and the browser. See [HTTP Clients & Streaming](/chapters/httpx-streaming-sse) for the client side.

## Reducing real latency

| Lever | Effect | Trade-off |
|-------|--------|-----------|
| Shorter prompts (trim history, fewer chunks, compress) | Lower TTFT, lower cost | May lose context |
| Cap `max_tokens`, ask for concise output | Lower decode time | Truncation risk |
| Smaller/faster model for easy tasks | Large win | Quality; needs routing ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)) |
| Prompt caching of long static prefix | Lower TTFT and cost | Prefix must be identical ([Prompt Caching & Batching](/chapters/prompt-caching-batching)) |
| Parallelise independent calls (`asyncio.gather`) | Wall time = slowest, not sum | Rate limits, cost |
| Retrieve concurrently with other prep; precompute embeddings | Hides IO | Complexity |
| Fewer sequential LLM hops (merge steps, avoid chatty agents) | Each hop adds a full round trip | Less modular |
| Speculative decoding / predicted outputs (provider or self-hosted feature) | Faster decode for predictable text | Provider/engine dependent |
| Regional endpoints, keep-alive connections | Cuts network | Ops |
| Semantic or exact response cache ([Semantic Caching](/chapters/semantic-caching)) | Instant on hit | Staleness, wrong hits |

```python
import asyncio

async def prepare(q: str):
    docs, intent = await asyncio.gather(retrieve(q), classify_intent(q))  # independent: run together
    return docs, intent
```

Also set explicit **timeouts** (connect, first token, total) and a **hedge/fallback**: if no first token in N seconds, try a second provider or smaller model ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)).

## UX patterns

- **Stream text** and render Markdown incrementally; avoid layout jumps.
- **Progress for non-text steps:** "Searching knowledge base...", "Calling tool: orders" via typed SSE events (`event: status`), because retrieval and tools happen before the first token.
- **Structured outputs and streaming:** partial JSON is not valid until complete; stream a text field and send structured data at the end, or use a tolerant incremental parser.
- **Stop button** wired to cancelling the upstream request.
- **Perceived speed:** an immediate acknowledgement, then streaming, beats a spinner for 8 s.
- **Long jobs** (minutes): switch to async: return a job id, poll or push, email on completion ([Background Tasks & Workers](/chapters/fastapi-background-tasks-workers)).
- Set expectations for slow modes (deep reasoning) in the UI.

## Measuring

```python
import time

async def timed_stream(stream):
    t0 = time.perf_counter(); ttft = None; n = 0
    async for chunk in stream:
        if ttft is None:
            ttft = time.perf_counter() - t0
        n += 1
        yield chunk
    total = time.perf_counter() - t0
    log.info("llm_latency", ttft=ttft, total=total, chunks=n)   # also export as histograms
```

Record TTFT and total as histograms per model and route; alert on p95. Use traces ([Observability & Tracing](/chapters/llm-observability-tracing)) to see whether time went to retrieval, queueing or decode. Latency percentiles matter more than averages ([Latency Percentiles](/chapters/latency-percentiles)).

## Real-world examples

- Chat products show first tokens within about a second even though full answers take many seconds: streaming plus fast prefill via caching.
- Voice assistants optimise TTFT above all: small model, streaming into text-to-speech sentence by sentence.
- Autocomplete uses small models and tight `max_tokens` because users tolerate only hundreds of milliseconds.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Streaming | Great perceived speed | Harder error handling mid-stream, proxy issues, no output validation before display |
| Non-streaming | Simple, can validate whole output first | Feels slow |
| Smaller model | Fast, cheap | Lower quality |
| Parallel calls | Lower wall time | Higher burst cost, rate limits |
| Shorter answers | Faster | Less helpful |

## Common pitfalls

- Streaming through a buffering proxy, then wondering why nothing appears until the end.
- Not cancelling upstream on disconnect.
- Output moderation that needs the full text, defeating streaming; use incremental checks or hold back chunks ([Output Guardrails](/chapters/input-output-guardrails)).
- Reporting average latency only.
- Huge system prompts and full chat history sent every turn.
- Errors mid-stream returned as HTTP 500 after headers were already sent; send an `event: error`.

## Interview questions

### Q: Where does LLM latency come from and how do you reduce it?
Network, queueing, prefill proportional to input tokens, decode proportional to output tokens. Reduce tokens in and out, use smaller models or caching, parallelise independent calls, cut sequential hops, and stream for perceived speed.

### Q: Does streaming reduce latency?
Not total time; it reduces time to first visible output. It requires SSE/WebSocket, careful proxy config and disconnect handling.

### Q: How do you stream output that must be validated by a guardrail?
Incrementally check chunks or sentences, buffer a small window, stop and replace on violation, or accept a non-streamed path for high-risk routes.

## Further reading

- Provider docs on streaming and latency optimisation.
- MDN: Server-sent events.
- Related chapters: [Streaming Responses (SSE & WebSocket)](/chapters/fastapi-streaming-sse-websocket), [Async/Await & asyncio](/chapters/python-asyncio), [Caching & Cost Optimisation](/chapters/llm-cost-optimisation), [How LLMs Work](/chapters/how-llms-work).

## Hands-on practice

Measure and then improve TTFT and total latency of a streaming endpoint.

### Setup

Python 3.12+, `uv add fastapi uvicorn openai httpx`, an API key, and optionally nginx in Docker to test buffering.

### Steps

1. Build `/chat` as above and call it with `curl -N` to watch tokens arrive.
2. Add the timing wrapper and log TTFT and total for 20 requests; compute p50 and p95.
3. Send a prompt with 5,000 tokens of filler and compare TTFT to a short prompt.
4. Cap `max_tokens` and ask for brevity; compare total time.
5. Run two independent calls with `asyncio.gather` versus sequentially.
6. Put nginx in front without then with `proxy_buffering off` and observe the difference.
7. Cancel the browser/curl request mid-stream and confirm the server stops the upstream call.

### Done when

- [ ] You have a table of TTFT and total latency for short vs long prompts.
- [ ] Parallel calls show wall time near the slowest, not the sum.
- [ ] The nginx test demonstrates buffering and its fix.
- [ ] A client disconnect stops token generation server-side (verify in logs or provider usage).

### Stretch

- Emit `event: status` messages for retrieval and tool steps before the first token.
- Add a first-token timeout that falls back to a smaller model.
