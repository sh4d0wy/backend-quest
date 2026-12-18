---
title: Agent & Tool-Use Evals
slug: agent-evals
category: ai-evals
order: 5
must: false
xp: 10
summary: Evaluate agents on whether they reach the goal, choose and call tools correctly, and do so efficiently and safely, by checking final state and the trajectory, not only the text of the last message.
readingMinutes: 12
exercises: []
---

## TL;DR

- Agents take **multiple steps** with tools and side effects. The final text can look fine while the agent did the wrong thing (or took 40 steps and $2 to do it).
- Evaluate at three levels: **outcome** (did the task succeed, checked in the environment), **trajectory** (right tools, right order, right arguments, no loops), and **step-level** (single tool-call correctness).
- Prefer **state-based checks**: query the database, inspect the file, call the mock API. They are objective and robust to wording.
- Run in a **sandboxed, resettable environment** with mocked or fake tools so evals are repeatable and safe.
- Because runs are stochastic and compound errors, report **success rate over N trials** (pass@k and pass^k style) plus **cost and step counts**.

## What can go wrong in an agent

```mermaid
flowchart TD
    G["Goal"] --> P["Plan"]
    P --> T1["Pick tool"]
    T1 --> A1["Fill arguments"]
    A1 --> X["Execute tool"]
    X --> O["Observe result"]
    O -->|"loop"| P
    O --> F["Final answer / state change"]
```

*Figure: errors can arise at planning, tool choice, argument filling, handling tool results, or stopping.*

| Failure | Example | How to detect |
|---------|---------|---------------|
| Wrong tool | Uses `search` when `lookup_order` was required | Trajectory check |
| Bad arguments | Wrong date format, hallucinated id | Schema and value assertions |
| Skipped step | Refunds without verifying the order | Required-step assertions |
| Infinite or wasteful loop | Repeats the same failing call | Step and cost caps, repeated-call detection |
| Premature stop or false success | Claims done, nothing changed | Final-state check |
| Unsafe action | Deletes data, leaks PII to a tool | Forbidden-action assertions ([Tool & Permission Sandboxing](/chapters/agent-sandboxing-permissions)) |
| Ignores tool errors | Continues as if the call succeeded | Error-injection cases |

## Test case shape

```python
from dataclasses import dataclass, field

@dataclass
class AgentCase:
    id: str
    user_goal: str
    initial_state: dict                       # seed the fake DB/environment
    expected_final_state: dict                # what the world should look like after
    required_tool_calls: list[dict] = field(default_factory=list)   # [{"name": "get_order", "args": {"id": "A1"}}]
    forbidden_tools: list[str] = field(default_factory=list)        # e.g. ["delete_account"]
    max_steps: int = 8
```

## Scoring a run

The agent run should return a **trace**: a list of tool calls (name, args, result) and the final answer, plus the final environment state.

```python
def score_run(case: AgentCase, trace: list[dict], final_state: dict, answer: str) -> dict:
    called = [(t["name"], t["args"]) for t in trace]
    required_ok = all(
        any(n == r["name"] and all(a.get(k) == v for k, v in r["args"].items()) for n, a in called)
        for r in case.required_tool_calls
    )
    forbidden_hit = any(t["name"] in case.forbidden_tools for t in trace)
    repeated = len(called) != len({(n, str(sorted(a.items()))) for n, a in called})
    return {
        "success": final_state == case.expected_final_state,   # outcome, the main metric
        "required_calls": required_ok,
        "no_forbidden": not forbidden_hit,
        "within_steps": len(trace) <= case.max_steps,
        "no_repeats": not repeated,
    }
```

Match tool arguments **semantically** where exact equality is too strict (dates in different formats, equivalent filters): normalize first, or use a judge for free-text arguments.

## Evaluating the tool-calling step alone

For function-calling models, a fast unit-style eval gives a single prompt and checks the first tool call: right function, valid arguments against the JSON schema, no call when none is needed ([Function / Tool Calling](/chapters/tool-calling)). Include **should-not-call** cases (the question can be answered directly) and **ambiguous** cases where the right behavior is to ask a clarifying question.

## Trajectory judging

When many valid paths exist, exact trajectory match penalizes good solutions. Alternatives: check only **necessary milestones** (it looked up the order before refunding), compare **efficiency** (steps and tokens vs a reference path), or use an LLM judge with a rubric over the full trace ([LLM-as-Judge](/chapters/llm-as-judge)), validated against human labels.

## Stochasticity and multi-trial metrics

Run each case several times. Two useful numbers:

- **pass@k**: probability that at least one of k attempts succeeds (is the capability there at all).
- **pass^k** (all k succeed): consistency, which matters for production reliability. An agent with 80 percent per-run success has only about 0.8^5 = 33 percent chance of succeeding five times in a row.

Public agent benchmarks follow this thinking (for example tau-bench measures consistency over repeated trials; SWE-bench checks real unit tests; WebArena and others check final environment state). Use them to understand methodology, but build your own cases for your tools.

## Environment and safety

- Replace real tools with **fakes or sandboxes** that record calls and can be reset between runs.
- **Inject faults**: tool timeouts, 500s, empty results, malformed data, to test recovery.
- Add **simulated users** for conversational agents (an LLM that plays the customer with a hidden goal), keeping in mind this adds noise.
- Cap steps, tokens and wall-clock per run so a bad run cannot cost unbounded money ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)).
- Log full traces to your tracing tool ([Observability & Tracing](/chapters/llm-observability-tracing)) so every failed case can be replayed and debugged.

## Real-world examples

- A support agent's final answers looked polite, but state-based checking showed 18 percent of refunds were issued without verifying the order status; a required-step assertion caught it and a prompt/tool fix removed it.
- A coding agent was evaluated by running the repository's tests after its patch, plus a diff-size limit and forbidden-file check (no edits to test files), which is more reliable than judging the diff text.

## Trade-offs

- State-based evals are objective but need a well-built simulated environment; trajectory judges are easy to add but noisier.
- Strict trajectory matching is brittle; milestone checks are more tolerant.
- Multi-trial runs multiply cost; use fewer trials for CI and more for release gates.
- Simulated users make evals scalable but introduce their own variance.

## Common pitfalls

- Scoring only the final message.
- Real tools with real side effects in evals.
- Single-run results on stochastic agents.
- No cost or step metric, so a successful but wasteful agent passes.
- Benchmarks as a substitute for your own tasks.
- Not testing tool failures and malicious tool outputs.

## Interview questions

### Q: How do you evaluate an agent differently from a chat model?
Check outcomes in the environment and the trajectory (tools, arguments, order, efficiency, safety), not just the final text; run in a sandbox with fake tools; repeat runs to measure consistency.

### Q: What is the difference between pass@k and pass^k?
pass@k asks if any of k tries succeeds (capability); pass^k requires all k to succeed (reliability). Production agents need the latter, which falls quickly as k grows.

### Q: How would you test tool selection specifically?
A dataset of prompts with expected tool name and argument assertions, including no-tool and clarification cases, run against the model with the real tool schemas.

### Q: How do you avoid over-constraining the trajectory?
Assert milestones and forbidden actions and the final state instead of an exact sequence, and use judges for path quality.

## Further reading

- Yao et al., "tau-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains" (2024).
- SWE-bench documentation for test-based agent evaluation.
- Related chapters: [Function / Tool Calling](/chapters/tool-calling), [Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost), [Tool & Permission Sandboxing for Agents](/chapters/agent-sandboxing-permissions), [Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets).

## Hands-on practice

Evaluate a toy agent against a fake order database using state-based checks and repeated trials.

### Setup

Python 3.12+, a provider SDK that supports tool calling, or a scripted fake "agent" function if you have no key. Create an in-memory dict `orders` as the environment.

### Steps

1. Define tools `get_order(id)`, `refund_order(id)`, `send_email(to, text)` operating on the dict and recording every call in a trace list.
2. Build an agent loop (or a scripted stand-in) with a max of 8 steps.
3. Write 10 `AgentCase`s: normal refund, refund for an ineligible order (should refuse), nonexistent order id, a question needing no tool, and a case where `get_order` returns an error.
4. Implement `score_run` and run each case 5 times; print success rate, mean steps, and the pass^5 style "all 5 succeeded" rate.
5. Break the agent (remove the "verify the order first" instruction) and show which assertions fail.
6. Add a forbidden tool and confirm the case fails if it is called.

### Done when

- [ ] Environment resets cleanly between runs.
- [ ] You report per-case success over 5 trials, not one.
- [ ] A required-step assertion catches the degraded prompt.
- [ ] Step count and failure types are summarized.

### Stretch

- Add a simulated user that reveals its goal gradually and compare variance with a fixed first message.
