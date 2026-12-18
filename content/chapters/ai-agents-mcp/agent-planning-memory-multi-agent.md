---
title: Planning, Memory & Multi-Agent Orchestration
slug: agent-planning-memory-multi-agent
category: ai-agents-mcp
order: 5
must: false
xp: 10
summary: "Patterns beyond the basic loop: planning (plan-and-execute, ReAct), short- and long-term memory, context management, orchestrator-worker and handoff multi-agent designs, durable state, and when not to use them."
readingMinutes: 13
exercises: []
---

## TL;DR

- **Planning**: let the model write a plan (list of steps) then execute and revise it (**plan-and-execute**), or interleave reasoning and acting step by step (**ReAct**). Plans help long tasks; they add calls and can go stale.
- **Memory** has layers: **working memory** (the current context window), **episodic/short-term** (conversation history, summarized), **long-term** (facts and preferences stored externally, retrieved when relevant, often via [vector search](/chapters/embeddings-similarity)).
- **Multi-agent** systems split work across specialized agents: **orchestrator-worker**, **handoff/routing**, **evaluator-optimizer**. They add parallelism and specialization but multiply cost, latency and failure modes.
- Treat agent runs as **workflows with state**: checkpoint after each step so a run can resume, be inspected, or wait for human approval.
- Default to **one agent with good tools**. Add structure only when evals show it helps.

## Planning patterns

```mermaid
flowchart TD
    subgraph ReAct["ReAct: think, act, observe"]
        T1["Thought"] --> A1["Action (tool)"] --> O1["Observation"] --> T1
    end
    subgraph PE["Plan-and-execute"]
        P["Planner: list of steps"] --> X["Executor runs step i"]
        X --> RP{"Plan still valid?"}
        RP -- no --> P
        RP -- yes, more steps --> X
        RP -- done --> F["Final answer"]
    end
```
*Figure: ReAct decides one step at a time; plan-and-execute writes the whole plan first and replans when reality diverges.*

- **ReAct** is what the basic [agent loop](/chapters/agent-loop-tool-use) already does; adapts to each result, but can wander.
- **Plan-and-execute**: a (maybe stronger) model plans, a cheaper model executes steps. Cheaper per step and easier to show to a user ("here is my plan"), but brittle if early assumptions fail, so allow replanning.
- **Reasoning models** (extended thinking) do much of this internally; you still need budgets and tool limits.
- Always **bound** the plan: max steps, max replans.

## Memory

| Layer | What | Typical implementation |
|-------|------|------------------------|
| Working | The prompt/context right now | Message list, trimmed |
| Short-term | This conversation/task | Full history until large, then summary + last N turns |
| Long-term semantic | Facts, preferences ("prefers metric units") | Store text + embedding, retrieve top-k per turn |
| Long-term episodic | Past runs and outcomes | Logs/summaries indexed for reuse |
| Procedural | How to do things | Prompts, skills, tool docs |

```python
from dataclasses import dataclass, field

@dataclass
class Memory:
    facts: list[tuple[str, list[float]]] = field(default_factory=list)   # (text, embedding)

    def remember(self, text: str, embed) -> None:
        self.facts.append((text, embed([text])[0]))

    def recall(self, query: str, embed, k: int = 3) -> list[str]:
        q = embed([query])[0]
        scored = sorted(self.facts, key=lambda f: -sum(a * b for a, b in zip(q, f[1])))
        return [t for t, _ in scored[:k]]

def compact(messages: list[dict], summarize, keep_last: int = 6) -> list[dict]:
    """Replace old turns with one summary message; keep the recent turns verbatim."""
    if len(messages) <= keep_last + 1:
        return messages
    old, recent = messages[:-keep_last], messages[-keep_last:]
    summary = summarize(old)
    return [{"role": "user", "content": f"Summary of earlier conversation:\n{summary}"}] + recent
```

Care points: decide **what is worth remembering** (do not store everything), allow users to **view and delete** memories, tag with user/tenant (privacy, [PII](/chapters/pii-data-privacy)), and expire stale entries. Memory writes are an **injection target**: a poisoned document can plant a "fact" that persists across sessions.

When compacting, keep a pointer to originals (a file, row id) so details can be re-fetched instead of lost. Large tool outputs should be written to storage and referenced by id, with only a summary left in context.

## Multi-agent patterns

```mermaid
flowchart LR
    subgraph OW["Orchestrator-worker"]
        O["Orchestrator"] --> W1["Worker: research"]
        O --> W2["Worker: code"]
        O --> W3["Worker: tests"]
        W1 --> O
        W2 --> O
        W3 --> O
    end
    subgraph HO["Handoff / routing"]
        R["Triage agent"] -->|"billing"| B["Billing agent"]
        R -->|"tech"| Tc["Tech agent"]
    end
    subgraph EO["Evaluator-optimizer"]
        G["Generator"] --> Ev["Evaluator"]
        Ev -->|"feedback"| G
    end
```
*Figure: three common topologies: a coordinator fanning out work, a router handing the conversation to a specialist, and a generate-critique loop.*

| Pattern | Good for | Risks |
|---------|----------|-------|
| Orchestrator-worker | Parallelizable subtasks (research many sources), isolating context per subtask | Cost, merging inconsistent results, orchestrator is a bottleneck |
| Handoff / routing | Distinct domains with different tools and prompts | Misrouting, context lost on handoff |
| Evaluator-optimizer | Quality-critical output (code, translations) | Loops, evaluator bias (see [LLM-as-Judge](/chapters/llm-as-judge)) |
| Parallel voting | Reliability on ambiguous judgments | N times the cost |

Why split at all? **Context isolation** (a worker's 50 tool calls do not pollute the main context; it returns a summary), **specialization** (smaller prompts and tool sets), and **parallelism**. Why not? Every boundary loses information, and coordination bugs are hard to debug. Multi-agent research systems have reported large gains on breadth-first research tasks and also several-fold token cost; verify the tradeoff on your task.

Communication tips: pass **explicit task descriptions with acceptance criteria**, return **structured results** ([structured outputs](/chapters/structured-outputs)), and let workers read shared state (a database, files) instead of relaying everything through messages.

## Durable execution and human-in-the-loop

Agent runs can take minutes and need approvals. Model the run as a **state machine with checkpoints** (frameworks such as LangGraph persist state per step; workflow engines like Temporal give durable execution). Benefits: resume after crash, pause for human approval, replay for debugging, and an audit trail. See [Background tasks & workers](/chapters/fastapi-background-tasks-workers).

## Real-world examples

- **Deep research**: orchestrator splits a question into sub-questions, parallel workers search and summarize with citations, a final pass merges and de-duplicates.
- **Coding agent**: planner outlines changes, executor edits files, a test-runner worker reports failures back; memory stores repo conventions in a file the agent reads each session.
- **Customer support**: triage agent routes to billing or technical specialist; long-term memory holds the customer's plan and prior issues; refunds above a limit pause for human approval.

## Trade-offs

- **Single agent vs many**: simplicity, cost and debuggability favor one; context overflow, parallelism and distinct skill sets favor several.
- **Memory recall vs noise**: injecting too many memories distracts; too few makes the agent seem forgetful. Retrieve few, relevant ones.
- **Summarization**: saves tokens, loses detail and can bake in errors.
- **Frameworks**: speed up persistence and tracing, add abstraction and lock-in; many production teams use a thin custom loop plus a workflow engine.

## Common pitfalls

- Multi-agent by default, for tasks one agent handles fine.
- Agents talking in free text with no schema, so errors compound.
- Unbounded delegation (agents spawning agents).
- Storing every message as "memory", including secrets and PII.
- No checkpointing, so a crash at step 18 of 20 restarts from zero.
- Letting memory entries from untrusted content act as instructions.

## Interview questions

### Q: Explain ReAct and plan-and-execute and when to use each.
ReAct interleaves reasoning, tool use and observation, adapting each step; best for exploratory tasks. Plan-and-execute drafts a plan up front then executes (and replans); better for long, structured tasks and for using cheaper executors and showing plans to users.

### Q: How do you give an agent long-term memory?
Persist selected facts or summaries with embeddings and metadata (user, time), retrieve the top few relevant ones each turn, let users inspect and delete them, and guard writes against injected content.

### Q: When is a multi-agent design justified?
When subtasks are parallel and independent, context would overflow in one agent, or specialists need different tools and prompts. Otherwise a single agent is cheaper and easier to debug.

### Q: How do you handle a conversation that exceeds the context window?
Keep the system prompt and recent turns verbatim, summarize older turns, move bulky tool output to storage with references, and retrieve long-term memory on demand.

### Q: How do you make long-running agent workflows reliable?
Checkpoint state after each step, make tool calls idempotent, support resume and human approval gates, set budgets and timeouts, and trace every step.

## Further reading

- Yao et al., *ReAct: Synergizing Reasoning and Acting* (2022).
- Anthropic, *Building Effective Agents*; Anthropic Engineering, *How we built our multi-agent research system*.
- LangGraph docs (persistence, human-in-the-loop); Temporal docs (durable execution).
- Related chapters: [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), [Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost), [Advanced RAG](/chapters/advanced-rag), [Agent & Tool-Use Evals](/chapters/agent-evals).

## Hands-on practice

Add memory and a bounded planner to a small agent and see the trade-offs in tokens.

### Setup

Python 3.12+, the agent loop from [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), an embedding function (API or `sentence-transformers`).

### Steps

1. Implement `Memory.remember/recall` and persist it to a JSON file; add a tool `save_memory(fact)` the agent can call.
2. Start a fresh conversation and ask about something you told it in a previous run; confirm recall works.
3. Implement `compact()` and trigger it when the history exceeds 3,000 tokens; compare tokens per call before and after.
4. Implement plan-and-execute: one call produces a JSON list of at most 5 steps (validate with Pydantic), then execute each step with the loop, allowing one replan.
5. Split one task across two workers (for example "research" and "write") that return structured JSON; compare total tokens against the single-agent version.

### Done when

- [ ] A fact saved in one run is recalled in another.
- [ ] Compaction reduces per-call tokens and the agent still answers a question about early turns using the summary.
- [ ] The planner rejects plans over 5 steps and replans at most once.
- [ ] You have a token comparison between single-agent and two-worker designs.

### Stretch

Checkpoint the run state to disk after each step and write a `resume(run_id)` that continues after you kill the process.
