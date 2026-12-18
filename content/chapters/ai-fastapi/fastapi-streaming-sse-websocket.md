---
title: Streaming Responses (SSE & WebSocket)
slug: fastapi-streaming-sse-websocket
category: ai-fastapi
order: 5
must: true
xp: 20
summary: "Stream LLM tokens to clients with FastAPI using Server-Sent Events, StreamingResponse or WebSockets, and handle disconnects."
readingMinutes: 25
exercises: []
---

## TL;DR

- LLM answers take seconds; streaming shows tokens as they are generated, so perceived latency is **time-to-first-token**, not total time.
- **SSE** (one-way, plain HTTP, auto-reconnect) is the default choice for chat. **WebSocket** (two-way, stateful) fits interactive, bidirectional sessions (voice, collaborative agents, cancel/steer messages).
- FastAPI **0.135+** has first-class SSE: `from fastapi.sse import EventSourceResponse, ServerSentEvent`. Older versions use `StreamingResponse` with `media_type="text/event-stream"` (still valid) or the `sse-starlette` package.
- Always handle disconnects and proxy buffering, otherwise you keep paying for tokens nobody reads.

## Built-in SSE (FastAPI 0.135+)

```python
from collections.abc import AsyncIterable
from fastapi import FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel

app = FastAPI()

class Prompt(BaseModel):
    text: str

@app.post("/chat/stream", response_class=EventSourceResponse)
async def stream_chat(prompt: Prompt) -> AsyncIterable[ServerSentEvent]:
    async for token in llm_tokens(prompt.text):          # your provider stream
        yield ServerSentEvent(data=token, event="token")
    yield ServerSentEvent(raw_data="[DONE]", event="done")
```

From the FastAPI docs: each yielded item is JSON-encoded into `data:`; `ServerSentEvent` lets you set `event`, `id`, `retry` and `comment`; `raw_data` sends a string without JSON-encoding (for sentinels like `[DONE]`); `data` and `raw_data` are mutually exclusive. FastAPI sends a keep-alive comment every 15 s, sets `Cache-Control: no-cache` and `X-Accel-Buffering: no`. SSE works on POST too (browsers' `EventSource` only does GET, so for POST use `fetch` with a streaming reader or a library).

Resume after reconnect by reading the `Last-Event-ID` header:

```python
from typing import Annotated
from fastapi import Header

@app.get("/events", response_class=EventSourceResponse)
async def events(last_event_id: Annotated[int | None, Header()] = None) -> AsyncIterable[ServerSentEvent]:
    start = 0 if last_event_id is None else last_event_id + 1
    async for i, item in replay_from(start):
        yield ServerSentEvent(data=item, id=str(i))
```

## Classic approach: StreamingResponse

```python
import json
from fastapi.responses import StreamingResponse

async def sse_gen(text: str):
    async for token in llm_tokens(text):
        yield f"data: {json.dumps({'delta': token})}\n\n"     # event ends with a blank line
    yield "data: [DONE]\n\n"

@app.post("/chat")
async def chat(prompt: Prompt):
    return StreamingResponse(sse_gen(prompt.text), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
```

Works on every FastAPI version. You write framing and headers yourself, so mistakes (missing blank line) are common.

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as FastAPI
  participant P as LLM provider
  B->>F: POST /chat/stream
  F->>P: stream=true
  loop tokens
    P-->>F: delta
    F-->>B: event: token, data: delta
  end
  F-->>B: event: done
  Note over B,F: browser closes tab: handler is cancelled, upstream closed
```
*Figure: FastAPI relays provider tokens to the browser as SSE events.*

## WebSockets

```python
from fastapi import WebSocket, WebSocketDisconnect

@app.websocket("/ws/chat")
async def ws_chat(ws: WebSocket):
    await ws.accept()
    try:
        while True:
            msg = await ws.receive_json()                # client -> server
            async for token in llm_tokens(msg["text"]):
                await ws.send_json({"delta": token})     # server -> client
            await ws.send_json({"done": True})
    except WebSocketDisconnect:
        pass                                             # client left; clean up
```

A WebSocket is one long-lived connection with messages in both directions, so the client can send "stop" mid-generation. The cost: stateful connections (sticky routing or a pub/sub backplane such as Redis to scale across instances), manual auth at connect time (browsers cannot set custom headers on WebSocket; use a short-lived token in the query string or a cookie), and no automatic reconnect.

## SSE vs WebSocket

| | SSE | WebSocket |
|---|-----|-----------|
| Direction | server to client | both |
| Transport | plain HTTP | upgraded TCP |
| Reconnect | built into `EventSource` | write it yourself |
| Proxies/CDNs | easy (disable buffering) | needs upgrade support |
| Auth | normal headers (with `fetch`) | token in URL or first message |
| Best for | chat tokens, progress, logs | voice, multi-turn live sessions, cancel/steer |

## Disconnect handling and cost

- When the client disconnects, the handler task is cancelled; use `try/finally` in the generator to close the upstream provider stream so generation stops.
- Set a max duration and a max token cap; a stuck stream should end itself.
- Count tokens as you stream and write usage to your logs in `finally` (see [Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy)).
- Errors mid-stream cannot change the already-sent `200` status: send an `event: error` message and close.

## Real-world examples

- Chat UIs (ChatGPT-style) use SSE over POST streaming from the provider through the backend.
- A coding agent uses WebSocket to receive tool-approval answers while it streams reasoning.
- MCP's Streamable HTTP transport uses SSE-style streaming responses (see [MCP Fundamentals](/chapters/mcp-fundamentals)).

## Trade-offs

- Streaming complicates moderation/guardrails: unsafe text may reach the user before an output check finishes. Options: check per chunk or sentence, delay a buffer, or stream only low-risk tasks (see [Input/Output Guardrails](/chapters/input-output-guardrails)).
- Streaming defeats response caching and makes retries harder (partial output already shown).
- Each open stream holds a connection; capacity planning is by concurrent streams, not RPS.

## Common pitfalls

- Reverse-proxy buffering (nginx, some CDNs): tokens arrive in one lump. Disable buffering and compression for the route.
- Missing blank line terminator or wrong media type, so the browser never fires events.
- Blocking calls inside the generator, stalling all streams.
- Not stopping upstream generation on disconnect.
- Using `EventSource` when you need POST bodies or custom auth headers.
- Idle timeouts at load balancers (often 60 s): use keep-alive comments.

## Interview questions

### Q: SSE or WebSocket for an LLM chat feature, and why?
SSE for most chat: one-way token flow, simple, works over HTTP infrastructure, auto-reconnect. WebSocket when the client must talk back during generation (barge-in, stop, voice), accepting the operational cost of stateful connections.

### Q: How do you make sure a cancelled request stops incurring cost?
Close the upstream stream when the handler is cancelled (`try/finally` or context managers around the provider call), and cap tokens and duration server-side.

### Q: Why might streaming not work behind nginx?
Proxy response buffering and gzip hold data until a buffer fills. Use `X-Accel-Buffering: no` or `proxy_buffering off` for that location, and avoid compressing the event stream.

### Q: How do you scale WebSockets across instances?
Load balancer with sticky connections and a shared pub/sub backplane (Redis, NATS) so messages can reach the instance holding the user's socket.

## Further reading

- FastAPI docs: "Server-Sent Events (SSE)", "WebSockets".
- MDN: "Using server-sent events", "WebSockets API".
- Related chapters: [HTTP Clients & Streaming](/chapters/httpx-streaming-sse), [Latency & Streaming UX](/chapters/latency-streaming-ux).

## Hands-on practice

Implement a streaming chat endpoint with a fake token generator, both as SSE and WebSocket.

### Setup

```bash
uv init stream-lab && cd stream-lab && uv add "fastapi[standard]" httpx websockets
uv run python -c "import fastapi; print(fastapi.__version__)"   # 0.135+ for fastapi.sse
```

### Steps

1. Write `fake_tokens(text)` as an async generator yielding words with `await asyncio.sleep(0.1)` and a `finally` that prints "upstream closed".
2. Add `POST /chat/stream` using `EventSourceResponse` (or `StreamingResponse` if your FastAPI is older).
3. Test with `curl -N -X POST localhost:8000/chat/stream -H 'content-type: application/json' -d '{"text":"hello streaming world"}'`.
4. Press Ctrl+C in curl mid-stream and confirm the server prints "upstream closed".
5. Add `/ws/chat` and a small `websockets` client that sends a message and prints deltas.
6. Add an `event: error` path by raising inside the generator after 3 tokens and observe what the client sees.

### Done when

- [ ] Tokens appear one by one in curl, not all at the end.
- [ ] Disconnect triggers the generator's cleanup message.
- [ ] The WebSocket client receives deltas and a done message.
- [ ] You can state what status code the client saw for the mid-stream error and why.

### Stretch

- Add `id:` to events and implement `Last-Event-ID` resume from an in-memory buffer.
