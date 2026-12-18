---
title: Prompt Caching & Batching
slug: prompt-caching-batching
category: llm-fundamentals
order: 9
must: false
xp: 10
summary: Reuse a repeated prompt prefix at a fraction of the price with prompt caching, and run non-urgent work asynchronously at a discount with batch APIs.
readingMinutes: 16
exercises: []
---

## TL;DR

- **Prompt caching** stores the processed form of a repeated prompt **prefix** server-side. Later requests with an identical prefix read it at a steep discount (about 0.1x input price on Anthropic) and faster. Writing the cache costs a premium (about 1.25x for the default 5-minute TTL; a 1-hour TTL is available at a higher write price).
- It is a **prefix match**: one changed byte early in the prompt invalidates everything after it. Order content as `tools` -> `system` -> `messages` and keep stable parts first, volatile parts last.
- Prefixes below a model-dependent minimum size (hundreds to a few thousand tokens) are not cached, silently.
- **Batch APIs** accept up to many thousands of requests, process them asynchronously (typically within 24 hours, often sooner) at about **50% of normal price**. Good for evals, backfills, classification at scale. Not for interactive traffic.
- Both are free wins for cost; verify with `usage` fields rather than assuming.

## Prompt caching

```mermaid
flowchart LR
  subgraph Request 1
    A1[tools] --> B1[system] --> C1[doc 40k tokens] --> D1[question A]
  end
  subgraph Request 2
    A2[tools] --> B2[system] --> C2[doc 40k tokens] --> D2[question B]
  end
  C1 -. cache write .-> K[(Cache)]
  K -. cache read, cheap and fast .-> C2
```

*Figure: the identical prefix (tools, system, document) is computed once and reused; only the changing question is billed at full price.*

Simplest form on Anthropic: top-level automatic caching.

```python
import anthropic

client = anthropic.Anthropic()
BIG_DOC = open("handbook.txt").read()        # same text on every request

def ask(question: str):
    resp = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=1024,
        cache_control={"type": "ephemeral"},            # auto-cache the last cacheable block
        system=f"Answer from this handbook only.\n\n{BIG_DOC}",
        messages=[{"role": "user", "content": question}],   # volatile part last
    )
    u = resp.usage
    print("write:", u.cache_creation_input_tokens,
          "read:", u.cache_read_input_tokens,
          "uncached:", u.input_tokens)
    return resp

ask("What is the refund window?")     # first call: cache write
ask("Who approves travel?")           # second call: cache read
```

Fine-grained control puts `cache_control` on specific content blocks (up to 4 breakpoints per request) and can set `"ttl": "1h"`.

### Silent cache killers

| Cause | Fix |
|-------|-----|
| Timestamp or request ID in the system prompt | Move it after the last breakpoint (into the user turn) |
| Non-deterministic JSON key order in tool definitions | Sort keys, freeze the tool list |
| Per-user personalization at the top | Put shared content first, per-user content last |
| Changing the model, tool set or effort mid-conversation | Caches are per model and prefix; keep them stable |
| Prefix too short | Check the minimum cacheable size for the model |
| TTL expired between sparse requests | Use the longer TTL or keep traffic warm if it pays |

Diagnose with usage: if `cache_read_input_tokens` stays 0 across identical-prefix calls, something is invalidating.

**Break-even**: with a 1.25x write and 0.1x read, one reuse already pays off. A prefix used only once is slightly more expensive than uncached.

OpenAI and Google also offer caching (OpenAI's is largely automatic for long prompts; Google offers explicit context caching). Rules and prices differ; read your provider's docs.

## Batching

```python
import anthropic
from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
from anthropic.types.messages.batch_create_params import Request

client = anthropic.Anthropic()

reviews = {"r1": "Great product", "r2": "Broke after a day"}
batch = client.messages.batches.create(requests=[
    Request(
        custom_id=rid,
        params=MessageCreateParamsNonStreaming(
            model="claude-haiku-5-5",
            max_tokens=100,
            messages=[{"role": "user", "content": f"Sentiment (pos/neg) of: {text}"}],
        ),
    )
    for rid, text in reviews.items()
])

import time
while client.messages.batches.retrieve(batch.id).processing_status != "ended":
    time.sleep(30)

for item in client.messages.batches.results(batch.id):
    if item.result.type == "succeeded":                  # key by custom_id, order is not guaranteed
        print(item.custom_id, item.result.message.content[0].text)
    else:
        print(item.custom_id, item.result.type)           # errored, canceled, expired
```

Facts to remember: results come back in **any order** (use `custom_id`), each request succeeds or fails independently (handle `errored` and `expired` with a retry batch), and batches combine with caching for further savings (share a cached prefix across requests; hit rates in batches are best-effort).

```mermaid
flowchart TD
  A[Workload] --> B{User waiting?}
  B -->|Yes| C[Real-time API + prompt caching]
  B -->|No, hours OK| D[Batch API, about half price]
  D --> E[Poll, collect by custom_id, retry failures]
```

*Figure: choose by latency tolerance; caching applies to both paths.*

## Real-world examples

- **Document Q&A product**: a 60k-token contract in the cached prefix, ten follow-up questions per session. Input cost per session dropped from 10 full reads to 1 write plus 9 cheap reads, and time to first token improved.
- **Nightly eval run**: 5,000 golden cases submitted as a batch at half price, results compared with the previous run for CI regression gating ([offline vs online evals](/chapters/offline-online-evals-ci)).
- **Backfill**: classify 2 million legacy tickets with a small model in batches over a weekend.

## Trade-offs

- Caching rewards stable prefixes and steady traffic; it adds design constraints (ordering, determinism).
- Cache writes cost extra, so rarely reused prefixes can lose money.
- Batches trade latency for price and complicate error handling and observability.
- Provider-specific semantics make multi-provider code harder; hide them behind a gateway ([gateway](/chapters/llm-gateway-pattern)).

## Common pitfalls

- Assuming a cache hit without checking `usage`.
- Putting the user's question before the large static content.
- Treating batch results as ordered.
- Using batches for anything a user is waiting on.
- Forgetting that caches are scoped per model and workspace/organization.

## Interview questions

### Q: How does prompt caching work and when does it pay off?
The provider caches the computed state of an exact prompt prefix. Later requests with the same prefix pay a reduced read price and skip recomputation. It pays off when a large, stable prefix (system prompt, tools, documents, few-shot examples) is reused within the TTL, even a single reuse at typical write and read multipliers.

### Q: Why does moving a timestamp matter?
Caching is a prefix match. A timestamp in the system prompt changes every request, so the prefix never matches. Put volatile fields after the cached region.

### Q: When would you use a batch API?
Offline, latency-tolerant bulk work: evals, labeling, summarization backfills, nightly reports, for a discount (roughly 50%) and higher throughput.

### Q: How do you verify caching works?
Log `cache_creation_input_tokens` and `cache_read_input_tokens` per request; a healthy workload shows reads on repeat calls and a high cache hit ratio over time.

### Q: Semantic caching vs prompt caching?
Prompt caching reuses model-side computation for identical prefixes. Semantic caching stores full responses keyed by embedding similarity of queries in your own layer ([semantic caching](/chapters/semantic-caching)).

## Further reading

- Anthropic docs: prompt caching, Message Batches API.
- OpenAI docs: prompt caching and Batch API.
- Google docs: context caching.

## Hands-on practice

Prove caching and batching savings with your own numbers.

### Setup

- Python 3.12+, `pip install anthropic`, credentials configured.
- A text file of at least 5,000 tokens (any long article), saved as `handbook.txt`.

### Steps

1. Run `ask()` ten times with different questions and print the three usage numbers each time.
2. Sabotage the cache by adding `datetime.now()` to the system prompt and observe read tokens drop to 0; then fix it.
3. Compute cost for the ten calls with and without caching using current prices and the write/read multipliers.
4. Submit a batch of 50 short classification requests and collect results by `custom_id`.
5. Compare the batch cost to 50 normal requests.

### Done when

- [ ] You observed a cache write on call 1 and cache reads afterwards.
- [ ] You can demonstrate and explain a cache invalidation you caused.
- [ ] Batch results were matched to inputs using `custom_id`, with failures handled.
- [ ] You have a small table with cost with and without each technique.
