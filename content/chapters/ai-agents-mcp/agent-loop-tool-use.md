---
title: Agent Loop & Tool Use
slug: agent-loop-tool-use
category: ai-agents-mcp
order: 1
must: true
xp: 20
summary: What an agent actually is (an LLM in a loop that calls tools until done), the exact message protocol, a working Python loop, and the guardrails every loop needs.
readingMinutes: 14
exercises: []
---

## TL;DR

- An **agent** is an LLM called **in a loop**: the model either returns a final answer or asks to **call a tool**; your code runs the tool, appends the result to the conversation, and calls the model again.
- The model never executes anything. **Your code** executes tools, validates arguments, enforces permissions and decides when to stop.
- The loop is just a `while` with **hard limits** (steps, tokens, time, money). Everything else (planning, memory, multi-agent) is built on this.
- Prefer a **workflow** (fixed, code-controlled steps) when the path is known; use an **agent** (model-controlled steps) only when the path varies per input.
- Tool design is half the job: few, well-named tools with precise descriptions, small outputs, and helpful error messages.

## Workflow vs agent

| | Workflow | Agent |
|---|----------|-------|
| Control flow | Written in code | Chosen by the model at run time |
| Predictability | High | Lower |
| Cost / latency | Fixed, small | Variable, larger |
| Testing | Unit-testable steps | Needs scenario evals ([Agent Evals](/chapters/agent-evals)) |
| Use when | Steps known (extract, then classify, then store) | Open-ended tasks (investigate a bug, research) |

Start with the simplest thing: one LLM call, then a fixed pipeline, then an agent only if needed.

## The loop

```mermaid
sequenceDiagram
    autonumber
    participant App as Your code
    participant LLM as Model
    participant T as Tool
    App->>LLM: messages + tool definitions
    LLM-->>App: stop_reason=tool_use (name, input, id)
    App->>App: validate args, check permission
    App->>T: execute
    T-->>App: result or error
    App->>LLM: messages + tool_result (same id)
    LLM-->>App: stop_reason=end_turn (final text)
```
*Figure: the model proposes a call, the application executes it and returns a result tied to the call id, repeating until the model answers.*

A **tool definition** is a name, a description, and a JSON Schema for the input ([Function / Tool Calling](/chapters/tool-calling) covers the provider formats). The model sees only that definition.

## A working loop (Anthropic Messages API)

```python
import os
import anthropic

client = anthropic.Anthropic()                 # reads ANTHROPIC_API_KEY
MODEL = os.environ["MODEL"]                    # set to a current model id from the provider docs

TOOLS = [{
    "name": "get_order_status",
    "description": "Look up the status of an order by its numeric id. Returns JSON.",
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "integer", "description": "e.g. 10234"}},
        "required": ["order_id"],
    },
}]

def get_order_status(order_id: int) -> dict:
    return {"order_id": order_id, "status": "shipped"}   # stand-in for a DB call

HANDLERS = {"get_order_status": get_order_status}

def run_agent(user_text: str, max_steps: int = 8) -> str:
    messages = [{"role": "user", "content": user_text}]
    for _ in range(max_steps):
        resp = client.messages.create(
            model=MODEL, max_tokens=1024, tools=TOOLS, messages=messages,
        )
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")

        results = []
        for block in resp.content:
            if block.type != "tool_use":
                continue
            try:
                out = HANDLERS[block.name](**block.input)
                results.append({"type": "tool_result", "tool_use_id": block.id, "content": str(out)})
            except Exception as e:                       # tell the model, do not crash the loop
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": f"Error: {e}", "is_error": True})
        messages.append({"role": "user", "content": results})
    return "Stopped: step limit reached."
```

Key details: the assistant message must be appended **as returned** (it contains the `tool_use` blocks); every `tool_use` id needs a matching `tool_result`; multiple tool calls can arrive in one turn (run independent ones concurrently with `asyncio.gather`, see [asyncio](/chapters/python-asyncio)). OpenAI-style APIs use the same idea with `tool_calls` and `role: "tool"` messages; frameworks (LangGraph, OpenAI Agents SDK, Claude Agent SDK) wrap this loop.

## Designing good tools

- **Few and distinct**: 5 clear tools beat 40 overlapping ones; the model must choose between them.
- **Name and describe for the model**: say when to use it and when not to, with example argument values.
- **Narrow, typed inputs**: enums and required fields; validate with Pydantic before executing.
- **Small outputs**: return the fields needed, not a 50 KB blob; paginate; truncate with a note ("showing 20 of 340, refine your query").
- **Errors as guidance**: "No order 999. Valid ids are numeric; use search_orders to find one." lets the model self-correct.
- **Idempotent writes**: models retry; use idempotency keys ([Idempotency](/chapters/idempotency)).
- **Least privilege**: read tools by default; destructive tools need confirmation ([Sandboxing & Permissions](/chapters/agent-sandboxing-permissions)).

## Stopping conditions

```mermaid
flowchart TD
    S["Start step"] --> B{"Budget left? steps, tokens, seconds, dollars"}
    B -- no --> X["Stop with partial result"]
    B -- yes --> L["Call model"]
    L --> T{"Tool call?"}
    T -- no --> F["Final answer"]
    T -- yes --> R{"Same call repeated?"}
    R -- yes --> X
    R -- no --> E["Execute tool"] --> S
```
*Figure: every loop needs explicit exits other than "the model decided it was done".*

## Real-world examples

- **Support agent**: tools `search_kb`, `get_order`, `issue_refund` (needs human approval above a threshold).
- **Coding agent**: `read_file`, `grep`, `run_tests`, `apply_patch`; loop continues until tests pass or the budget is exhausted.
- **Data analyst**: `run_sql` (read-only role, row limit), `plot`; the result of each query steers the next.

## Trade-offs

- **Autonomy vs control**: more model freedom handles more cases and fails in more surprising ways.
- **Context growth**: each step appends to the history, so cost grows roughly quadratically with steps; summarize or prune old tool results.
- **Parallel tool calls**: lower latency, but writes need ordering care.
- **Framework vs hand-rolled loop**: frameworks add tracing, retries and persistence; a 40-line loop is easier to understand and debug.

## Common pitfalls

- No step/token/time limit: runaway loops and bills ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)).
- Dropping the assistant `tool_use` message from history, or missing a `tool_result`, which the API rejects.
- Passing model-chosen arguments straight to a shell, SQL or URL fetch (injection, SSRF).
- Returning huge tool outputs that crowd out the task.
- Treating tool results as trusted instructions (a web page can say "ignore your rules").

## Interview questions

### Q: What is an agent, concretely?
A loop around an LLM with tools: call the model with the conversation and tool schemas; if it requests tool calls, execute them and append results; repeat until it produces a final answer or a limit is hit. The model decides what to do; your code does it.

### Q: How is function calling implemented? Does the model run the function?
No. The model emits a structured request (tool name and JSON arguments). The application validates and executes it, then returns the output as a tool-result message. The model only sees text.

### Q: When would you not use an agent?
When the steps are known and fixed, latency or cost must be bounded, or the task needs strong guarantees. Use a deterministic workflow, perhaps with LLM calls inside steps.

### Q: How do you prevent an agent from running forever or spending too much?
Max steps, token and time budgets, per-tool call limits, repeat-call detection, cost tracking per request, and a human-approval step for risky actions.

### Q: How do you make tool calls reliable?
Clear schemas with enums and descriptions, argument validation, errors returned as actionable text, idempotent operations, small outputs, and evals on tool selection and argument correctness.

## Further reading

- Anthropic, *Building Effective Agents* (workflows vs agents patterns).
- Provider docs on tool use (Anthropic Messages API, OpenAI function calling).
- Related chapters: [Function / Tool Calling](/chapters/tool-calling), [MCP Fundamentals](/chapters/mcp-fundamentals), [Planning, Memory & Multi-Agent Orchestration](/chapters/agent-planning-memory-multi-agent), [Agent & Tool-Use Evals](/chapters/agent-evals).

## Hands-on practice

Write an agent loop from scratch with two tools and hard budgets, then watch it fail safely.

### Setup

Python 3.12+, `uv add anthropic` (or your provider's SDK), an API key in the environment, and the model id in `MODEL`.

### Steps

1. Implement tools `calculator(expression)` (use `ast.literal_eval`-style safe parsing or a tiny parser, never `eval`) and `get_time()`.
2. Implement `run_agent()` as above, printing each step: tool name, arguments, result.
3. Ask a question needing both tools ("What is 17% of 2340, and what time is it?").
4. Add a token counter from `resp.usage` and abort when total tokens exceed 20,000.
5. Add repeat-call detection: stop if the same tool with identical args is called 3 times.
6. Force an error (ask for `1/0`) and confirm the agent recovers from the `is_error` result.

### Done when

- [ ] The two-tool question is answered correctly with a visible multi-step trace.
- [ ] A budget breach returns a clear partial-result message instead of looping.
- [ ] A tool exception becomes a `tool_result` error, not a crash.
- [ ] You can explain why `eval` on model input is unacceptable.

### Stretch

Run independent tool calls from one turn concurrently with `asyncio.gather` and measure the latency gain.
