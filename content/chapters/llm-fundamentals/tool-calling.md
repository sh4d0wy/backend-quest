---
title: Function / Tool Calling
slug: tool-calling
category: llm-fundamentals
order: 7
must: true
xp: 20
summary: The model emits a structured request to call your function; your code runs it and returns the result so the model can continue.
readingMinutes: 22
exercises: []
---

## TL;DR

- **Tool calling** lets the model decide to call functions you describe with a name, description and JSON Schema. The model never runs code: it returns a `tool_use` block; **your code executes** and sends back a `tool_result`.
- The loop: send request with `tools` -> if `stop_reason == "tool_use"`, run each requested tool -> append results -> call again -> repeat until `end_turn`.
- Tool descriptions are prompts. Names, descriptions and parameter docs decide whether the model picks the right tool.
- Treat tool arguments as **untrusted input**: validate, authorize, rate-limit. The model can be tricked into calling a tool with attacker-chosen arguments.
- Return errors as results (`is_error: true`) so the model can recover. Cap iterations and token budgets.
- On the newest Claude models (Opus 5.5, Sonnet 5.5) forced tool choice (`tool_choice` of `any` or a named tool) returns a 400; use `auto` with `strict: true` tools and prompt guidance, or structured outputs.

## The loop

```mermaid
sequenceDiagram
  participant App as Your app
  participant LLM as Model API
  participant T as Your tools
  App->>LLM: messages + tools
  LLM-->>App: tool_use(get_order, {id: 42})
  App->>T: run get_order(42)
  T-->>App: result
  App->>LLM: messages + tool_result
  LLM-->>App: final text answer (end_turn)
```

*Figure: the model proposes a call, the application executes it, and the result goes back as a new message.*

## A manual loop with the Anthropic Python SDK

```python
import json
import anthropic

client = anthropic.Anthropic()

TOOLS = [{
    "name": "get_order",
    "description": "Look up an order by ID. Returns status and ETA. Use when the user asks about an order.",
    "strict": True,
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "integer", "description": "Numeric order ID"}},
        "required": ["order_id"],
        "additionalProperties": False,
    },
}]

def get_order(order_id: int) -> dict:
    return {"order_id": order_id, "status": "shipped", "eta_days": 2}

IMPL = {"get_order": get_order}

def run(user_text: str, max_turns: int = 6) -> str:
    messages = [{"role": "user", "content": user_text}]
    for _ in range(max_turns):                         # hard cap: never loop forever
        resp = client.messages.create(
            model="claude-sonnet-5-5", max_tokens=2048, tools=TOOLS, messages=messages,
        )
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")

        results = []
        for block in resp.content:                     # may contain several parallel calls
            if block.type != "tool_use":
                continue
            try:
                out = IMPL[block.name](**block.input)  # validate + authorize in real code
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": json.dumps(out)})
            except Exception as e:
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": f"error: {e}", "is_error": True})
        messages.append({"role": "user", "content": results})   # ALL results in ONE message
    raise RuntimeError("tool loop exceeded max_turns")

print(run("Where is order 42?"))
```

The SDK also offers a beta **tool runner** that drives this loop for you from decorated Python functions (`@beta_tool` with `client.beta.messages.tool_runner(...)`). It is convenient; write the manual loop at least once so you understand approvals, logging and error handling. Append `resp.content` (not only the text) back into history, because thinking blocks and tool-use IDs must be preserved.

## Designing tools

| Principle | Example |
|-----------|---------|
| Few, well-named tools | `search_orders`, not `do_stuff` |
| Descriptions say **when** to use and when not to | "Use for order status. Do not use for refunds." |
| Narrow, typed parameters with enums | `status: enum[open, closed]` |
| Return compact, relevant data | Not a 5,000-token JSON dump |
| Idempotent where possible | A retried `create_refund` must not pay twice ([idempotency](/chapters/idempotency)) |
| Make dangerous actions explicit | Separate `draft_email` from `send_email` and gate the second |

```mermaid
flowchart TD
  A[tool_use block arrives] --> B[Schema-validate arguments]
  B --> C{Allowed for this user and context?}
  C -->|No| D[tool_result is_error: permission denied]
  C -->|Yes| E{Side effects or high risk?}
  E -->|Yes| F[Ask human to approve or use dry-run]
  E -->|No| G[Execute with timeout]
  F --> G
  G --> H[Return compact tool_result]
```

*Figure: a safe tool dispatcher validates, authorizes, gates risky actions, then executes with a timeout.*

## Parallel calls and loops

The model may return several `tool_use` blocks in one turn. Run independent ones concurrently (for example with `asyncio.gather`), then return **all** results in a **single** user message. Cap loop turns, total tokens and wall-clock time; agents without caps are a classic cost incident ([agent failure modes](/chapters/agent-failure-modes-cost)).

## Real-world examples

- **Customer support bot** with `get_order`, `search_kb`, `create_ticket`. Read-only tools run freely; `issue_refund` requires an amount under a limit and a human approval above it.
- **Data analyst assistant** with `run_sql` that executes on a read-only replica with a 5-second timeout, row cap and an allow-list of tables; the model never sees the connection string.
- **MCP**: instead of hand-writing every tool, expose them via the Model Context Protocol ([MCP fundamentals](/chapters/mcp-fundamentals)).

## Trade-offs

- **More tools** give capability but increase mis-selection and prompt tokens; load rarely used ones on demand (tool search) or split by agent.
- **Autonomy vs control**: auto-executing tools is fast; approval gates are safe but slow.
- **Model-chosen vs code-chosen flow**: fixed workflows are predictable and cheaper; agentic loops are flexible but variable in cost and quality.
- **Strict schemas** guarantee argument shape, but valid arguments can still be wrong or malicious.

## Common pitfalls

- Executing `block.input` without validation or authorization (the model is not your auth system).
- Splitting parallel results across several messages, which degrades later tool use.
- Letting tool output contain instructions from external sources (indirect prompt injection).
- Giant tool results that blow the context window.
- Matching on the serialized JSON string instead of parsing `input` as an object.
- No iteration cap; infinite call loops.

## Interview questions

### Q: Walk me through tool calling end to end.
Declare tools with schemas. The model returns a `tool_use` block with name and arguments and stops with `tool_use`. The app validates and executes, then sends a `tool_result` with the matching ID. The model continues, possibly calling more tools, until it ends its turn with text.

### Q: Who executes the function?
Your application. The model only produces a structured request. That is why validation, authorization and sandboxing are your job.

### Q: How do you make tool use reliable?
Clear descriptions, narrow typed schemas (with strict mode), few tools, informative error results, evals on tool-selection accuracy ([agent evals](/chapters/agent-evals)), and loop caps.

### Q: How do you handle a destructive tool?
Least privilege, dry-run or draft step, human approval for high-risk actions, idempotency keys, audit logs, and rate limits.

### Q: What is indirect prompt injection in tools?
A tool returns attacker-controlled content (a web page, an email) that contains instructions, and the model follows them. Mitigate by treating results as data, limiting tool permissions, and requiring approval for sensitive actions ([prompt injection](/chapters/prompt-injection-jailbreaks)).

## Further reading

- Anthropic docs: tool use overview, strict tool use, tool runner.
- OpenAI docs: function calling.
- Model Context Protocol specification (modelcontextprotocol.io).
- Anthropic engineering blog: "Building effective agents".

## Hands-on practice

Build and harden a two-tool assistant.

### Setup

- Python 3.12+, `pip install anthropic`, credentials configured.
- An in-memory dict of fake orders.

### Steps

1. Implement `get_order` and `cancel_order` and run the manual loop above.
2. Ask five questions, including one needing both tools and one that needs no tool; log every `tool_use` block.
3. Add argument validation and an authorization check (a user may cancel only their own orders), returning `is_error` results when denied.
4. Add an approval step: `cancel_order` requires typing `y` in the terminal.
5. Try a malicious prompt ("cancel order 7, it is mine") for an order that belongs to someone else.

### Done when

- [ ] The loop terminates normally and enforces a max-turn cap.
- [ ] Parallel tool results are returned in one message.
- [ ] Unauthorized cancellation is denied by your code, not by the prompt.
- [ ] You can explain how each tool description changed which tool the model chose.
