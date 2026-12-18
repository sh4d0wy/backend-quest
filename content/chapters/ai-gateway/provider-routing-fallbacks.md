---
title: Provider Routing & Fallbacks
slug: provider-routing-fallbacks
category: ai-gateway
order: 2
must: true
xp: 20
summary: Choose which model or deployment serves each request, and fail over to another when a provider errors, throttles or is too slow.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Routing** decides which deployment serves a call: by alias, load balancing, lowest latency, lowest cost, request size, tenant or policy.
- **Fallbacks** are the plan B when a call fails: another deployment of the same model first, then a different provider, then a cheaper or smaller model, finally a graceful degraded answer.
- Fall back only on **retryable or capacity failures** (429, 5xx, timeouts, context-length-too-small for this deployment). Never fall back on your own bad request (400) because the next provider will reject it too.
- Add **cooldowns / circuit breakers** so a failing deployment is skipped for a while instead of being hit on every request.
- Fallback models are not identical: quality, tokenizer, context window, safety behavior and output format differ. Test the fallback path with your evals.

## Routing strategies

| Strategy | How it picks | Use when |
|----------|--------------|----------|
| Simple shuffle / round robin | Random or rotating among deployments | Equivalent deployments, simplest and robust |
| Weighted | Proportional to quota (rpm/tpm) | Deployments have different capacity |
| Least busy | Fewest in-flight requests | Long-running generations |
| Latency-based | Lowest recent latency | User-facing, deployments vary |
| Cost-based | Cheapest eligible deployment | Batch/offline, tolerant of variance |
| Rule-based / semantic | By task, tenant, prompt size or classifier | Cheap model for easy tasks, strong model for hard |

```mermaid
flowchart TD
    R["Request for alias chat-default"] --> P{"Policy"}
    P -->|"EU tenant"| EU["EU deployments only"]
    P -->|"long context"| L["Large-context model"]
    P -->|"default"| LB["Load balance across healthy deployments"]
    LB --> D1["Deployment A"]
    LB --> D2["Deployment B"]
    LB -.cooldown.-> D3["Deployment C (unhealthy)"]
```

*Figure: policy narrows the candidates, then a balancing strategy picks among healthy deployments.*

## Fallback chain

```mermaid
flowchart LR
    A["Primary: provider 1"] -->|"429 / 5xx / timeout after retries"| B["Same model, other region or provider"]
    B -->|"fails"| C["Different model family"]
    C -->|"fails"| D["Smaller / cheaper model"]
    D -->|"fails"| E["Cached or canned degraded response"]
```

*Figure: each step trades quality or cost for availability.*

Order of defense: **retry** the same deployment a couple of times with backoff ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)), then **fall back**. Retrying transient errors is cheap; falling back changes behavior.

## LiteLLM Router example

```python
import os
from litellm import Router

model_list = [
    {   # two deployments share the alias "chat-default": load balanced
        "model_name": "chat-default",
        "litellm_params": {"model": "openai/<model-id>", "api_key": os.environ["OPENAI_API_KEY"]},
    },
    {
        "model_name": "chat-default",
        "litellm_params": {
            "model": "azure/<deployment-name>",
            "api_key": os.environ["AZURE_API_KEY"],
            "api_base": os.environ["AZURE_API_BASE"],
            "api_version": os.environ["AZURE_API_VERSION"],
        },
    },
    {   # a different alias used only as a fallback target
        "model_name": "chat-backup",
        "litellm_params": {"model": "anthropic/<model-id>", "api_key": os.environ["ANTHROPIC_API_KEY"]},
    },
]

router = Router(
    model_list=model_list,
    routing_strategy="simple-shuffle",       # default
    num_retries=2,                           # LiteLLM-level retries
    allowed_fails=3, cooldown_time=30,       # cool a deployment down after repeated failures
    fallbacks=[{"chat-default": ["chat-backup"]}],  # alias -> ordered list of fallback aliases
)

async def ask(prompt: str) -> str:
    resp = await router.acompletion(
        model="chat-default",
        messages=[{"role": "user", "content": prompt}],
        timeout=30,
    )
    return resp.choices[0].message.content
```

`fallbacks` maps a model alias to an ordered list of alternatives; the same shape exists for `context_window_fallbacks` (input too long: go to a bigger-context model) and `content_policy_fallbacks`. The proxy also re-checks the key's budget and model allow-list for each fallback target, so a fallback cannot silently route to a more expensive or unauthorized model.

## Writing your own failover (concept)

```python
import asyncio

RETRYABLE = {429, 500, 502, 503, 504, 529}

class ProviderError(Exception):
    def __init__(self, status: int): self.status = status

async def call_with_fallback(chain, prompt, per_call_timeout=20):
    last = None
    for provider in chain:                       # ordered by preference
        try:
            return await asyncio.wait_for(provider(prompt), per_call_timeout)
        except asyncio.TimeoutError as e:
            last = e                             # slow counts as failed
        except ProviderError as e:
            if e.status not in RETRYABLE:
                raise                            # our own bad request: do not hide it
            last = e
    raise RuntimeError("all providers failed") from last
```

## What can differ across fallbacks

- **Context window and tokenizer**: the same prompt may be a different token count, or overflow.
- **Output format**: JSON mode, tool-call schema and structured outputs vary; validate output after every call ([Structured Outputs](/chapters/structured-outputs)).
- **Behavior**: refusals, verbosity, instruction following. Run your [eval suite](/chapters/offline-online-evals-ci) against the fallback model, not just the primary.
- **Data policy**: a fallback to a different region or vendor may violate residency or contract terms.

## Real-world examples

- During a provider capacity incident (HTTP 529 or 429), traffic shifts automatically to a second vendor and users see slightly different wording but no errors.
- Cost routing: a classifier sends easy FAQ questions to a small model and only hard ones to the flagship, cutting spend substantially with a measured quality check.
- Hedged requests for p99: send to two deployments, take the first answer, cancel the other. Costs more tokens; use sparingly.

## Trade-offs

- Fallbacks improve availability but **hide quality drift**: log which deployment answered every request and alert when fallback rate rises.
- More routing intelligence means more places to be wrong; start with shuffle plus one fallback.
- Cooldowns that are too aggressive remove capacity during a blip; too lax keep hammering a dead endpoint.
- Streaming makes fallback harder: once tokens have reached the user you cannot switch models mid-answer; fall back only before the first token.

## Common pitfalls

- Falling back on 400/401/422 errors.
- Retrying and falling back with no overall deadline, so one user request waits minutes.
- Fallback model with a smaller context window than the prompt, failing again.
- Never testing the fallback path until the real incident.
- Same-provider fallback for a provider-wide outage (it shares the failure).

## Interview questions

### Q: How do you make an LLM app survive a provider outage?
Run through a gateway with at least two independent providers serving an equivalent logical model, retry transient errors with backoff and a deadline, fall back on 429/5xx/timeouts, put failing deployments in cooldown, monitor fallback rate, and regularly test the fallback path with evals.

### Q: Which errors should trigger a fallback?
Capacity and availability errors: 429, 5xx, timeouts, and context-window errors (to a larger model). Not client errors like 400 or auth failures, which would fail everywhere.

### Q: What is a circuit breaker and why use one here?
It stops sending traffic to a deployment after N failures for a cooldown period, then probes it. This avoids wasting latency budget on a known-bad endpoint and lets it recover.

### Q: How do you route by cost without hurting quality?
Define task classes, evaluate candidate models per class on a golden set, route each class to the cheapest model that meets the quality bar, and keep monitoring online metrics.

### Q: What changes about fallbacks when streaming?
You can switch only before the first token is sent. After that, either surface the error or accept a partial answer; some systems buffer the first chunk to keep the option open.

## Further reading

- LiteLLM docs: Router and reliability (fallbacks, cooldowns).
- Release It! (Michael Nygard) on circuit breakers and bulkheads.
- Related chapters: [LLM Gateway Pattern](/chapters/llm-gateway-pattern), [Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries), [Resilience Patterns](/chapters/timeouts-retries-circuit-breakers).

## Hands-on practice

Build a tiny failover function with fake providers and then repeat it with LiteLLM's Router.

### Setup

Python 3.12+, `pip install litellm pytest pytest-asyncio`. No real API key is needed for the first part.

### Steps

1. Write three async fake providers: one always raises a 503, one sleeps 60 seconds, one returns text.
2. Implement `call_with_fallback` as in the chapter with a per-call timeout of 2 seconds and an overall deadline of 6 seconds.
3. Add a fake provider that raises a 400 and assert the function raises immediately without trying the next one.
4. Add a simple cooldown: after 3 consecutive failures skip a provider for 30 seconds (inject a clock so you can test it).
5. Optional with a real key: configure a LiteLLM Router with a deliberately wrong key on the primary deployment plus a valid backup, and watch the fallback happen in the logs.

### Done when

- [ ] A 503 and a timeout both lead to the next provider; a 400 does not.
- [ ] The total wait never exceeds your overall deadline.
- [ ] A cooled-down provider is skipped, then retried after the cooldown (tested with a fake clock).
- [ ] You log which provider served each request.

### Stretch

- Implement hedged requests for the slowest 5 percent and measure the extra token cost.
