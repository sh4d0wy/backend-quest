---
title: Building an MCP Server in Python
slug: building-mcp-server-python
category: ai-agents-mcp
order: 3
must: true
xp: 20
summary: "Build, run, test and deploy an MCP server with the official Python SDK: tools, resources, prompts, Context, stdio vs Streamable HTTP, mounting in an ASGI app, and design rules for good tools."
readingMinutes: 15
exercises: []
---

## TL;DR

- With the official `mcp` Python SDK, a server is a few decorated functions: `@mcp.tool()`, `@mcp.resource("uri://{param}")`, `@mcp.prompt()`. **Type hints become the JSON Schema; the docstring becomes the description.**
- Run **stdio** for local hosts (`uv run mcp dev server.py` for the Inspector) or **Streamable HTTP** for remote ones (`uv run mcp run server.py --transport streamable-http`, default `http://localhost:8000/mcp`).
- Test with the in-memory `Client(mcp)`; no network or subprocess needed.
- Design tools for a **model**, not a human: clear names, tight schemas, small outputs, actionable errors, read-only by default.
- **API naming note**: SDK v2 documents `from mcp.server import MCPServer`; v1 code uses `from mcp.server.fastmcp import FastMCP` (same decorator style). Check the docs for the version you install.

## Install and a first server

```bash
uv init notes-mcp && cd notes-mcp
uv add "mcp[cli]"          # Python 3.11+; samples tested with mcp 2.3.0 (MCPServer API; v1 used FastMCP)
```

```python
# server.py
from mcp.server import MCPServer

mcp = MCPServer("Notes")

NOTES: dict[int, str] = {1: "Buy milk", 2: "Review PR 42"}

@mcp.tool()
def search_notes(query: str, limit: int = 5) -> list[str]:
    """Find notes whose text contains `query` (case-insensitive). Returns at most `limit` notes."""
    q = query.lower()
    return [t for t in NOTES.values() if q in t.lower()][:limit]

@mcp.tool()
def add_note(text: str) -> int:
    """Create a note and return its numeric id."""
    new_id = max(NOTES, default=0) + 1
    NOTES[new_id] = text
    return new_id

@mcp.resource("notes://{note_id}")
def get_note(note_id: int) -> str:
    """Full text of one note, addressed by id."""
    return NOTES[note_id]

@mcp.prompt()
def summarize_notes() -> str:
    """Ask the model to summarize all notes."""
    return "Summarize these notes in three bullets:\n" + "\n".join(NOTES.values())
```

Run it:

```bash
uv run mcp dev server.py                                    # stdio + MCP Inspector (needs npx)
uv run mcp run server.py --transport streamable-http        # http://localhost:8000/mcp
```

Plain returns are enough: the SDK converts the return value into `content` (text the model reads) and, where there is a return type annotation, `structured_content` (typed data for the client app). A `-> str` tool yields `{'result': '...'}` in `structured_content`; richer return types (Pydantic models, dataclasses, `TypedDict`s) produce an output schema, so annotate them accurately.

## Tool annotations and constraints

Hints describe behavior to clients (they are **not** security):

```python
from typing import Annotated
from pydantic import Field

@mcp.tool(
    title="Search the catalog",
    # annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False),  # import from the SDK's types module
)
def search_catalog(query: str, limit: Annotated[int, Field(ge=1, le=50)] = 5) -> list[str]:
    """Search books by title or author."""
    return []
```

Constraint violations (like `limit=100`) are rejected before your function runs and the validation message goes back to the model as the tool result, so write constraints and descriptions the model can act on.

## Context: logging, progress, elicitation

Annotate a parameter with `Context` and the SDK injects it:

```python
from mcp.server.mcpserver import Context

@mcp.tool()
async def reindex(path: str, ctx: Context) -> str:
    """Rebuild the search index for a directory."""
    files = ["a.md", "b.md", "c.md"]          # stand-in for a real directory walk
    for i, f in enumerate(files, start=1):
        await ctx.report_progress(i, len(files), f"indexing {f}")
    return f"indexed {len(files)} files (request {ctx.request_id})"
```

`ctx.report_progress(progress, total, message)` streams progress; `ctx.elicit(message, schema)` asks the human a question mid-call (for confirmation of risky actions). Log with Python's `logging` module; on **stdio never print to stdout**, configure `logging` to stderr.

## Testing in memory

```python
# test_server.py  (uv add --dev pytest anyio)
import pytest
from mcp import Client
from server import mcp

@pytest.mark.anyio
async def test_add_and_search() -> None:
    async with Client(mcp) as client:
        added = await client.call_tool("add_note", {"text": "Pay rent"})
        assert added.structured_content == {"result": 3}
        found = await client.call_tool("search_notes", {"query": "rent"})
        assert "Pay rent" in str(found.content)
```

(pytest basics: [Testing with pytest](/chapters/python-pytest). If your test config does not enable the `anyio` plugin backend, parametrize it to `asyncio` as shown in the anyio docs.)

## Deploying: standalone vs inside an existing app

```mermaid
flowchart LR
    H["Host (IDE/agent)"] -->|"stdio"| P["python server.py (subprocess)"]
    H2["Remote host"] -->|"HTTPS POST /mcp"| LB["Load balancer / gateway"]
    LB --> A1["uvicorn: MCP app"]
    LB --> A2["uvicorn: MCP app"]
    A1 --> D[("DB / APIs")]
    A2 --> D
```
*Figure: stdio runs as a child of the host; Streamable HTTP runs as an ordinary web service behind a load balancer.*

`mcp.streamable_http_app()` returns an ASGI app you can serve with `uvicorn server:app` or mount in a larger Starlette app. When mounting, the host app must start the session manager in its lifespan, otherwise the first request to `/mcp` fails:

```python
import contextlib
from starlette.applications import Starlette
from starlette.routing import Mount

@contextlib.asynccontextmanager
async def lifespan(app):
    async with mcp.session_manager.run():
        yield

app = Starlette(routes=[Mount("/", app=mcp.streamable_http_app())], lifespan=lifespan)
```

Order matters: `Mount("/")` matches everything, so your own routes (health checks) go **before** it. FastAPI can host it the same way (it is ASGI); see [FastAPI Basics](/chapters/fastapi-basics-routing). For production add [auth](/chapters/mcp-security-auth), Origin/host restrictions, timeouts and observability. SDK documentation for this version (`py.sdk.modelcontextprotocol.io`, "Add to an existing app" and "Deploy & scale") is the reference for current keyword arguments; stateless deployment suits horizontal scaling.

## Designing tools for models

| Rule | Why |
|------|-----|
| Name by intent: `search_orders`, not `query1` | The model picks tools by name and description |
| One job per tool; avoid giant "do everything" params | Easier selection and validation |
| Return only needed fields, with limits and pagination hints | Context is precious |
| Errors say how to fix: "unknown status; use one of: open, closed" | Enables self-correction |
| Read-only tools by default; separate mutating tools | Consent and least privilege |
| Idempotency keys for writes | Models retry |
| Wrap APIs by **task** not endpoint | Fewer calls, better results than 1:1 REST wrapping |

## Real-world examples

- **Internal DB server**: `describe_schema`, `run_readonly_query` with a read-only DB role, 100-row cap and a 5 s timeout.
- **Docs server**: a `search_docs` tool plus `docs://{page}` resources so the host can attach whole pages.
- **Code review server**: tools `get_diff(pr)` and `post_comment(pr, file, line, body)` used by the reviewer agent in [AI Code Review](/chapters/building-ai-pr-reviewer).

## Trade-offs

- **Tool vs resource**: if the model should decide to fetch, make it a tool; if the user/app attaches it as context, a resource.
- **stdio vs HTTP**: stdio is easiest and local; HTTP shares one governed server with many users but needs auth and hardening.
- **Stateless vs stateful**: stateless scales trivially; per-user state belongs in your database keyed by the authenticated identity, not in server memory.
- **Wrapping REST 1:1**: quick, but yields chatty, confusing tools; shaping tools around tasks costs design time and pays back in reliability.

## Common pitfalls

- `print()` on stdio, corrupting the protocol stream.
- Returning enormous payloads.
- Doing blocking I/O inside `async def` tools, stalling the event loop ([asyncio](/chapters/python-asyncio)).
- Trusting model arguments: `run_query(sql)` with a read-write connection. Enforce limits in the server, not in the description.
- Forgetting the session-manager lifespan when mounting.
- Mixing SDK major versions (`FastMCP` vs `MCPServer` imports, old client code).

## Interview questions

### Q: How do you expose a Python function as an MCP tool?
Decorate it with `@mcp.tool()` on an MCP server object. Type hints generate the input schema (and return annotations the output schema), the docstring the description. Run it with stdio or Streamable HTTP.

### Q: How would you test an MCP server?
In memory: `Client(mcp)` connects directly to the server object so tests call tools and assert on `content` and `structured_content`, with no sockets. Add Inspector sessions for manual checks and a few end-to-end HTTP tests.

### Q: How do you scale an MCP server?
Use Streamable HTTP behind a load balancer; because requests are self-contained in current revisions, instances are interchangeable. Keep state in external stores, set timeouts, and put auth and rate limiting at the edge ([gateway](/chapters/llm-gateway-pattern) ideas apply).

### Q: What makes a good tool description and schema?
States what it does, when to use it, argument meanings and examples, and constraints (enums, min/max). The model reads these literally.

### Q: What is the difference between `content` and `structured_content` in a tool result?
`content` is what the model reads (text, images). `structured_content` is typed data for the client application, validated against the tool's output schema.

## Further reading

- Python SDK docs (servers, handlers, run): https://py.sdk.modelcontextprotocol.io/
- MCP spec, server features: https://modelcontextprotocol.io/specification/latest
- Related chapters: [MCP Fundamentals](/chapters/mcp-fundamentals), [MCP Security & Auth](/chapters/mcp-security-auth), [FastAPI Basics & Routing](/chapters/fastapi-basics-routing), [Agent Loop & Tool Use](/chapters/agent-loop-tool-use).

## Hands-on practice

Build, test and connect your own MCP server to a real host.

### Setup

Python 3.11+ and `uv`; `uv add "mcp[cli]"` and `uv add --dev pytest anyio`. Node.js with `npx` for the Inspector. Any MCP host that supports local servers (for example Claude Desktop, Claude Code or an IDE) is optional.

### Steps

1. Create a server with at least two tools (one read-only, one that mutates), one resource template and one prompt about a domain you know (todo list, bookmarks, recipes).
2. Add input constraints (`Field(ge=..., le=...)`) and return errors that tell the model how to fix a bad call.
3. Run `uv run mcp dev server.py`, exercise every primitive in the Inspector.
4. Write two in-memory tests with `Client(mcp)`: success and invalid-argument.
5. Serve over Streamable HTTP and call a tool from a 10-line Python `Client` script.
6. Optional: register the server with an MCP-capable host (follow that host's docs) and ask it to use your tools.

### Done when

- [ ] Tools, resource and prompt all appear in the Inspector and work.
- [ ] Invalid input returns an actionable error instead of a stack trace.
- [ ] Your tests pass without starting a network server.
- [ ] You can state whether each of your tools is read-only and why.

### Stretch

Mount the app in Starlette alongside a `/healthz` route, with the session-manager lifespan, and run it under `uvicorn`.
