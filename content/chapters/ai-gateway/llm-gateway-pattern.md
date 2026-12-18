---
title: LLM Gateway Pattern (LiteLLM, Portkey)
slug: llm-gateway-pattern
category: ai-gateway
order: 1
must: true
xp: 20
summary: Put one internal proxy between your apps and every LLM provider so keys, routing, limits, logging and cost control live in one place instead of in each service.
readingMinutes: 14
exercises: []
---

## TL;DR

- An **LLM gateway** is a service that exposes one stable, usually OpenAI-compatible API to your apps and forwards calls to many providers (OpenAI, Anthropic, Bedrock, Vertex, self-hosted vLLM).
- It centralizes cross-cutting concerns: **provider keys, routing and fallbacks, retries, rate limits, caching, logging, cost tracking, guardrails, per-team budgets**.
- It is the [API gateway](/chapters/api-gateway) idea applied to model traffic, with LLM-specific needs: token-based limits, streaming, cost per token, prompt logging.
- Two common forms: a **library** (LiteLLM SDK, imported in each service) or a **proxy server** (LiteLLM Proxy, Portkey, Kong AI Gateway, Cloudflare AI Gateway, OpenRouter as a hosted one).
- Cost of the pattern: an extra hop, one more thing to run and keep highly available, and a risk of being the lowest common denominator across providers.

## The problem it solves

Without a gateway, every service imports a provider SDK, holds a provider key, and re-implements retries, timeouts, and logging. Switching a model means touching every repo. Nobody knows total spend. A leaked key means rotating it everywhere.

```mermaid
flowchart LR
    subgraph Without
      A1["Service A"] --> P1["OpenAI"]
      A2["Service B"] --> P1
      A2 --> P2["Anthropic"]
      A3["Service C"] --> P2
    end
    subgraph With
      B1["Service A"] --> G["LLM Gateway"]
      B2["Service B"] --> G
      B3["Service C"] --> G
      G --> Q1["OpenAI"]
      G --> Q2["Anthropic"]
      G --> Q3["Self-hosted vLLM"]
    end
```

*Figure: without a gateway every service talks to every provider; with one, services see a single endpoint.*

## What a gateway does

| Concern | What the gateway provides |
|---------|---------------------------|
| Unified API | One request/response shape (usually OpenAI chat-completions style) for all providers |
| Auth | Apps get **virtual keys**; real provider keys stay only in the gateway |
| Routing | Pick a model/deployment by name, cost, latency, load ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)) |
| Reliability | Retries, timeouts, cooldown of failing deployments ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)) |
| Cost | Token counting, spend per key/team, budgets ([Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy)) |
| Caching | Exact and [semantic caching](/chapters/semantic-caching) |
| Safety | Plug in [input/output guardrails](/chapters/input-output-guardrails), PII masking |
| Observability | One place to log prompts, latency, tokens, errors, traces |

## The request path

```mermaid
sequenceDiagram
    participant App
    participant GW as Gateway
    participant Cache
    participant P1 as Provider 1
    participant P2 as Provider 2
    App->>GW: POST /v1/chat/completions (virtual key)
    GW->>GW: auth, budget check, rate limit
    GW->>Cache: lookup
    Cache-->>GW: miss
    GW->>P1: translated request
    P1-->>GW: 529 overloaded
    GW->>P2: fallback request
    P2-->>GW: response + usage
    GW->>GW: record tokens, cost, latency
    GW-->>App: unified response
```

*Figure: the gateway authenticates, checks limits, tries the cache, calls a provider, falls back on failure, and records usage.*

## Using it from an app

Because proxies are OpenAI-compatible, apps change only `base_url` and key. With the OpenAI Python SDK pointing at a LiteLLM Proxy:

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://llm-gateway.internal:4000",  # the gateway, not api.openai.com
    api_key="sk-virtual-key-for-this-team",         # a gateway-issued virtual key
)

resp = client.chat.completions.create(
    model="chat-default",   # a gateway alias, mapped to a real model in gateway config
    messages=[{"role": "user", "content": "Summarize: ..."}],
)
print(resp.choices[0].message.content)
print(resp.usage)  # prompt_tokens / completion_tokens
```

The alias `chat-default` is the key idea: apps depend on a **logical model name**, and platform engineers change what it points to without redeploying apps.

LiteLLM as a library gives a similar unified call without running a server:

```python
import litellm

# Same call shape for any provider; the provider prefix is part of the model string.
resp = litellm.completion(
    model="anthropic/<model-id>",
    messages=[{"role": "user", "content": "Hello"}],
)
```

Check each provider's current model IDs in its docs; they change often, which is another reason to hide them behind aliases.

## Gateway config example (LiteLLM Proxy)

```yaml
model_list:
  - model_name: chat-default          # alias apps use
    litellm_params:
      model: openai/<model-id>
      api_key: os.environ/OPENAI_API_KEY
  - model_name: chat-default          # same alias = load-balanced deployment
    litellm_params:
      model: azure/<deployment-name>
      api_base: os.environ/AZURE_API_BASE
      api_key: os.environ/AZURE_API_KEY
```

Entries sharing a `model_name` are treated as interchangeable deployments of one logical model.

## Build vs buy

| Option | Good for | Watch out |
|--------|----------|-----------|
| LiteLLM SDK (library) | Small team, one codebase | Every service must upgrade to get new policy; no central keys |
| LiteLLM Proxy (self-hosted) | Many teams, need virtual keys and budgets | You operate it (Postgres for spend, Redis for limits, HA) |
| Portkey / Kong / Cloudflare AI Gateway (managed or hybrid) | Want UI, guardrails, analytics quickly | Vendor dependency, data residency, extra latency |
| Hand-rolled FastAPI proxy | Very specific needs | You re-build streaming, retries, cost tables, and every provider's quirks |

## Real-world examples

- A platform team issues each product team a **virtual key** with a monthly budget and a model allow-list; finance gets per-team spend from the gateway rather than from a shared provider invoice.
- An outage at one provider is invisible to users because the gateway **falls back** to another provider serving an equivalent model.
- Security requires that prompts containing customer data never leave a region: the gateway routes EU keys only to EU deployments.

## Trade-offs

- **Extra latency**: typically a few to tens of milliseconds, small next to LLM latency of seconds, but it matters for streaming time-to-first-token.
- **Single point of failure**: run multiple replicas behind a load balancer; keep the gateway stateless (state in Redis/Postgres).
- **Lowest common denominator**: provider-specific features (prompt caching controls, extended thinking, batch APIs, built-in tools) may not pass through cleanly. Know which you need and test them.
- **Another security surface**: it holds every provider key and sees every prompt. Lock it down, encrypt logs, and decide what is stored.
- **Streaming**: must proxy server-sent events without buffering, and still count tokens at the end.

## Common pitfalls

- Letting apps keep direct provider keys "just for now", which defeats the cost and security benefit.
- Hard-coding real model IDs in app code instead of aliases.
- Logging full prompts and responses without a retention and PII policy.
- Treating the gateway as stateless but storing spend in process memory: counters reset on restart and diverge across replicas.
- Not setting timeouts at the gateway, so a hung provider ties up workers.

## Interview questions

### Q: Why add an LLM gateway instead of calling providers directly?
Centralization of cross-cutting concerns: key management (virtual keys, one place for real keys), routing and fallbacks across providers, uniform retries and rate limiting, cost attribution per team, caching, guardrails and observability. It also decouples apps from provider SDKs and model IDs so you can switch or add models without redeploying every service.

### Q: What are the downsides?
An extra network hop and failure domain, operational burden, and possible loss of provider-specific features. Mitigate with replicas, health checks, passthrough for special endpoints, and keeping the gateway thin.

### Q: How would you design a gateway for streaming responses?
Proxy the SSE stream chunk by chunk with no buffering, forward client disconnects upstream to cancel generation, and compute usage from the final chunk (or by counting tokens locally if the provider omits it) after the stream ends so budgets stay accurate.

### Q: How do virtual keys help?
Apps never see provider keys. Each virtual key maps to a team, model allow-list, budget and rate limits, can be revoked or rotated independently, and gives per-key spend and audit logs.

### Q: Library or proxy?
A library is simplest for one service. A proxy is needed when multiple services or teams need shared policy, central keys, and spend visibility.

## Further reading

- LiteLLM docs: Router, Proxy, virtual keys (docs.litellm.ai).
- Portkey, Kong AI Gateway and Cloudflare AI Gateway documentation.
- Related chapters: [API Gateway](/chapters/api-gateway), [Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks), [Semantic Caching](/chapters/semantic-caching), [Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy).

## Hands-on practice

Run a LiteLLM Proxy locally, point an OpenAI-SDK client at it, and prove that changing the alias target requires no client change.

### Setup

Python 3.12+, `pip install 'litellm[proxy]' openai`, and an API key for at least one provider (or an Ollama/vLLM local model if you have none). Put the key in an environment variable.

### Steps

1. Write a `config.yaml` with one alias `chat-default` pointing at one real model, using `os.environ/...` for the key.
2. Start the proxy: `litellm --config config.yaml --port 4000`.
3. Write a client script using the `openai` package with `base_url="http://localhost:4000"` and call `chat-default`; print the answer and `usage`.
4. Edit the config so the alias points to a different model or provider, restart the proxy, and re-run the same unchanged client.
5. Add a second deployment under the same alias and send 20 requests; check the proxy logs to see traffic split.
6. Make a request with an invalid key and observe the error.

### Done when

- [ ] The client code never contains a provider key or provider-specific model ID.
- [ ] You switched providers by editing only the gateway config.
- [ ] You saw requests spread across two deployments of one alias.
- [ ] You can name three things the gateway centralizes.

### Stretch

- Generate a virtual key with `POST /key/generate` (needs a database configured) limited to one model, and show another model is rejected.
