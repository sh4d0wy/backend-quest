---
title: HTTP Clients & Streaming (httpx, SSE)
slug: httpx-streaming-sse
category: ai-python
order: 4
must: true
xp: 20
summary: "Call LLM and tool APIs with httpx, configure timeouts and pooling, and consume Server-Sent Event token streams."
readingMinutes: 25
exercises: []
---

## TL;DR

- **httpx** is the standard modern Python HTTP client: sync and async APIs, HTTP/2 option, timeouts, connection pooling, streaming.
- Reuse one `AsyncClient` for the app's lifetime; set **explicit timeouts** (the default is 5 seconds for everything, and `None` means wait forever).
- LLM providers stream tokens as **Server-Sent Events (SSE)**: a long-lived HTTP response with lines like `data: {...}` separated by blank lines.
- Use `client.stream(...)` and iterate lines; never `await response.text()` on a stream, it buffers everything.

## httpx basics

```python
import httpx

timeout = httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0)
limits = httpx.Limits(max_connections=100, max_keepalive_connections=20)

async with httpx.AsyncClient(base_url="https://api.example.com", timeout=timeout, limits=limits,
                             headers={"Authorization": "Bearer ..."}) as client:
    r = await client.post("/v1/chat", json={"model": "m", "messages": [{"role": "user", "content": "hi"}]})
    r.raise_for_status()           # raises httpx.HTTPStatusError on 4xx/5xx
    data = r.json()
```

Notes:

- `read` is the gap between received chunks, not total time. A streamed answer can run 60 s overall without tripping a 10 s read timeout as long as tokens keep arriving.
- Exceptions: `httpx.TimeoutException` (connect/read/write/pool subclasses), `httpx.HTTPStatusError`, `httpx.TransportError` for network failures. Retry only idempotent or safely repeatable calls.
- Sync version: `httpx.Client` with the same API; use in scripts or sync code.
- Mount `httpx.MockTransport` or use `respx` to test without network (see [Testing with pytest](/chapters/python-pytest)).

## What SSE looks like on the wire

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache

event: token
data: {"delta": "Hel"}

event: token
data: {"delta": "lo"}

data: [DONE]

```

Fields: `data:`, `event:`, `id:`, `retry:`; lines starting with `:` are comments (keep-alives). An event ends at a blank line; multiple `data:` lines in one event are joined with newlines. SSE is one-way (server to client) over plain HTTP, so it passes through proxies and supports `Last-Event-ID` resume.

```mermaid
sequenceDiagram
  participant C as Your service (httpx)
  participant P as LLM provider
  C->>P: POST /chat {stream: true}
  P-->>C: 200 text/event-stream
  loop per token
    P-->>C: data: {"delta": "..."}
  end
  P-->>C: data: [DONE]
```
*Figure: one request, one long response delivered in small events.*

## Consuming a stream

```python
import json, httpx

async def stream_chat(client: httpx.AsyncClient, payload: dict):
    async with client.stream("POST", "/v1/chat", json={**payload, "stream": True}) as r:
        r.raise_for_status()                      # check status before reading the body
        async for line in r.aiter_lines():
            if not line or line.startswith(":"):  # blank separator or keep-alive comment
                continue
            if line.startswith("data:"):
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    return
                yield json.loads(data)
```

This is the simplified "one `data:` line per event" parser used by most chat APIs. For full spec handling (multi-line data, `event:` names) use a library such as `httpx-sse` (`aconnect_sse`); the official provider SDKs already do this for you. Writing the loop once by hand is still worth it, because it shows what the SDK hides.

### Accumulating and forwarding

```python
async def proxy(client, payload):
    parts = []
    async for chunk in stream_chat(client, payload):
        delta = chunk["delta"]
        parts.append(delta)
        yield delta                       # forward to your own client immediately
    full = "".join(parts)                 # log or cache the full answer afterwards
```

Time-to-first-token (TTFT) is the metric users feel; total latency matters less when text appears progressively (see [Latency & Streaming UX](/chapters/latency-streaming-ux)).

## Real-world examples

- A chat backend calls a provider with `stream=True` through httpx and re-emits events to the browser via FastAPI SSE ([Streaming Responses](/chapters/fastapi-streaming-sse-websocket)).
- A gateway forwards streams from several providers and normalises each provider's event shape into one format.
- A tool server uses plain `AsyncClient.get` with a short timeout and `raise_for_status`, turning HTTP errors into structured tool errors for the agent.

## Trade-offs

| Option | Pros | Cons |
|--------|------|------|
| httpx | sync+async, HTTP/2, great timeouts | extra dep vs stdlib |
| requests | familiar | sync only, no native streaming async |
| aiohttp | mature, fast | different API, client and server in one |
| provider SDK | handles retries, SSE parsing, types | version churn, harder to swap providers |
| SSE vs WebSocket | SSE simple, proxy friendly, auto-reconnect | one-way only |

## Common pitfalls

- Default timeouts: a 5 s read timeout kills slow non-streaming completions; `timeout=None` hangs forever when a provider stalls.
- Creating a client per request: no connection reuse, TLS handshake each time.
- Buffering: using `client.post` for a streaming endpoint waits for the whole body. Also a reverse proxy may buffer (disable with `X-Accel-Buffering: no` on nginx).
- Not closing streams on client disconnect, so you keep paying for tokens. Leave the `async with` block (or cancel the task).
- Logging full API keys in headers or request URLs.
- Retrying a non-idempotent POST that already succeeded; use idempotency keys where the provider supports them.

## Interview questions

### Q: Why is SSE a good fit for LLM token streaming?
Output is one-directional, ordered, and long-lived. SSE is plain HTTP, works with auth headers and proxies, needs no special protocol, and the format is trivially parseable. WebSockets add bidirectional complexity not needed for completion streams.

### Q: What do the httpx timeouts mean?
`connect` for establishing TCP/TLS, `write` for sending the request, `read` for waiting on the next chunk, `pool` for acquiring a connection from the pool. They are per-operation, not an overall deadline; enforce a total deadline with `asyncio.timeout`.

### Q: How do you stop generation when the user closes the tab?
Detect the disconnect in your server (cancellation of the handler task or `request.is_disconnected()`), exit the `client.stream` context, which closes the upstream connection so the provider stops generating.

### Q: How would you test code that calls an LLM over HTTP?
Inject the client; in tests use `httpx.MockTransport` (or respx) returning canned JSON or a scripted SSE body, and assert on parsing, retries and error handling without hitting the network.

## Further reading

- httpx docs: "Async Support", "Timeouts", "Resource Limits", "Streaming Responses".
- WHATWG HTML Living Standard, "Server-sent events" section.
- Related chapters: [Async/Await & asyncio](/chapters/python-asyncio), [Rate Limits, Retries & Backoff for LLM APIs](/chapters/llm-api-rate-limits-retries).

## Hands-on practice

Build a tiny SSE server and a streaming client, and measure time-to-first-token.

### Setup

```bash
uv init sse-lab && cd sse-lab && uv add "fastapi[standard]" httpx
```

### Steps

1. In `server.py` create a FastAPI app with `POST /chat` returning a `StreamingResponse` of an async generator that yields `data: {"delta": "..."}\n\n` for 20 words, 100 ms apart, then `data: [DONE]\n\n` (media type `text/event-stream`).
2. Run it: `uv run fastapi dev server.py`.
3. In `client.py` write `stream_chat` as shown above with an explicit `httpx.Timeout`. Print each delta immediately with `flush=True`.
4. Record time-to-first-token and total time with `time.perf_counter()`.
5. Compare with a non-streaming `client.post` of the same endpoint: confirm you receive nothing until the end.
6. Kill the client mid-stream and verify the server notices (log in a `finally` inside the generator).

### Done when

- [ ] Words appear progressively; TTFT is about 100 ms and total about 2 s.
- [ ] The non-streaming call returns only after about 2 s.
- [ ] The server logs cleanup when the client disconnects.
- [ ] A 1 s `read` timeout does not fire on the 100 ms-spaced stream, but fires if you sleep 3 s between tokens.

### Stretch

- Add `id:` fields and resume from `Last-Event-ID` on reconnect.
