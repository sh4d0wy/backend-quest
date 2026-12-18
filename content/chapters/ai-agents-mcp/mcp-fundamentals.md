---
title: MCP Fundamentals (Servers, Clients, Transports)
slug: mcp-fundamentals
category: ai-agents-mcp
order: 2
must: true
xp: 20
summary: "The Model Context Protocol: hosts, clients and servers, the three server primitives (tools, resources, prompts), JSON-RPC, stdio and Streamable HTTP transports, and how the protocol evolved."
readingMinutes: 14
exercises: []
---

## TL;DR

- **MCP** (Model Context Protocol) is an open standard, based on **JSON-RPC 2.0**, that lets AI applications connect to external **tools and data** the same way for every integration. Think "USB-C for AI tools" or "LSP for LLM apps": N hosts x M servers instead of N x M custom connectors.
- Roles: **host** (the AI app, e.g. an IDE or chat app) contains **clients**; each client talks to one **server**.
- Servers expose three primitives: **Tools** (model-invoked functions), **Resources** (data the app or user attaches as context), **Prompts** (user-invoked templates). Clients can offer things back (elicitation; sampling and roots in earlier revisions).
- Two standard **transports**: **stdio** (client launches a local subprocess) and **Streamable HTTP** (a remote service with one POST endpoint, optionally SSE streaming). The old HTTP+SSE transport is deprecated.
- The spec **changes**: always check which revision you target. Revision 2026-07-28 made the protocol **stateless** (no `initialize` handshake, no protocol-level sessions); revisions through 2025-11-25 used a connection session. SDKs handle negotiation, but you must know both eras for interviews and for older servers.

## Why a protocol

Without MCP, every host (IDE, chat app, agent framework) writes a custom integration for every tool (GitHub, Postgres, Slack): N x M adapters. With MCP, a tool author writes one **server**; any MCP-capable host can use it.

```mermaid
flowchart LR
    subgraph Host["Host application (IDE / chat app / agent)"]
        LLM["LLM + agent loop"]
        C1["MCP client 1"]
        C2["MCP client 2"]
        LLM --- C1
        LLM --- C2
    end
    C1 <-->|"stdio"| S1["Server: filesystem (local process)"]
    C2 <-->|"Streamable HTTP"| S2["Server: GitHub (remote service)"]
    S1 --> F[("Files")]
    S2 --> G["GitHub API"]
```
*Figure: a host runs one client per server; each server wraps a local resource or a remote API behind the same protocol.*

MCP **complements** [tool calling](/chapters/tool-calling): function calling is how the model asks for a call in a request; MCP is how tools are **discovered, described and transported** to the host so it can offer them to the model.

## The three server primitives

| Primitive | Controlled by | What it is | Example |
|-----------|---------------|------------|---------|
| **Tools** | The model | Functions with JSON-Schema inputs that may have side effects | `create_issue`, `run_query` |
| **Resources** | The application/user | Read-only data addressed by URI, often templated | `file:///repo/README.md`, `db://orders/{id}` |
| **Prompts** | The user | Reusable message templates, like slash commands | `/review_code` |

Servers list them (`tools/list`, `resources/list`, `prompts/list`) and clients invoke them (`tools/call`, `resources/read`, `prompts/get`). Tool definitions include `name`, `description`, `inputSchema` and optional **annotations** (hints such as read-only or destructive). **Annotations are hints, not security**: a client must not trust them from an untrusted server.

Other features in the spec: progress notifications, cancellation, pagination, logging, completion (argument autocomplete), subscriptions to list/resource changes, and extensions such as **Tasks** (long-running async operations).

## Messages: JSON-RPC

Everything is JSON-RPC 2.0: requests with an `id` get responses; notifications have no `id`. A tool call on the 2026-07-28 Streamable HTTP binding looks like this (every request carries its own protocol version and client info in `_meta`; headers mirror the method and tool name so gateways can route without parsing the body):

```http
POST /mcp HTTP/1.1
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: get_weather

{"jsonrpc":"2.0","id":1,"method":"tools/call",
 "params":{"name":"get_weather","arguments":{"location":"Seattle, WA"},
 "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",
          "io.modelcontextprotocol/clientInfo":{"name":"ExampleClient","version":"1.0.0"},
          "io.modelcontextprotocol/clientCapabilities":{}}}}
```

The reply is either one JSON object or an **SSE stream** scoped to that request (progress notifications, then the final result).

## Transports

```mermaid
flowchart TD
    A{"Where does the server run?"} -->|"Same machine, launched by the client"| B["stdio: newline-delimited JSON-RPC on stdin/stdout"]
    A -->|"Remote / multi-user / shared"| C["Streamable HTTP: POST to one endpoint, JSON or SSE reply"]
    C --> D["Auth: OAuth 2.1 bearer tokens"]
    B --> E["Auth: credentials from env, no OAuth"]
```
*Figure: pick stdio for local single-user tools and Streamable HTTP for anything shared or remote.*

- **stdio**: client spawns the server process and exchanges newline-delimited JSON over stdin/stdout. **Never write logs to stdout** (it corrupts the protocol); use stderr.
- **Streamable HTTP**: one MCP endpoint (for example `https://example.com/mcp`) accepting POST. Servers **must validate the `Origin` header** (DNS-rebinding defense) and should bind to localhost when run locally. Because requests are self-contained, any instance behind a load balancer can serve any request.
- **HTTP+SSE (2024-11-05)**: deprecated; do not use for new work.

## How the protocol evolved (know both eras)

| Revision | Notable behavior |
|----------|-----------------|
| 2024-11-05 | First release: stdio and HTTP+SSE, `initialize` handshake |
| 2025-03-26 | Streamable HTTP introduced, optional `Mcp-Session-Id` sessions |
| 2025-06-18 / 2025-11-25 | OAuth resource-server model, elicitation, structured tool output, experimental Tasks (2025-11-25) |
| **2026-07-28** | Stateless: per-request version/capabilities, no `initialize`, no sessions, no GET stream; server-to-client asks (sampling, elicitation, roots) become **multi round-trip requests** embedded in results; `subscriptions/listen` for change streams; Tasks as an extension |

Clients that must support older servers try the modern request first and fall back to `initialize` on a legacy-looking failure; the spec has a compatibility matrix. Details like these are exactly why you verify against [the current specification](https://modelcontextprotocol.io/specification/latest) instead of memory.

## Using MCP from Python (client)

The official Python SDK (`mcp` package; v2 documentation uses `MCPServer` and a high-level `Client`):

```python
import anyio
from mcp import Client

async def main() -> None:
    async with Client("http://localhost:8000/mcp") as client:       # Streamable HTTP URL
        print(client.server_capabilities.model_dump(exclude_none=True))
        result = await client.call_tool("add", {"a": 1, "b": 2})
        print(result.structured_content)                             # {'result': 3}

anyio.run(main)
```

For a local stdio server the same `Client` takes `StdioServerParameters(command="uv", args=["run", "server.py"], env={...})`; for tests you can pass the server object itself (`Client(mcp)`) for an in-memory connection. Verify exact imports against the SDK docs for your installed version (v1 code used `ClientSession` with `stdio_client` / `streamablehttp_client`).

## Real-world examples

- **IDE + filesystem + Git servers**: the coding agent reads repo files through a local stdio server.
- **Company data**: an internal MCP server wraps the data warehouse behind read-only tools, hosted on Streamable HTTP with OAuth so every employee's agent uses the same governed access.
- **SaaS vendors** publish official MCP servers (issue trackers, docs, payments) so any host can integrate without custom code.

## Trade-offs

- **Standardization vs overhead**: a direct SDK call in your own agent is simpler if you control both sides; MCP pays off when tools are shared across hosts and teams.
- **Many tools in context**: each connected server's tool list consumes tokens and confuses tool selection; load only what a task needs.
- **Stdio vs HTTP**: stdio is simplest and secure by locality; HTTP enables sharing, central auth and scaling, at the cost of OAuth and network hardening.
- **Spec churn**: the protocol is young; pin SDK versions and test across revisions.

## Common pitfalls

- Printing to stdout in a stdio server.
- Treating tool descriptions/annotations from a third-party server as trusted (they can carry prompt injection: see [MCP Security & Auth](/chapters/mcp-security-auth)).
- Exposing a local HTTP server on `0.0.0.0` without Origin validation and auth.
- Installing many servers and flooding the model with 200 tool definitions.
- Assuming sessions exist (or do not) without checking the negotiated revision.

## Interview questions

### Q: What problem does MCP solve and how is it different from function calling?
It standardizes how tools, data and prompts are exposed by servers to any host over JSON-RPC, removing N x M custom integrations. Function calling is the model-API mechanism for requesting a call; MCP defines discovery, schemas and transport so the host can obtain tools from many servers and present them to the model.

### Q: Explain hosts, clients and servers.
The host is the AI application. It creates one client per server connection. Servers are programs exposing tools, resources and prompts. Clients negotiate capabilities and relay calls.

### Q: Tools vs resources vs prompts?
Tools: model-controlled actions. Resources: application-controlled, read-only context by URI. Prompts: user-controlled templates. The control boundary matters for consent and safety.

### Q: stdio vs Streamable HTTP?
stdio: local subprocess, no network auth, one client. Streamable HTTP: a remote endpoint with POST requests, JSON or SSE replies, OAuth-based auth, load-balanceable. SSE-only transport is deprecated.

### Q: What changed in the latest spec revision?
Statelessness: each request carries protocol version and capabilities, no initialize handshake or sessions, no standalone GET stream, and server-initiated asks are embedded in results (multi round-trip requests). Older revisions used sessions.

## Further reading

- MCP specification: https://modelcontextprotocol.io/specification/latest
- Python SDK docs: https://py.sdk.modelcontextprotocol.io/
- Related chapters: [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), [Building an MCP Server in Python](/chapters/building-mcp-server-python), [MCP Security & Auth](/chapters/mcp-security-auth), [Function / Tool Calling](/chapters/tool-calling).

## Hands-on practice

Inspect MCP traffic yourself so the protocol stops being abstract.

### Setup

Python 3.11+, `uv init mcp-lab && cd mcp-lab && uv add "mcp[cli]"`, and Node.js with `npx` (the MCP Inspector is a Node app). Use the 10-line server from [Building an MCP Server in Python](/chapters/building-mcp-server-python) or any example server.

### Steps

1. Run `uv run mcp dev server.py` and open the Inspector; list tools, call one with valid and invalid arguments.
2. Run the server over Streamable HTTP (`uv run mcp run server.py --transport streamable-http`).
3. With `curl`, POST a `tools/list` request to `http://localhost:8000/mcp` with the headers shown above (adapt to the revision your SDK reports) and read the JSON or SSE reply.
4. Send the request with a bogus `Origin` header and note the behaviour.
5. Write a 15-line `Client` script that lists tools and calls one.

### Done when

- [ ] You listed tools and called one in the Inspector.
- [ ] You saw a raw JSON-RPC request and response from `curl`.
- [ ] You can explain which transport you used and why.
- [ ] You wrote down which protocol revision your SDK negotiated.

### Stretch

Put a tiny logging proxy in front of the server and compare stdio vs HTTP message traces.
