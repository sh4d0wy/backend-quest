---
title: Model Families & Choosing a Model
slug: choosing-a-model
category: llm-fundamentals
order: 4
must: false
xp: 10
summary: Pick a model per task by measuring quality, latency, cost, context and features on your own data, not by leaderboard rank.
readingMinutes: 14
exercises: []
---

## TL;DR

- There is no best model, only the cheapest model that **passes your eval** for a given task.
- Providers ship **tiers**: small/fast, mid, large/reasoning. Anthropic's current line is Haiku, Sonnet, Opus (plus higher-end research tiers); OpenAI, Google and open-weight families (Llama, Mistral, Qwen, DeepSeek and others) have similar ladders.
- Compare on: task quality, latency (time to first token and throughput), price, context window, **feature support** (tools, structured outputs, vision, caching, batch), data policy, rate limits, and availability.
- Route: easy traffic to a small model, hard traffic to a larger one. Keep an abstraction (a gateway) so swapping models is config, not a rewrite.
- Model names and prices change every few months. Look up current IDs and capabilities from the provider API (Anthropic has `client.models.list()` / `retrieve()`), and pin exact IDs in config.

## The decision matrix

| Dimension | Question | Typical signal |
|-----------|----------|----------------|
| Quality | Does it pass my golden set? | Your eval pass rate, not public benchmarks |
| Latency | TTFT and tokens/sec for my prompt size | p50 and p95 measured in your region |
| Cost | Cost per successful task | Tokens times price, including retries and tool loops |
| Context | Largest input I ever send | Window plus measured recall at that size |
| Features | Tool calling, JSON schema, vision, caching, batch | Feature matrix per model |
| Control | Data retention, region, self-hosting | Compliance requirements |
| Reliability | Rate limits, uptime, fallbacks | Provider status, SLA, multi-provider |

```mermaid
flowchart TD
  A[New LLM task] --> B[Write 30-100 golden examples]
  B --> C[Run on a small model]
  C --> D{Passes bar?}
  D -->|Yes| E[Ship small model, monitor]
  D -->|No| F[Try mid model or raise effort]
  F --> G{Passes bar?}
  G -->|Yes| H[Ship, consider routing easy cases down]
  G -->|No| I[Try large model, improve prompt or retrieval]
```

*Figure: start from the cheapest tier and move up only when the eval says so.*

## Tiers and what they are for

- **Small/fast** (Haiku-class, "mini" or "flash" models): classification, extraction, routing, moderation, high-volume summarization, sub-agent work.
- **Mid** (Sonnet-class): the default for most product features, coding assistants, RAG answering, agents.
- **Large/reasoning** (Opus-class, o-series style): hard multi-step problems, complex code changes, planning, judge models.
- **Open-weight**: when you need self-hosting, fine-tuning, data locality or predictable unit cost at scale, at the price of ops work ([self-hosting](/chapters/self-hosting-open-models)).
- **Embedding and reranker models** are separate families ([embeddings](/chapters/embeddings-similarity)).

Reasoning/effort settings blur the tiers: a mid model at low effort can be cheaper and as good as a large one for routine work. Test effort levels before jumping a tier.

## Checking capabilities programmatically

```python
import anthropic

client = anthropic.Anthropic()

for m in client.models.list():          # auto-paginates
    print(m.id, m.display_name)

info = client.models.retrieve("claude-sonnet-5-5")
print(info.max_input_tokens, info.max_tokens)   # context window and output cap
```

A tiny router, to make "route by difficulty" concrete:

```python
MODELS = {"easy": "claude-haiku-5-5", "normal": "claude-sonnet-5-5", "hard": "claude-opus-5-5"}

def pick_model(task: str, input_tokens: int, needs_reasoning: bool) -> str:
    if needs_reasoning:
        return MODELS["hard"]
    if task in {"classify", "extract", "route"} and input_tokens < 20_000:
        return MODELS["easy"]
    return MODELS["normal"]
```

In production, difficulty is often decided by a cheap classifier call or by escalating when the small model's answer fails a validator.

## Real-world examples

- **Ticket triage**: Haiku-class classifies and extracts fields (about 95% of volume); only low-confidence or flagged tickets escalate to a Sonnet-class model. Cost fell by more than half versus using one mid model.
- **Code review bot**: mid model reviews each file, a large model with higher effort does a final pass only on diffs touching auth or payments.
- **Regulated customer** needs data to stay in-region: chose an open-weight model on their own GPUs after measuring that it met the golden-set bar.

## Trade-offs

- **Single model**: simple, one prompt to maintain, one cache, but you overpay on easy traffic.
- **Router/cascade**: lower cost, but more moving parts, separate prompts, caches are per model, and routing mistakes cause quality bugs.
- **Closed API vs self-hosted**: API gives top quality and no ops; self-hosting gives control and cost at scale but needs GPUs, serving expertise and eval parity.
- **Newest model**: often better and sometimes cheaper, but behavior and prompt sensitivity change, so rerun evals on every upgrade.

## Common pitfalls

- Choosing from a public leaderboard that does not resemble your task.
- Hard-coding model IDs through the codebase; use config and a gateway ([gateway pattern](/chapters/llm-gateway-pattern)).
- Not pinning versions, then seeing quality drift when an alias moves.
- Comparing price per token instead of cost per correct answer.
- Skipping a fallback model for outages and refusals.

## Interview questions

### Q: How do you pick a model for a new feature?
Define success with a golden set, run candidate models from small to large, measure quality, latency and cost per successful task, check feature needs (tools, JSON, vision, context), and pick the cheapest that clears the bar. Add monitoring and re-evaluate on each model release.

### Q: When would you use a smaller model?
High-volume, well-bounded tasks like classification, extraction and routing, where an eval shows parity. Also as sub-agents and for guardrail checks where latency matters.

### Q: What is a model cascade?
Try a cheap model first; if a validator or confidence check fails, escalate to a stronger model. It reduces cost while protecting quality, but needs a reliable failure signal.

### Q: Why might you self-host an open-weight model?
Data residency or privacy, predictable cost at very high volume, fine-tuning freedom, offline operation. Costs: infra, ops, and usually lower peak capability than frontier APIs.

### Q: How do you handle model upgrades safely?
Pin exact model IDs, run the offline eval suite on the new model, canary a slice of traffic, compare online metrics, and keep rollback config.

## Further reading

- Provider model docs and pricing pages (Anthropic, OpenAI, Google).
- Hugging Face Open LLM leaderboards (treat as a starting list).
- LMSYS Chatbot Arena for human-preference signal.
- Anthropic docs: Models API, effort parameter.

## Hands-on practice

Compare two tiers on your own mini-benchmark.

### Setup

- Python 3.12+, `pip install anthropic`, credentials configured.
- Create `cases.json` with 20 inputs and expected labels for a task you care about (for example, support-ticket category).

### Steps

1. Write a script that runs each case against a small and a mid model with the same prompt.
2. Record correctness, latency and `usage` tokens for each call.
3. Compute accuracy, p50/p95 latency and cost per 1,000 requests for each model using current prices.
4. Try the mid model with `output_config={"effort": "low"}` and compare.
5. Implement the `pick_model` router or an escalate-on-low-confidence cascade and measure combined cost and accuracy.

### Done when

- [ ] You have a table: model, accuracy, p50, p95, cost per 1k requests.
- [ ] You can justify your choice using cost per correct answer.
- [ ] The router or cascade beats the single mid model on cost at similar accuracy, or you can explain why it did not.
- [ ] Model IDs live in one config location, not scattered.
