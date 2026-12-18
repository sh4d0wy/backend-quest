---
title: Agent Failure Modes & Cost Control
slug: agent-failure-modes-cost
category: ai-agents-mcp
order: 6
must: true
xp: 20
summary: How agents fail (loops, wrong tools, bad args, context bloat, compounding errors, runaway spend) and the budgets, limits, caches, model routing and observability that keep them safe and affordable.
readingMinutes: 13
exercises: []
---

## TL;DR

- Agents fail in **new ways** because the model controls the flow: infinite or repeated loops, wrong tool, malformed arguments, lost context, **compounding errors** (95% per step is only ~60% over 10 steps), hallucinated success, and **runaway cost**.
- Cost grows **superlinearly with steps**: every call re-sends the whole history, so tokens per run scale roughly with steps squared unless you prune.
- Defense is **layered budgets**: max steps, max tokens, wall-clock timeout, max dollars, per-tool call caps, repeat detection, plus circuit breakers and human approval for risky actions.
- Reduce cost by **routing models** (cheap for easy steps), **prompt caching**, **trimming tool outputs**, **summarizing history**, and **not using an agent** where a workflow works.
- **Observe everything**: trace each step (prompt, tool call, latency, tokens, cost) and alert on anomalies.

## Failure catalog

```mermaid
flowchart TD
    A["Agent failure"] --> B["Control flow"]
    A --> C["Tool use"]
    A --> D["Context"]
    A --> E["Reliability"]
    A --> F["Economics"]
    B --> B1["Infinite / oscillating loop"]
    B --> B2["Gives up early or never stops"]
    C --> C1["Wrong tool chosen"]
    C --> C2["Invalid or dangerous arguments"]
    C --> C3["Ignores tool error and continues"]
    D --> D1["Context overflow / lost instructions"]
    D --> D2["Stale or poisoned memory"]
    E --> E1["Compounding errors over many steps"]
    E --> E2["Claims success without verifying"]
    E --> E3["Non-determinism: flaky evals"]
    F --> F1["Token blow-up from long history"]
    F --> F2["Retry storms against paid APIs"]
```
*Figure: agent failures group into flow, tool, context, reliability and cost problems.*

| Failure | Typical cause | Mitigation |
|---------|---------------|-----------|
| Repeats the same call | Tool result unhelpful, model stuck | Detect identical (tool, args); inject "this already failed, try another approach"; stop after N |
| Wrong tool | Overlapping or vague tool descriptions | Fewer, clearer tools; examples; tool-selection evals |
| Bad arguments | Loose schema | Enums, ranges, Pydantic validation, errors that explain the fix |
| Never finishes | No termination criteria | Explicit "done" criteria in prompt; step cap |
| Says "done" when not | No verification | Verification step (run tests, re-query state), judge the outcome not the claim |
| Context overflow | Big tool outputs | Truncate/paginate, store large results and pass references, summarize |
| Cascading side effects | Non-idempotent writes retried | Idempotency keys, dry-run mode, approvals ([Idempotency](/chapters/idempotency)) |
| Prompt injection via tool result | Untrusted content in context | Delimit, least privilege, confirmation ([Prompt Injection](/chapters/prompt-injection-jailbreaks)) |
| Cost spike | Loop + long history + big model | Budgets, caching, model routing, alerts |

## Budgets in code

```python
import time
from dataclasses import dataclass, field

@dataclass
class Budget:
    max_steps: int = 10
    max_tokens: int = 60_000
    max_seconds: float = 120.0
    max_usd: float = 0.50
    max_calls_per_tool: int = 5
    started: float = field(default_factory=time.monotonic)
    steps: int = 0
    tokens: int = 0
    usd: float = 0.0
    tool_calls: dict[str, int] = field(default_factory=dict)
    seen: dict[tuple[str, str], int] = field(default_factory=dict)

    def charge(self, input_tokens: int, output_tokens: int, usd_per_mtok_in: float, usd_per_mtok_out: float) -> None:
        self.steps += 1
        self.tokens += input_tokens + output_tokens
        self.usd += input_tokens / 1e6 * usd_per_mtok_in + output_tokens / 1e6 * usd_per_mtok_out

    def check_tool(self, name: str, args_json: str) -> str | None:
        """Return a reason to refuse this tool call, or None to allow it."""
        self.tool_calls[name] = self.tool_calls.get(name, 0) + 1
        key = (name, args_json)
        self.seen[key] = self.seen.get(key, 0) + 1
        if self.tool_calls[name] > self.max_calls_per_tool:
            return f"tool {name} call limit reached"
        if self.seen[key] >= 3:
            return "identical call repeated 3 times"
        return None

    def exhausted(self) -> str | None:
        if self.steps >= self.max_steps: return "max steps"
        if self.tokens >= self.max_tokens: return "max tokens"
        if self.usd >= self.max_usd: return "max cost"
        if time.monotonic() - self.started >= self.max_seconds: return "timeout"
        return None
```

In the loop: `if (why := budget.exhausted()): return partial_result(why)`; before executing a tool, `if (why := budget.check_tool(...)): return tool_result(is_error=True, content=why)`. Take per-token prices from your provider's current price page, never hard-code from memory. Pair per-run budgets with **per-user/per-tenant daily caps** at the [gateway](/chapters/llm-cost-keys-tenancy).

## Why cost explodes

```mermaid
flowchart LR
    S1["Step 1: send 2k tokens"] --> S2["Step 2: send 2k + 1k"] --> S3["Step 3: send 3k + 1k"] --> S10["Step 10: send ~12k"]
```
*Figure: each step resends all earlier context, so total input tokens grow roughly with the square of the step count.*

Levers, in order of impact:

1. **Do less**: fewer steps through better tools (one `search_and_summarize` instead of five calls), clearer prompts, a workflow for the known path.
2. **Prompt caching**: the stable prefix (system prompt, tool definitions, earlier turns) is billed at a fraction on cache hits ([Prompt Caching & Batching](/chapters/prompt-caching-batching)). Keep the prefix byte-stable; append only.
3. **Trim context**: truncate tool outputs, drop old results, summarize.
4. **Model routing**: small model for routing/extraction/simple steps, large model for hard reasoning ([Provider Routing](/chapters/provider-routing-fallbacks)).
5. **Cache deterministic tool results** and use [semantic caching](/chapters/semantic-caching) where safe.
6. **Batch** offline work at discounted batch rates.

## Reliability math and verification

If each step succeeds with probability p, a task of n sequential steps succeeds with p^n: 0.95^10 is about 0.60. So: **shorten chains**, add **checkpoints and verification** (run the unit tests, re-read the record you just wrote), prefer **deterministic code** for deterministic steps, and use **retries with feedback** rather than blind retries.

Evaluate agents on **scenarios**, not single prompts: success rate, steps, cost and tool-error rate across many runs, since behavior is stochastic ([Agent & Tool-Use Evals](/chapters/agent-evals)).

## Observability

Trace each run as a tree: run, model call spans (prompt hash, tokens, latency, cost), tool spans (name, args redacted, result status). Alert on: cost per run p95, steps per run, tool error rate, budget-exhaustion rate, repeated-call detections. Tools: OpenTelemetry, Langfuse and similar ([Observability & Tracing](/chapters/llm-observability-tracing)).

## Real-world examples

- A support agent looped between `search_kb` and `search_tickets` on an unanswerable question, burning a hundred calls per conversation. Fix: repeat detection, per-tool cap, and an "I can't find this, escalating" exit.
- A coding agent re-sent a 40k-token file listing every step. Fix: cache the prefix, return paths only, read files on demand.
- A nightly batch agent retried a failing paid API without backoff, causing a large bill. Fix: global rate limit and daily dollar cap.

## Trade-offs

- **Tight budgets** prevent disasters and cut off legitimate hard tasks; make limits configurable per task type and return partial progress.
- **Verification** improves reliability and adds cost and latency.
- **Small models** are cheap and sometimes make the tool-use mistakes large models avoid; measure per step type.
- **Human approval** is the safest control, and slows everything; reserve it for irreversible actions.

## Common pitfalls

- Relying on the model to stop itself.
- Budgets only per request, with no per-user or per-day cap.
- Counting only output tokens (input dominates in long loops).
- Retrying tool errors identically.
- Logging nothing, then guessing at why the bill doubled.
- Giving agents write access first and read access later.

## Interview questions

### Q: What are the main ways agents fail in production?
Loops and repetition, wrong tool or bad arguments, context overflow, compounding errors over many steps, false claims of success, prompt injection through tool results, and cost blow-ups. Controls: budgets, validation, verification, least privilege, tracing.

### Q: How do you keep an agent's cost under control?
Hard caps on steps, tokens, time and dollars per run; per-user daily caps; prompt caching; trimming and summarizing context; routing easy steps to cheap models; fewer steps via better tools; alerts on cost anomalies.

### Q: Why does cost grow so fast with the number of steps?
Each model call includes the entire conversation so far, so input tokens per step grow with step number and total input grows roughly quadratically.

### Q: A 10-step agent is right 95% of the time per step. What is its end-to-end reliability?
About 0.95^10 = 60%. Improve by reducing steps, adding verification and recovery, and making deterministic steps code instead of model calls.

### Q: How do you detect and stop loops?
Track (tool, args) repeats, per-tool call counts, and progress signals; inject corrective feedback once, then stop with a partial result and escalate to a human.

## Further reading

- Anthropic, *Building Effective Agents*; your provider's pricing and prompt-caching docs.
- OpenTelemetry GenAI semantic conventions; Langfuse docs.
- Related chapters: [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), [Planning, Memory & Multi-Agent](/chapters/agent-planning-memory-multi-agent), [Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy), [Caching & Cost Optimisation](/chapters/llm-cost-optimisation).

## Hands-on practice

Make an agent fail on purpose, then contain it with budgets and measure the savings.

### Setup

Python 3.12+, the agent loop from [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), one tool that always returns "no results" (to induce loops), and a counter of tokens from `resp.usage`.

### Steps

1. Run the agent with no limits on a question the tool can never answer, with a hard process timeout of 60 s as a safety net; record steps and tokens.
2. Add the `Budget` class above; re-run and record how the run now ends and what it returns.
3. Add the "identical call repeated" check and an instruction in the tool result telling the model to stop and report; compare.
4. Compute estimated dollars with prices you read from your provider's pricing page; log a per-run cost line.
5. Make tool outputs large (5 KB) and show how tokens per step grow; fix with truncation plus a "refine your query" note.

### Done when

- [ ] You reproduced a loop and recorded its cost.
- [ ] Budgets end the run with a partial result and a reason.
- [ ] Repeat detection triggers before the step cap.
- [ ] You have a before/after token table for output truncation.

### Stretch

Add a per-user daily dollar cap stored in SQLite and refuse new runs when it is exceeded.
