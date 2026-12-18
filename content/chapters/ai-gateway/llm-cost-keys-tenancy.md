---
title: Cost Tracking, Budgets, Keys & Multi-Tenancy
slug: llm-cost-keys-tenancy
category: ai-gateway
order: 5
must: false
xp: 10
summary: Meter tokens and dollars per request, attribute them to teams and tenants through virtual keys, and enforce budgets and limits so one customer or runaway agent cannot burn the account.
readingMinutes: 13
exercises: []
---

## TL;DR

- LLM cost is **tokens x price**, with different prices for input, output, cached input and sometimes reasoning tokens. Output tokens usually cost several times more than input tokens.
- **Meter every call** from the provider's `usage` field, tag it with who (tenant, team, user, feature) and what (model, request id), and store it.
- Give each consumer a **virtual key** with a **budget**, **rate limits** (RPM/TPM), and a **model allow-list**. Real provider keys never leave the gateway.
- Enforce budgets **before** the call (reject or downgrade) and reconcile **after** (actual usage). Budgets must survive restarts and work across replicas.
- Multi-tenancy needs isolation of **cost, quota, data (cache, logs, vector indexes) and noisy-neighbor limits**.

## Where the money goes

```mermaid
flowchart LR
    U["Request"] --> IT["Input tokens x input price"]
    U --> CT["Cached input tokens x discounted price"]
    U --> OT["Output tokens x output price"]
    IT --> T["Request cost"]
    CT --> T
    OT --> T
    T --> L["Usage ledger (tenant, key, model, tokens, cost)"]
    L --> B["Budget check and reports"]
```

*Figure: each request is priced from token counts and written to a ledger that drives budgets and reports.*

Cost drivers worth knowing: long system prompts and RAG context (input), verbose answers and reasoning models (output), **agent loops** (many calls per task, each re-sending the growing history), retries and fallbacks that duplicate calls, and embeddings and re-ranking calls on the side. See [Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost).

## Computing cost

Prices change and differ per model, so keep them in config or in the gateway's price table, never hard-coded in business logic.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Price:                      # dollars per 1M tokens, copied from the provider's pricing page
    input: float
    output: float
    cached_input: float | None = None

PRICES = {"chat-default": Price(input=1.00, output=4.00, cached_input=0.10)}  # illustrative numbers

def cost_usd(model: str, input_tokens: int, output_tokens: int, cached_tokens: int = 0) -> float:
    p = PRICES[model]
    fresh = input_tokens - cached_tokens
    cached_rate = p.cached_input if p.cached_input is not None else p.input
    return (fresh * p.input + cached_tokens * cached_rate + output_tokens * p.output) / 1_000_000
```

Use the provider's returned `usage` as the source of truth (OpenAI: `prompt_tokens`, `completion_tokens`; Anthropic: `input_tokens`, `output_tokens`, plus cache read/creation fields; check the current response schema). Local token counters (tiktoken and similar) are only for estimates before the call.

## The usage ledger

```sql
CREATE TABLE llm_usage (
  id            bigserial PRIMARY KEY,
  request_id    text UNIQUE NOT NULL,       -- idempotent writes if the gateway retries logging
  ts            timestamptz NOT NULL DEFAULT now(),
  tenant_id     text NOT NULL,
  key_id        text NOT NULL,
  feature       text,
  model         text NOT NULL,
  input_tokens  int  NOT NULL,
  output_tokens int  NOT NULL,
  cached_tokens int  NOT NULL DEFAULT 0,
  cost_usd      numeric(12,6) NOT NULL,
  status        text NOT NULL               -- ok, error, cache_hit
);
CREATE INDEX ON llm_usage (tenant_id, ts);
```

Write asynchronously (queue) so logging never blocks the response, but make it durable and idempotent. Roll up into daily aggregates for dashboards.

## Virtual keys and budgets

A **virtual key** is a gateway-issued credential mapped to metadata: owner, team, model allow-list, RPM/TPM limits, a budget with a reset period, and an expiry. LiteLLM Proxy's `/key/generate` accepts fields such as `models`, `max_budget`, `budget_duration`, `tpm_limit`, `rpm_limit`, `team_id` and `metadata`:

```bash
curl -X POST http://localhost:4000/key/generate \
  -H "Authorization: Bearer $MASTER_KEY" -H "Content-Type: application/json" \
  -d '{"models": ["chat-default"], "max_budget": 100, "budget_duration": "30d",
       "rpm_limit": 60, "tpm_limit": 100000, "team_id": "support-team"}'
```

Enforcing a budget has a subtle point: cost is known only **after** a call. Two practical approaches:

```mermaid
flowchart TD
    A["Request arrives"] --> B{"spent + estimated cost > budget?"}
    B -->|"yes"| C["Reject 429/402 or downgrade to cheaper model"]
    B -->|"no"| D["Call model"]
    D --> E["Record actual cost atomically"]
    E --> F{"over budget now?"}
    F -->|"yes"| G["Block further calls, alert"]
    F -->|"no"| H["Return answer"]
```

*Figure: pre-check with an estimate, record the actual cost atomically afterwards.*

Use an atomic counter (Redis `INCRBYFLOAT`, or a Postgres row update) so concurrent requests across replicas do not overspend by much. A small overshoot is normal; alert at 50/80/100 percent rather than only blocking.

```python
# Redis-style atomic spend counter, one key per tenant per budget period
async def charge(redis, tenant: str, period: str, usd: float, budget: float) -> bool:
    key = f"spend:{tenant}:{period}"
    total = float(await redis.incrbyfloat(key, usd))
    await redis.expire(key, 40 * 24 * 3600)
    return total <= budget          # False means the tenant just crossed the budget
```

## Multi-tenancy concerns

| Concern | What to do |
|---------|------------|
| Cost attribution | Tenant id and feature tag on every request, from the verified key, not from client-supplied headers |
| Noisy neighbor | Per-tenant RPM/TPM and concurrency caps so one tenant cannot exhaust the shared provider quota ([Rate Limiting](/chapters/rate-limiting)) |
| Data isolation | Tenant-scoped caches ([Semantic Caching](/chapters/semantic-caching)), vector namespaces, and logs with retention rules |
| Plans and tiers | Map plan to allowed models, token caps and budgets; downgrade rather than fail where possible |
| Chargeback | Monthly report per tenant; for customer billing use your own price plus margin, not raw provider cost |
| Bring your own key | Tenant supplies their provider key: store encrypted, meter separately, never log it |

## Real-world examples

- Finance asks "why did spend triple?"; the ledger shows one feature's agent loop re-sending a growing context, fixed by trimming history and capping steps.
- A free-tier user script hammers the API; per-key TPM limits and a small monthly budget contain the damage to a few dollars.
- A SaaS gives each customer organization a key with a model allow-list tied to their plan, and shows usage in the customer dashboard from the same ledger.

## Trade-offs

- Strict pre-call blocking prevents overspend but can cause user-visible failures; soft limits with alerts and downgrade are friendlier.
- Fine-grained tags give great reports but high-cardinality labels can bloat metrics systems; keep detailed data in the ledger and low-cardinality labels in Prometheus.
- Logging prompts helps debugging and evals but raises privacy and storage cost; log metadata always, content selectively ([PII & Data Privacy](/chapters/pii-data-privacy)).

## Common pitfalls

- Trusting a client-sent `X-Tenant` header for attribution.
- Hard-coding prices; they change, and new models appear.
- Not counting retries, fallbacks, embeddings and judge-model calls in total cost.
- In-memory budget counters that reset on deploy or diverge across replicas.
- Forgetting streaming: usage arrives at the end (or must be requested), so a dropped connection can lose the record. Record what you can and reconcile with provider billing.
- No alerting, so the first signal is the invoice.

## Interview questions

### Q: How would you attribute LLM spend to teams and customers?
Route all traffic through a gateway that issues virtual keys tied to a team/tenant, take token usage from provider responses, compute cost from a price table, and write a ledger row per request with tenant, key, model and feature tags. Report from the ledger and reconcile with provider invoices.

### Q: How do you enforce a budget in a distributed gateway?
Atomic shared counters (Redis or the database) checked before the call using an estimate and updated after with actual cost; alert at thresholds; accept small overshoot, or reserve estimated cost up front and refund the difference.

### Q: How do you prevent one tenant from starving others?
Per-tenant RPM, TPM and concurrency limits at the gateway, fair queuing, and separate provider quota or deployments for large customers.

### Q: What drives LLM cost and how do you cut it?
Input and output tokens at per-model prices. Cut by choosing smaller models per task, trimming context, prompt caching, semantic caching, batch APIs for offline work, capping `max_tokens` and agent steps.

## Further reading

- Provider pricing pages and usage-object documentation.
- LiteLLM Proxy docs: virtual keys, budgets, spend tracking.
- Related chapters: [LLM Gateway Pattern](/chapters/llm-gateway-pattern), [Rate Limiting](/chapters/rate-limiting), [Multi-Tenancy](/chapters/multi-tenant-architecture), [LLMOps & Production](/chapters/llm-observability-tracing).

## Hands-on practice

Build a usage ledger and a budget guard around a fake LLM function.

### Setup

Python 3.12+, `pip install fastapi uvicorn pytest`, and SQLite (built in) is enough. No provider key needed.

### Steps

1. Write `fake_llm(prompt)` returning text and a `usage` dict with token counts (use `len(text.split())` as a stand-in).
2. Implement `cost_usd` with a price table and a `llm_usage` SQLite table with a unique `request_id`.
3. Write a FastAPI endpoint `POST /chat` that reads a virtual key from `Authorization`, looks up its tenant and monthly budget, calls the fake LLM, writes the ledger row, and returns the answer.
4. Reject with 429 when the tenant's month-to-date spend plus the estimate exceeds the budget.
5. Run 50 concurrent requests for one tenant with a tiny budget and measure the overshoot; then make the check-and-update atomic (single SQL transaction or `UPDATE ... WHERE spent + :c <= budget`) and re-measure.
6. Add `GET /usage/{tenant}` that returns spend by model and day.

### Done when

- [ ] Every response writes exactly one ledger row, even if the write is retried.
- [ ] A tenant over budget gets 429 and others are unaffected.
- [ ] Concurrent requests do not overspend beyond your documented tolerance.
- [ ] Tenant id comes from the key lookup, never from a request header.

### Stretch

- Add alerts at 50/80/100 percent (print or log) and a "downgrade to cheaper model" mode instead of rejection.
