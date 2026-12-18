---
title: Caching & Cost Optimisation
slug: llm-cost-optimisation
category: ai-llmops
order: 3
must: false
xp: 10
summary: Cut LLM spend without losing quality by measuring cost per request, then applying caching layers, model routing, prompt trimming, batching and budgets in order of payoff.
readingMinutes: 15
exercises: []
---

## TL;DR

- Cost is `input_tokens x input_price + output_tokens x output_price` (output tokens usually cost several times more), summed over every call, including retries, agent loops and judge/verify passes.
- **Measure first** (cost per feature, tenant, model, prompt version), then optimise the biggest line item. Do not guess.
- Order of payoff for most apps: right-size the **model** (route easy work to small models), cut **tokens** (trim context, cap outputs), use **provider prompt caching** for repeated prefixes, add **response caches** where safe, **batch** offline work, enforce **budgets**.
- Every optimisation trades quality, freshness or complexity. Guard each with evals ([Regression Evals & CI](/chapters/offline-online-evals-ci)).

## Where the money goes

```mermaid
flowchart LR
    REQ[Request] --> A[System prompt + tools<br/>repeated every call]
    REQ --> B[History / retrieved context<br/>often the largest input]
    REQ --> C[User message]
    A --> IN[Input tokens]
    B --> IN
    C --> IN
    REQ --> OUT[Output tokens<br/>incl. hidden reasoning tokens]
    IN --> COST[Cost]
    OUT --> COST
    COST --> X[x calls: retries, agent steps, judge, verify]
```
*Figure: input is dominated by repeated prefixes and retrieved context; output is pricier per token; multiplied by the number of calls.*

```python
PRICES = {  # USD per 1M tokens; illustrative, load real prices from config and version them
    "small": {"in": 0.15, "out": 0.60, "cached_in": 0.075},
    "large": {"in": 2.50, "out": 10.00, "cached_in": 1.25},
}

def cost(model: str, in_tok: int, out_tok: int, cached_in: int = 0) -> float:
    p = PRICES[model]
    return ((in_tok - cached_in) * p["in"] + cached_in * p["cached_in"] + out_tok * p["out"]) / 1_000_000
```

Reasoning ("thinking") tokens are billed as output; check `usage` fields for them. See [Tokenization & Cost](/chapters/tokenization-cost).

## The optimisation ladder

| # | Technique | Typical effect | Risk |
|---|-----------|---------------|------|
| 1 | **Model routing**: classifier or rules send simple tasks to a small model, hard ones to a large one ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)) | Often the largest saving (5-20x per routed call) | Misrouting hurts quality |
| 2 | **Prompt trimming**: shorter system prompt, fewer retrieved chunks (rerank then cut), summarise old history, remove redundant instructions | 20-60% input | Lost context |
| 3 | **Output limits**: `max_tokens`, "answer in at most 3 sentences", structured outputs with short fields | Cuts the expensive side | Truncated answers |
| 4 | **Provider prompt caching**: put static content first (system prompt, tools, documents), vary the end ([Prompt Caching & Batching](/chapters/prompt-caching-batching)) | Cached input billed at a discount, lower TTFT | Prefix must match exactly; cache expiry |
| 5 | **Exact-match response cache**: key = hash(model, params, messages) | 100% saving on hits | Only for deterministic, non-personalised calls |
| 6 | **Semantic cache**: embed query, reuse answer for near-duplicates ([Semantic Caching](/chapters/semantic-caching)) | High hit rates on FAQs | Wrong-answer risk, threshold tuning, tenant leakage |
| 7 | **Batch/async API** for non-urgent jobs (evals, backfills, nightly summaries) | Provider discounts for batch | Latency hours |
| 8 | **Cheaper embeddings / local models** for classification and extraction | Large for high volume | Quality, ops |
| 9 | **Fewer calls**: merge steps, cap agent iterations, stop verify when confident | Linear | Quality |
| 10 | **Fine-tune a small model** for a narrow, high-volume task ([Fine-tuning vs RAG vs Prompting](/chapters/finetune-vs-rag-vs-prompting)) | Cheaper per call, shorter prompts | Training/maintenance cost |
| 11 | **Self-host** open models at sustained high utilisation ([Open-Source Models & Self-Hosting](/chapters/self-hosting-open-models)) | Flat GPU cost | Ops, idle GPUs |

Provider prompt caching details differ by vendor (automatic vs explicit markers, minimum prefix length, time-to-live, discount rate): read the current pricing and caching docs of your provider and verify with the `usage` fields that cache hits actually occur.

## An exact-match cache, safely

```python
import hashlib, json
import redis.asyncio as redis

r = redis.Redis()

def key(model: str, messages: list[dict], params: dict, tenant: str) -> str:
    blob = json.dumps({"m": model, "msgs": messages, "p": params, "t": tenant}, sort_keys=True)
    return "llm:" + hashlib.sha256(blob.encode()).hexdigest()

async def cached_chat(call, model, messages, params, tenant, ttl=3600):
    if params.get("temperature", 1) > 0.2:      # only cache near-deterministic calls
        return await call(model, messages, params)
    k = key(model, messages, params, tenant)    # tenant in key: never share across tenants
    if (hit := await r.get(k)):
        return json.loads(hit)
    out = await call(model, messages, params)
    await r.set(k, json.dumps(out), ex=ttl)
    return out
```

Include the **prompt version** in the key (or purge on prompt change). Never cache personalised or time-sensitive answers without those inputs in the key. See [Caching Strategies](/chapters/caching-strategies) for general invalidation concerns.

## Budgets and guardrails against runaway spend

- Per-user, per-tenant and global **token or dollar budgets**, enforced in the gateway ([Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy)).
- Hard caps on agent iterations and tool calls ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)).
- Alerts on spend per hour and on cost per request p99.
- Rate limit abusive users; require auth for expensive endpoints.
- Dashboards from traces: cost by feature, model, prompt version ([Observability & Tracing](/chapters/llm-observability-tracing)).

## Real-world examples

- A support bot cut spend by more than half by routing FAQ-style questions to a small model and escalating low-confidence ones to a large model.
- A document pipeline moved overnight summarisation to a batch API, trading hours of latency for a discount.
- An agent with no step cap burned a large bill in a loop; a max-iterations limit and a per-session budget fixed it.

## Trade-offs

| Choice | Saves | Costs |
|--------|-------|-------|
| Small model default | Money, latency | Quality on hard cases |
| Aggressive context trimming | Input tokens | Missing facts, hallucination risk |
| Semantic cache | Whole calls | False hits, staleness, privacy |
| Batch API | Price | Latency |
| Self-hosting | Marginal cost | Fixed cost, expertise |
| Fine-tuning | Prompt size | Data, eval, retraining |

## Common pitfalls

- Optimising before measuring.
- Caching across tenants or users and leaking one's data to another.
- Putting dynamic content (timestamps, user names) at the start of the prompt and destroying prefix cache hits.
- Cutting quality silently: no eval gate on the cheaper path.
- Forgetting retries and fallbacks double the bill.
- Ignoring output and reasoning tokens.
- Treating list price as truth without checking `usage` and the invoice.

## Interview questions

### Q: Your LLM bill doubled. How do you investigate?
Break cost down by feature, tenant, model, prompt version and call count from traces. Look for new features, longer prompts or history, retries or loops, a model change, and cache-hit-rate drops. Fix the dominant driver, then add budgets and alerts.

### Q: How does prompt caching differ from semantic caching?
Provider prompt caching reuses computation for an identical prompt prefix, still produces a fresh generation, and gives cheaper input and faster TTFT. Semantic caching returns a stored answer for a similar query, skipping the model entirely but risking wrong or stale answers.

### Q: When route to a small model?
For narrow, well-defined tasks (classification, extraction, simple Q&A) validated by evals, with a fallback to a larger model on low confidence or failed validation.

### Q: How do you ensure cost cuts do not hurt quality?
Define an eval set and quality threshold, run it for every change, monitor online scores per route, and keep a rollback flag.

## Further reading

- Your provider's pricing, prompt-caching and batch API pages.
- LiteLLM and gateway docs on budgets and cost tracking.
- Related chapters: [Tokenization & Cost](/chapters/tokenization-cost), [LLM Gateway Pattern](/chapters/llm-gateway-pattern), [Caching Strategies](/chapters/caching-strategies), [Latency & Streaming UX](/chapters/latency-streaming-ux).

## Hands-on practice

Build a cost ledger, then make two measured optimisations.

### Setup

Python 3.12+, `uv add openai tiktoken redis` (or `fakeredis`), an API key, 30 sample prompts of a task you care about (for example ticket classification).

### Steps

1. Wrap your LLM call to log model, tokens (from `usage`), cached tokens and computed cost to SQLite.
2. Run all 30 prompts on a large model; record total cost and quality (a simple correctness check).
3. Run the same set on a small model; compare cost and quality.
4. Add a routing rule (for example input length or a keyword classifier) and measure blended cost and quality.
5. Add the exact-match cache and run the set twice; report hit rate and saving.
6. Restructure a prompt so the static part comes first and check the `usage` cache fields on the second call (if your provider reports them).

### Done when

- [ ] A report shows cost per request and per route.
- [ ] You can state the saving and the quality change of each optimisation as numbers.
- [ ] The cache key includes tenant and prompt version.
- [ ] A budget check refuses calls after a configured daily limit.

### Stretch

- Alert (print or webhook) when hourly cost exceeds 2x the trailing average.
