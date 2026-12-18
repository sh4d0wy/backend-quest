---
title: Query Rewriting & HyDE
slug: query-rewriting-hyde
category: ai-rag
order: 4
must: false
xp: 10
summary: "Fixing the query before retrieval: conversational rewriting, multi-query expansion, step-back prompting, HyDE (hypothetical answers) and routing, with their latency and cost."
readingMinutes: 11
exercises: []
---

## TL;DR

- Users do not write good search queries. They write "what about the second one?" or "it keeps failing". **Query transformation** turns the raw input into something retrievable.
- Core techniques: **condense** chat history into a standalone question, **multi-query** (several paraphrases, fuse results), **step-back** (ask a more general question), **HyDE** (embed a generated hypothetical answer instead of the question), **decomposition** (split a compound question), and **routing** (choose index/tool).
- Each costs an extra LLM call (latency, money) and can **drift** from user intent. Use only where retrieval evals show a gain.

## Why rewrite

Embedding search matches **meaning in the same shape**. Questions and answers often look different ("How do I reset 2FA?" vs a paragraph describing a recovery-code flow), and chat follow-ups carry meaning in earlier turns.

```mermaid
flowchart LR
    U["Raw user turn + history"] --> C["Condense to standalone question"]
    C --> X{"Transform"}
    X --> M["Multi-query"]
    X --> H["HyDE"]
    X --> S["Step-back"]
    X --> D["Decompose"]
    M --> R["Retrieve (each variant)"]
    H --> R
    S --> R
    D --> R
    R --> F["Fuse + rerank"]
```
*Figure: one or more query transformations feed retrieval; results are fused before reranking.*

## 1. Condense chat history

The most valuable and cheapest fix. Given history plus the latest turn, produce one standalone question.

```python
CONDENSE = """Rewrite the user's last message as a standalone search query.
Resolve pronouns and references using the conversation. Output only the query.

Conversation:
{history}

Last message: {message}"""

def condense(llm, history: list[tuple[str, str]], message: str) -> str:
    if not history:
        return message
    hist = "\n".join(f"{role}: {text}" for role, text in history[-6:])
    return llm(CONDENSE.format(history=hist, message=message)).strip()
```

Use a small, fast model and a hard timeout; fall back to the raw message on failure.

## 2. Multi-query expansion

Ask for 3 to 5 paraphrases or sub-aspects, retrieve for each, then fuse with RRF ([Retrieval & Reranking](/chapters/retrieval-reranking)). Improves recall for vague or vocabulary-mismatched questions; multiplies retrieval load by N.

## 3. HyDE (Hypothetical Document Embeddings)

Generate a plausible answer with the LLM, **embed that**, and search with it. The fake answer need not be correct; it just lives in the same "answer-shaped" region of embedding space as real passages.

```python
def hyde_search(llm, embed, search, question: str, k: int = 20):
    fake = llm(f"Write a short passage that answers this question as documentation would:\n{question}")
    return search(embed([fake])[0], k)
```

Good for short, abstract queries against dense documentation. Risks: the model hallucinates in a wrong direction (so combine the HyDE and original-query results), and it adds a full generation to the critical path.

## 4. Step-back and decomposition

- **Step-back**: "Why does my p99 spike after deploys?" also searches "causes of latency spikes after deployment". Retrieves background principles.
- **Decomposition**: "Compare pricing and rate limits of plan A vs B" becomes four sub-queries; answer each, then synthesize. This is the doorway to [multi-hop and agentic RAG](/chapters/advanced-rag).

## 5. Routing and metadata extraction

Let the LLM (or a small classifier) pick the **index** (docs vs tickets vs code) and extract **filters** from the text ("last quarter", "for Android"). Use structured output so the result is machine-checked:

```python
from pydantic import BaseModel, Field
from typing import Literal

class Plan(BaseModel):
    query: str = Field(description="standalone search query")
    index: Literal["docs", "tickets", "code"]
    platform: Literal["ios", "android", "web"] | None = None
```

See [Structured Outputs](/chapters/structured-outputs). Validate the filters against known values; never pass model text straight into a database query.

## Real-world examples

- **Support chat**: condensing alone fixed most "what about the pro plan?" follow-up failures.
- **Dev docs search**: multi-query catches both "rate limit" and "throttling" wording.
- **Analytics assistant**: routing sends metrics questions to a SQL tool and policy questions to the document index.

## Trade-offs

| Technique | Gain | Cost / risk |
|-----------|------|-------------|
| Condense | Fixes follow-ups | +1 small LLM call |
| Multi-query | Recall on vague queries | N retrievals, more fusion noise |
| HyDE | Abstract queries | Generation latency, hallucinated drift |
| Decomposition | Compound questions | Many calls, orchestration complexity |
| Routing | Right data source | Misrouting loses the answer silently |

Latency is the real budget: every rewrite sits **before** retrieval and before streaming can start.

## Common pitfalls

- Rewriting everything by default without measuring; sometimes the raw query is best.
- Letting the rewrite change meaning (dropping a negation, an ID or an error code). Keep identifiers verbatim; consider also searching the original.
- Unbounded history stuffed into the rewriter.
- No fallback when the rewrite call fails or times out.
- Logging only the final answer; log original query, rewritten query, and retrieved ids.

## Interview questions

### Q: What is HyDE and when does it help?
Embed an LLM-written hypothetical answer rather than the question, because answers resemble documents more than questions do. It helps abstract or short queries; it costs a generation and can drift, so blend with the original query.

### Q: How do you handle follow-up questions in a RAG chatbot?
Condense history plus the new message into a standalone query before retrieval, resolving references, and keep the original conversation for the final generation step.

### Q: How would you know a rewrite step is worth it?
A/B on a labelled set: recall@k and answer quality with and without it, plus latency and cost deltas. Keep it only if the gain beats the cost.

### Q: What can go wrong with LLM-generated filters?
Wrong or hallucinated filter values silently exclude the answer. Constrain with enums/schema, validate, and fall back to unfiltered search when results are empty.

## Further reading

- Gao et al., *Precise Zero-Shot Dense Retrieval without Relevance Labels* (HyDE, 2022).
- Zheng et al., *Take a Step Back* (2023).
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Retrieval & Reranking](/chapters/retrieval-reranking), [Advanced RAG](/chapters/advanced-rag), [Prompt Engineering](/chapters/prompt-engineering).

## Hands-on practice

Measure whether query rewriting actually improves retrieval on conversational questions. The goal is an A/B table rather than a guess.

### Setup

Python 3.12+, your retrieval code from earlier practice, one chat-model SDK. Write 10 two-turn conversations where the second turn depends on the first ("And for the enterprise plan?").

### Steps

1. Record for each conversation the gold chunk id for the second turn.
2. Baseline: retrieve with the raw second turn only; compute hit@5.
3. Implement `condense()`; retrieve with the rewritten query; compute hit@5.
4. Implement HyDE; compute hit@5 for HyDE alone and for HyDE fused with the original via RRF.
5. Log latency of each variant.

### Done when

- [ ] You have a table: raw, condensed, HyDE, HyDE+raw with hit@5 and added latency.
- [ ] You found one case where a rewrite hurt and can explain why.
- [ ] A failing rewrite call falls back to the raw query.
- [ ] You log original and rewritten queries.

### Stretch

Add a multi-query variant (3 paraphrases, RRF) and compare recall and cost.
