---
title: Fine-tuning vs RAG vs Prompting
slug: finetune-vs-rag-vs-prompting
category: ai-llmops
order: 4
must: true
xp: 20
summary: Decide how to adapt an LLM to your task, using prompting for behaviour and format, RAG for fresh or private knowledge, and fine-tuning for style, skills and cost at scale.
readingMinutes: 18
exercises: []
---

## TL;DR

- Three levers, escalating in effort: **prompting** (instructions, examples), **RAG** (inject retrieved knowledge at request time), **fine-tuning** (change model weights using examples).
- Rule of thumb: **RAG gives the model knowledge, fine-tuning gives it behaviour.** Facts that change or must be cited belong in retrieval; format, tone, domain-specific reasoning habits and narrow skills can be trained.
- Start with the cheapest lever that could work, with evals in place: prompt, then RAG, then fine-tune. They stack: a fine-tuned model can still use RAG and a good prompt.
- Fine-tuning rarely fixes factual gaps reliably, costs data, training and re-training whenever the base model changes, and can degrade general ability. Its best case is high-volume narrow tasks where a small tuned model replaces a large prompted one.

## Decision flow

```mermaid
flowchart TD
    S[Output not good enough] --> E{Do you have evals?}
    E -- no --> B[Build a small eval set first]
    E -- yes --> P{Better instructions,<br/>examples, structured output<br/>fix it?}
    P -- yes --> DONE1[Prompting]
    P -- no --> K{Failure = missing or<br/>changing knowledge?}
    K -- yes --> R[RAG<br/>+ citations]
    K -- no --> F{Failure = style, format,<br/>narrow skill, or cost/latency<br/>at high volume?}
    F -- yes --> FT[Fine-tune<br/>often a smaller model]
    F -- no --> M[Try a stronger model<br/>or decompose the task]
    R --> C[Combine as needed]
    FT --> C
```
*Figure: choose by diagnosing the failure type, cheapest lever first.*

## What each lever really does

| | Prompting | RAG | Fine-tuning |
|-|-----------|-----|-------------|
| Changes | Input text | Input text (adds retrieved docs) | Model weights |
| Best for | Task spec, format, tone, few-shot examples, reasoning steps | Private, fresh, large or citable knowledge | Consistent style/format, specialised skill, classification/extraction at scale, shrinking prompts |
| Updating knowledge | Edit prompt | Re-index documents (minutes) | Retrain (hours to days) |
| Citations / provenance | Weak | Natural (return source ids) | None |
| Hallucination on facts | Unchanged | Reduced if retrieval is good | Not reliably reduced; can increase confident errors |
| Access control per user | In prompt | Filter at retrieval ([Metadata Filtering](/chapters/hybrid-search-metadata-filtering)) | Impossible: weights are shared |
| Upfront cost | Lowest | Index + retrieval infra | Data curation + training + eval |
| Per-request cost | Prompt tokens | Prompt + retrieved tokens + retrieval | Often lower (shorter prompt, smaller model) |
| Latency | Base | + retrieval | Base or better |
| Maintenance | Prompt versions | Pipeline freshness | Retrain on model/data change |

## Prompting first

Often underestimated: clear instructions, a few good examples (few-shot), structured outputs ([Structured Outputs & JSON Schema](/chapters/structured-outputs)), step-by-step decomposition, and a stronger base model solve most tasks. Long-context models and [prompt caching](/chapters/prompt-caching-batching) make "put all the documentation in the prompt" a real option for small corpora, with no retrieval stack. Techniques in [Prompt Engineering](/chapters/prompt-engineering).

## RAG when knowledge is the gap

Symptoms: the model does not know your product, policy or data; answers go stale; users need sources; per-tenant permissions. RAG retrieves relevant chunks and puts them in context ([RAG Architecture](/chapters/rag-architecture)). Weaknesses: only as good as retrieval, adds latency and tokens, cannot teach new *skills* or consistent tone by itself ([RAG Failure Modes](/chapters/rag-failure-modes)).

## Fine-tuning when behaviour is the gap

Typical wins:

- **Format and style** the model keeps missing even with examples (strict domain DSL, brand voice).
- **Narrow skills** with abundant labelled examples: classification, extraction, routing, tool-selection.
- **Cost/latency**: distil a large model's good outputs into a small model, cutting per-call cost and prompt length (no 2,000-token instruction block).
- **On-prem/open models** that need task adaptation ([Open-Source Models & Self-Hosting](/chapters/self-hosting-open-models)).

Methods in brief:

| Method | Idea | Notes |
|--------|------|-------|
| Supervised fine-tuning (SFT) | Train on (input, ideal output) pairs | Most common; hundreds to thousands of clean examples often suffice for narrow tasks |
| Parameter-efficient (LoRA/QLoRA) | Train small adapter matrices, freeze base | Cheap, swappable adapters; common for open models |
| Preference tuning (DPO, RLHF-style) | Train on chosen vs rejected outputs | Steering quality and style; needs preference data |
| Distillation | Teacher model generates training data for a student | Cost reduction |
| Provider-hosted fine-tuning | Upload JSONL, get a tuned model id | Available for selected models; check the provider's current list and pricing |

Data format example (chat-style JSONL, shape used by several providers; verify your provider's schema):

```json
{"messages": [{"role": "system", "content": "Classify the ticket."}, {"role": "user", "content": "Refund not received after 10 days"}, {"role": "assistant", "content": "{\"category\":\"billing\",\"urgency\":\"high\"}"}]}
```

```python
import json, random

def split(path: str, seed=7, test_frac=0.15):
    rows = [json.loads(l) for l in open(path)]
    random.Random(seed).shuffle(rows)
    n = int(len(rows) * test_frac)
    return rows[n:], rows[:n]        # train, held-out test; never tune on the test split

def baseline_vs_tuned(test_rows, call_base, call_tuned, metric):
    b = sum(metric(r, call_base(r)) for r in test_rows) / len(test_rows)
    t = sum(metric(r, call_tuned(r)) for r in test_rows) / len(test_rows)
    return {"base_prompted": b, "tuned": t}
```

The comparison that matters is **tuned small model vs best prompted baseline** on a held-out set, plus cost per request, not tuned vs bare model.

## Combining them

- Fine-tune for output format and tool-use discipline, RAG for facts.
- Fine-tune the *retriever* (embedding model or reranker) when retrieval quality is the bottleneck; often a better investment than tuning the generator.
- Fine-tune a small model for routing/classification in front of a large prompted model ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)).

## Real-world examples

- A legal Q&A tool uses RAG over contracts with citations, plus a style prompt; fine-tuning was rejected because contract text changes and users need source links.
- A high-volume ticket classifier fine-tunes a small model on 5k labelled tickets, matching a large prompted model at a fraction of the price and latency.
- A code-assistant vendor tunes on its own edit format so the model reliably emits diffs.

## Trade-offs (summary)

| Situation | Pick |
|-----------|------|
| Prototype, unknown requirements | Prompting + strong model |
| Private docs, frequent updates, citations, per-user access | RAG |
| Strict output format or tone, low volume | Prompting with examples and structured outputs |
| Millions of calls/day, narrow task, labelled data | Fine-tune a small model |
| Both fresh knowledge and a custom skill | RAG + fine-tune |
| Small corpus that fits the context | Long context + prompt caching, no RAG |

## Common pitfalls

- Fine-tuning to "teach facts" and expecting reliable recall.
- Fine-tuning without evals, so you cannot show it beats a good prompt.
- Training on noisy, inconsistent labels: the model learns the noise.
- Leaking test data into training.
- Forgetting maintenance: base model deprecations force retraining.
- Training on sensitive data, then serving it to users without access control (the model can regurgitate it).
- Building RAG when the whole corpus fits in context.

## Interview questions

### Q: When would you choose RAG over fine-tuning?
When the problem is knowledge: private, large, changing or citable, and when access control matters. RAG updates by re-indexing, returns sources and filters per user. Fine-tuning bakes data into shared weights, is slow to update and does not reliably add facts.

### Q: When is fine-tuning the right call?
When you need consistent behaviour a prompt cannot deliver, or a high-volume narrow task where a small tuned model beats the prompted large model on cost and latency, and you have enough clean labelled data and an eval set.

### Q: Can you combine them?
Yes: RAG for facts plus a tuned model for format or tool use; tune the embedder or reranker for retrieval; tune a small router in front of a larger model.

### Q: How do you evaluate a fine-tune?
Held-out set with realistic distribution, compare to the best prompted baseline (not the raw model), check general regressions, measure cost and latency, and monitor online.

## Further reading

- Your provider's fine-tuning guide and supported-model list.
- LoRA and QLoRA papers; Hugging Face PEFT and TRL docs.
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Prompt Engineering](/chapters/prompt-engineering), [Embeddings & Similarity](/chapters/embeddings-similarity), [Eval Datasets & Metrics](/chapters/eval-fundamentals-golden-sets).

## Hands-on practice

Compare prompting, RAG and (optionally) fine-tuning on one small task with the same eval set.

### Setup

Python 3.12+, `uv add openai pydantic`, an API key, and a dataset of 100 examples (for example support tickets with a label; or 30 questions over a small docs folder). Hold out 30 as the test set.

### Steps

1. Build the metric (exact match for labels, or a rubric check for answers) and run a zero-shot prompt on the test set.
2. Improve the prompt with 5 few-shot examples and a schema; rerun.
3. For the docs task, add naive RAG (chunk, embed, top-3) and rerun; for the label task, skip.
4. Prepare the JSONL for fine-tuning with the training split; if you have access and budget, run a small provider fine-tune or a LoRA on a small open model; otherwise stop at validating the file format.
5. Fill a table: accuracy, cost per request, latency for each approach.
6. Write a one-paragraph recommendation with the deciding numbers.

### Done when

- [ ] All approaches are scored on the same held-out set.
- [ ] The table includes cost and latency, not only accuracy.
- [ ] Your recommendation names the failure type (knowledge vs behaviour vs cost) that drove the choice.
- [ ] No training example appears in the test set (check programmatically).

### Stretch

- Add a router that sends easy items to a small model and measure blended cost.
