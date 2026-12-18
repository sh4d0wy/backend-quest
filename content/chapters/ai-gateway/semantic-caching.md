---
title: Semantic Caching
slug: semantic-caching
category: ai-gateway
order: 4
must: false
xp: 10
summary: Reuse an earlier LLM answer when a new prompt means the same thing, found by embedding similarity, to cut cost and latency, at the risk of serving a wrong or stale answer.
readingMinutes: 12
exercises: []
---

## TL;DR

- An **exact-match cache** keys on a hash of the full request (model, messages, parameters). It is safe and cheap but only hits on identical prompts.
- A **semantic cache** embeds the prompt and returns a stored answer if a past prompt is **close enough** (cosine similarity above a threshold). It hits on paraphrases ("reset my password" vs "how do I change my password").
- Wins: lower cost and millisecond latency for repetitive traffic (FAQ bots, support, search suggestions).
- Risks: **false hits** (similar wording, different meaning or different user), **stale answers**, and **data leakage across tenants**. The threshold and the cache key scope are the whole game.
- It is different from **provider prompt caching**, which discounts re-processing of a repeated prompt prefix but still generates a new answer each time.

## How it works

```mermaid
flowchart TD
    Q["New prompt"] --> N["Normalize and scope (tenant, model, system prompt version)"]
    N --> E["Exact key lookup"]
    E -->|"hit"| R["Return cached answer"]
    E -->|"miss"| EM["Embed prompt"]
    EM --> V{"Vector search in scope: best similarity >= threshold?"}
    V -->|"yes"| R
    V -->|"no"| L["Call LLM"]
    L --> S["Store prompt, embedding, answer, TTL"]
    S --> A["Return answer"]
```

*Figure: try the exact cache, then a nearest-neighbor search; only call the model on a miss, then store the result.*

## Three kinds of caching in an LLM stack

| Layer | What is reused | Answer generated again? | Risk |
|-------|----------------|-------------------------|------|
| Provider prompt caching | Processed prefix tokens (long system prompt, docs) | Yes, fresh each time | Needs stable prefix; cheaper not free |
| Exact response cache | Whole response for an identical request | No | Low; only deterministic/safe prompts |
| Semantic cache | Whole response for a similar request | No | False hits, staleness, leakage |

## Minimal implementation

```python
import time
import numpy as np

class SemanticCache:
    def __init__(self, embed, threshold=0.92, ttl_s=3600):
        self.embed, self.threshold, self.ttl_s = embed, threshold, ttl_s
        self.items = []  # (scope, vector, answer, expires_at)

    def get(self, scope: str, prompt: str):
        q = self.embed(prompt)                       # returns a unit-normalized np.ndarray
        now, best, best_sim = time.time(), None, -1.0
        for s, vec, answer, exp in self.items:
            if s != scope or exp < now:              # scope MUST match: tenant, model, prompt version
                continue
            sim = float(np.dot(q, vec))              # cosine similarity for unit vectors
            if sim > best_sim:
                best, best_sim = answer, sim
        return best if best_sim >= self.threshold else None

    def put(self, scope: str, prompt: str, answer: str):
        self.items.append((scope, self.embed(prompt), answer, time.time() + self.ttl_s))
```

Production versions replace the linear scan with a vector index (Redis with vector search, pgvector, Qdrant; see [Vector Search Algorithms](/chapters/ann-hnsw-ivf)). Libraries such as GPTCache and the semantic-cache features in LiteLLM and Redis exist; check their current docs for configuration, since options change.

## Choosing and validating the threshold

The threshold trades hit rate against wrong answers. Do not guess; measure.

1. Collect real prompt pairs from logs; label pairs as "same intent" or "different".
2. Compute similarity for each pair and plot precision/recall at several thresholds.
3. Pick a threshold giving near-zero false hits for your risk level (a higher one for anything involving money, medical or account actions).
4. Re-check whenever you change the embedding model: scores are not comparable across models.

A cheap second stage reduces false hits: after a vector hit, verify with a small model or rule ("do these two questions ask for the same thing?") or only cache answers to **context-free** questions.

## What to cache, and what never to

Cache: public FAQ answers, documentation Q&A, classification of repeated inputs, deterministic transformations.

Do not cache (or scope tightly): anything personalized ("my balance", "my order"), time-sensitive facts, tool-using agent runs with side effects, high-temperature creative outputs where users expect variety, and conversations where the answer depends on earlier turns (key on the whole relevant context, not only the last message).

## Invalidation and staleness

- A **TTL** bounds staleness; shorter for volatile knowledge.
- Include a **version** in the scope (system prompt version, knowledge-base version, model version) so a deploy or re-index naturally misses old entries.
- Provide a manual purge by topic or document id when source documents change ([Cache Invalidation & TTL](/chapters/cache-invalidation-ttl)).

## Real-world examples

- A support bot sees thousands of variants of "how do I cancel my subscription"; a semantic cache with a verified threshold serves these in milliseconds and cuts model spend on that intent.
- A multi-tenant SaaS leaked another customer's answer because the cache key omitted the tenant id; the fix was making tenant part of the mandatory scope and adding a test that asserts cross-tenant misses.

## Trade-offs

- Cost and latency savings versus correctness risk. Even 1 percent false hits can be unacceptable in sensitive domains.
- Extra cost of embedding every prompt (small, but not zero) and running a vector store.
- Hit rate depends on traffic repetition; for unique, long, context-rich prompts it is near zero and not worth it.
- Observability: log hit, miss, similarity score and the matched entry so you can audit bad hits.

## Common pitfalls

- No tenant/user scope in the key.
- Threshold set from intuition, never measured.
- Caching answers that contain personal data and serving them to others.
- Ignoring prompt-template or model changes, serving answers made by an older prompt.
- Embedding only the last user message in a multi-turn chat.
- Confusing it with provider prompt caching in design discussions.

## Interview questions

### Q: What is semantic caching and when does it help?
It returns a stored LLM response when a new prompt's embedding is within a similarity threshold of a previous one. It helps for high-repetition, context-free workloads like FAQs, cutting cost and latency; it does not help for unique or personalized prompts.

### Q: How is it different from prompt caching?
Prompt caching (provider feature) lowers the cost of reprocessing an identical prompt prefix, but the model still generates a new response. Semantic caching skips the model call entirely and reuses an earlier answer.

### Q: What can go wrong and how do you mitigate it?
False hits, staleness and cross-tenant leakage. Mitigate with measured thresholds and a verification step, TTLs and version-scoped keys, and mandatory tenant scoping plus tests.

### Q: How would you pick the similarity threshold?
Build a labeled set of same-intent and different-intent pairs from real traffic, sweep thresholds, and pick the point meeting an acceptable false-hit rate; revalidate on any embedding model change.

## Further reading

- GPTCache and Redis semantic caching documentation; LiteLLM caching docs.
- Provider docs on prompt caching.
- Related chapters: [Embeddings & Similarity](/chapters/embeddings-similarity), [Caching Strategies](/chapters/caching-strategies), [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl), [LLM Gateway Pattern](/chapters/llm-gateway-pattern).

## Hands-on practice

Build a small semantic cache, measure false hits at different thresholds, and see the tenant-leak bug yourself.

### Setup

Python 3.12+, `pip install numpy sentence-transformers` (a small local embedding model such as `all-MiniLM-L6-v2` avoids needing an API key).

### Steps

1. Embed with `SentenceTransformer("all-MiniLM-L6-v2").encode(text, normalize_embeddings=True)` and plug it into `SemanticCache`.
2. Write 20 prompt pairs: 10 paraphrases (same intent) and 10 near-miss pairs ("cancel my order" vs "track my order").
3. For thresholds 0.75 to 0.95 in steps of 0.05, count correct hits, false hits and misses; print a table.
4. Pick the threshold with zero false hits and report the hit rate.
5. Store an answer under scope `tenant-A`, query with `tenant-B`, and assert a miss; then remove the scope check and observe the leak.
6. Set `ttl_s=1` and show expiry.

### Done when

- [ ] You have a threshold table from your own labeled pairs.
- [ ] The chosen threshold has no false hits on your set.
- [ ] A cross-tenant lookup misses, with a test proving it.
- [ ] You can explain why the threshold must be re-tuned after changing the embedding model.

### Stretch

- Add a verification step (cheap rule or small model) after a vector hit and measure the false-hit reduction.
