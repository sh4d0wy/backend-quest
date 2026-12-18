---
title: Rate Limits, Retries & Backoff for LLM APIs
slug: llm-api-rate-limits-retries
category: ai-gateway
order: 3
must: true
xp: 20
summary: Handle provider rate limits measured in requests and tokens per minute, retry only what is safe with exponential backoff and jitter, and throttle on your side before you hit the wall.
readingMinutes: 14
exercises: []
---

## TL;DR

- LLM providers limit **requests per minute (RPM)** and **tokens per minute (TPM)** (often input and output separately), plus daily or monthly spend caps. Exceeding them returns **HTTP 429**; overload returns **5xx** (some providers use 529).
- **Retry** transient errors (429, 5xx, timeouts, connection resets) with **exponential backoff plus jitter**, honoring the `Retry-After` header when present, and with a **max attempts and total deadline**.
- Do **not** retry 400/401/403/422. A request that is wrong stays wrong.
- Reduce 429s up front: **client-side concurrency limits and token budgets**, queues, batching non-urgent work, and prompt caching.
- Retries are only safe if the call is **idempotent enough**: duplicated completions cost money, and tool-calling agents may repeat side effects ([Idempotency](/chapters/idempotency)).

## The two limits that matter

```mermaid
flowchart LR
    C["Your traffic"] --> L{"Provider limiter"}
    L -->|"under RPM and TPM"| OK["200 OK"]
    L -->|"over RPM or TPM"| E["429 + retry-after"]
    L -->|"provider overloaded"| S["5xx / 529"]
```

*Figure: a request can fail for your own quota (429) or for provider capacity (5xx).*

- **RPM** limits request count; **TPM** limits tokens. Long prompts exhaust TPM long before RPM. Providers usually count a reservation based on prompt size plus the `max_tokens` you ask for, so a huge `max_tokens` can cause 429s even for short outputs.
- Limits are per organization/project and per model, and grow with usage tier. Read your provider's current limits page and response headers (many return remaining-quota headers) rather than assuming numbers.

## Backoff with jitter

Plain exponential backoff (1s, 2s, 4s...) makes every client retry at the same instants, producing a **thundering herd**. **Jitter** randomizes the wait. "Full jitter" picks a random value between 0 and the capped exponential:

```python
import random

def backoff_delay(attempt: int, base: float = 0.5, cap: float = 30.0) -> float:
    """Full jitter: sleep a random time in [0, min(cap, base * 2**attempt)]."""
    return random.uniform(0, min(cap, base * (2 ** attempt)))
```

```mermaid
sequenceDiagram
    participant C as Client
    participant P as Provider
    C->>P: request
    P-->>C: 429 (retry-after: 3)
    Note over C: wait max(retry-after, jittered backoff)
    C->>P: retry 1
    P-->>C: 503
    Note over C: wait jittered backoff (longer)
    C->>P: retry 2
    P-->>C: 200
```

*Figure: waits grow with each attempt and never go below the server's retry-after.*

## A robust retry wrapper

```python
import asyncio, random, time
import httpx

RETRYABLE_STATUS = {408, 409, 429, 500, 502, 503, 504, 529}

async def post_with_retry(client: httpx.AsyncClient, url, *, json, headers,
                          max_attempts=5, deadline_s=60.0):
    start = time.monotonic()
    for attempt in range(max_attempts):
        try:
            r = await client.post(url, json=json, headers=headers, timeout=30)
            if r.status_code not in RETRYABLE_STATUS:
                r.raise_for_status()          # 4xx like 400/401 raise immediately
                return r.json()
            retry_after = float(r.headers.get("retry-after", 0) or 0)
        except (httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError):
            retry_after = 0.0
        delay = max(retry_after, random.uniform(0, min(30, 0.5 * 2 ** attempt)))
        if attempt == max_attempts - 1 or time.monotonic() - start + delay > deadline_s:
            break
        await asyncio.sleep(delay)
    raise RuntimeError("LLM call failed after retries")
```

`Retry-After` is usually seconds; HTTP also allows a date, so parse defensively in production.

## Use the SDK's retries (and know what they do)

Official SDKs already retry. The OpenAI and Anthropic Python SDKs retry connection errors, 408, 409, 429 and 5xx a small default number of times with exponential backoff, and you can set it:

```python
from anthropic import Anthropic
import anthropic

client = Anthropic(max_retries=4, timeout=30.0)   # defaults are small; tune per workload

try:
    msg = client.messages.create(
        model="<model-id>", max_tokens=512,
        messages=[{"role": "user", "content": "Hello"}],
    )
except anthropic.RateLimitError as e:
    print("429 after retries; retry-after:", e.response.headers.get("retry-after"))
except anthropic.APIStatusError as e:
    print("API error", e.status_code)
```

The OpenAI SDK has the same ideas (`OpenAI(max_retries=..., timeout=...)`, `openai.RateLimitError`). **Layering warning:** SDK retries x gateway retries x app retries multiply. 3 x 3 x 3 = 27 calls for one user request. Pick one layer to own retries, usually the gateway, and set the SDK to 0-1.

## Reduce 429s before they happen

```python
import asyncio

class TokenBucket:
    """Client-side TPM limiter: wait until enough token budget has refilled."""
    def __init__(self, tokens_per_minute: int):
        self.rate = tokens_per_minute / 60.0
        self.capacity = tokens_per_minute
        self.tokens = float(tokens_per_minute)
        self.updated = asyncio.get_running_loop().time()
        self.lock = asyncio.Lock()

    async def acquire(self, cost: int):
        cost = min(cost, self.capacity)
        while True:
            async with self.lock:
                now = asyncio.get_running_loop().time()
                self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
                self.updated = now
                if self.tokens >= cost:
                    self.tokens -= cost
                    return
                wait = (cost - self.tokens) / self.rate
            await asyncio.sleep(wait)
```

Estimate `cost` as prompt tokens plus `max_tokens`. Combine with a semaphore (`asyncio.Semaphore(n)`) to cap concurrency. See [Rate Limiting](/chapters/rate-limiting) for the algorithm family.

Other levers: **queue** non-urgent work and drain it at a controlled rate; use provider **batch APIs** for offline jobs (typically discounted and with separate limits); enable **prompt caching** to lower effective input load; lower `max_tokens`; spread load across deployments ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)).

## Real-world examples

- A document-processing job fires 500 parallel calls and gets a wall of 429s. A semaphore of 20 plus a token bucket finishes faster overall because it stops wasting retries.
- A chat product's gateway retries once on 529 with jitter, then falls back to a second provider, and shows "still thinking" for streamed first-token latency above a threshold.
- An agent loop that retried a "send email" tool call after a timeout sent duplicates; the fix was idempotency keys on tools, not more careful backoff.

## Trade-offs

- More retries raise success rate but increase tail latency and cost, and amplify load during a real outage (retry storms). Cap attempts and use a circuit breaker.
- Client-side limiting wastes some quota headroom but gives predictable latency; relying purely on 429 feedback is simple but bursty.
- Streaming: a retry after the first token has been sent would restart the answer; retry only before output starts.

## Common pitfalls

- Retrying without jitter, or without a cap and deadline.
- Retrying non-idempotent tool calls or billing duplicate completions on timeouts the server actually finished.
- Multiplying retry layers.
- Setting a huge `max_tokens` "to be safe", which consumes TPM reservation.
- Ignoring `Retry-After` and retrying immediately.
- Treating timeouts as zero-cost: the provider may still bill the generation.

## Interview questions

### Q: How do you handle HTTP 429 from an LLM provider?
Honor Retry-After, retry with exponential backoff and full jitter up to a max attempts and total deadline, and reduce the cause with client-side concurrency and token budgets, queuing, batching and caching. If still limited, fall back to another deployment or provider.

### Q: Why jitter?
Without it, clients that failed together retry together and re-create the spike. Randomizing spreads the retries.

### Q: Which errors are retryable?
Connection errors, timeouts, 408, 409 (conflict, provider specific), 429 and 5xx. Not 400, 401, 403, 404 or 422.

### Q: RPM vs TPM, which breaks first for LLM apps?
Usually TPM, because prompts are large (RAG context, chat history). Estimating tokens per request and limiting on tokens, not just request count, is the key difference from normal API rate limiting.

### Q: What is the danger of nested retries?
Multiplicative amplification: a few retries in each of the SDK, gateway and app can turn one request into dozens, worsening overload. Centralize retries in one layer.

## Further reading

- AWS Architecture Blog, "Exponential Backoff and Jitter".
- Provider docs on rate limits and error codes (OpenAI, Anthropic).
- Related chapters: [Rate Limiting](/chapters/rate-limiting), [Idempotency](/chapters/idempotency), [Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks), [LLM Gateway Pattern](/chapters/llm-gateway-pattern).

## Hands-on practice

Build a flaky fake LLM server, then make a client survive it without melting it.

### Setup

Python 3.12+, `pip install fastapi uvicorn httpx pytest`. No provider key needed.

### Steps

1. Write a FastAPI app with `POST /v1/chat` that returns 429 with `Retry-After: 1` for the first 2 calls of every 5, 503 for 1 in 10, otherwise 200.
2. Write a naive client with no retries and fire 100 concurrent requests; count failures.
3. Add `post_with_retry` with full jitter, `max_attempts=5` and a 30-second deadline; re-run and count failures and total time.
4. Remove the jitter and compare how many requests hit the server in the same second (log timestamps server-side).
5. Add a semaphore of 10 and observe how total 429s drop.
6. Add a 400 response path and prove the client does not retry it.

### Done when

- [ ] The retrying client succeeds on nearly all 100 calls.
- [ ] You can show with timestamps that jitter spreads retries compared with no jitter.
- [ ] A 400 is raised after exactly one attempt.
- [ ] The total elapsed time respects your deadline.

### Stretch

- Implement the TokenBucket limiter with a fake `tokens` field in the request and show 429s fall to near zero.
