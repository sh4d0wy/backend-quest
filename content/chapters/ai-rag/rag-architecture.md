---
title: RAG Architecture
slug: rag-architecture
category: ai-rag
order: 1
must: true
xp: 20
summary: The two pipelines of Retrieval-Augmented Generation (offline indexing, online query), what each stage does, and when RAG beats fine-tuning or a long context window.
readingMinutes: 14
exercises: []
---

## TL;DR

- **RAG** = at question time, **retrieve** relevant text from your own data and put it in the prompt so the model **generates** an answer grounded in it.
- It solves three LLM limits: knowledge is **stale** (training cutoff), **private data** is not in the weights, and the model **hallucinates** when it does not know.
- Two pipelines: **indexing (offline)**: load, clean, chunk, embed, store. **Query (online)**: rewrite, retrieve, rerank, assemble context, generate, cite.
- RAG is a **search problem first**: most bad answers are bad retrieval, not a bad model. Measure retrieval separately from generation.
- Prefer RAG over fine-tuning for **facts** (cheap to update, citable, access-controllable); fine-tune for **behavior/style/format**.

## Why RAG exists

An LLM only knows what was in its training data, frozen at a cutoff, and it will confidently invent plausible text when asked about things it never saw (your wiki, last week's incident, a customer's contract). Three ways to give it knowledge:

| Approach | Good for | Weak at |
|----------|----------|---------|
| Prompt stuffing (whole corpus in the context window) | Tiny corpora, one-off analysis | Cost and latency per call, "lost in the middle", hard limits |
| Fine-tuning | Tone, format, domain vocabulary, skills | Facts go stale, no citations, can't enforce per-user access, retraining cost |
| **RAG** | Large/changing/private knowledge, citations, ACLs | Needs a retrieval system; quality bounded by retrieval |

## The two pipelines

```mermaid
flowchart LR
    subgraph Indexing["Indexing (offline, batch or streaming)"]
        S["Sources: docs, wiki, tickets, code"] --> L["Load + clean"]
        L --> C["Chunk"]
        C --> E["Embed"]
        E --> V[("Vector DB + metadata + keyword index")]
    end
    subgraph Query["Query (online, per request)"]
        Q["User question"] --> R["Rewrite / expand"]
        R --> RT["Retrieve top-k"]
        RT --> RR["Rerank top-n"]
        RR --> A["Assemble context + citations"]
        A --> G["LLM generate"]
        G --> O["Answer with sources"]
    end
    V --> RT
```
*Figure: indexing builds the searchable store ahead of time; the query path searches it and feeds the best chunks to the model.*

Each stage has its own chapter: [chunking](/chapters/chunking-strategies), [retrieval and reranking](/chapters/retrieval-reranking), [query rewriting](/chapters/query-rewriting-hyde), [context assembly](/chapters/context-assembly-citations), [ingestion](/chapters/rag-ingestion-freshness). Storage: [embeddings](/chapters/embeddings-similarity), [vector databases](/chapters/vector-db-comparison).

## A minimal RAG in Python

The point is the shape, not the library. `embed`, `search` and `llm` are the three seams you will swap.

```python
from dataclasses import dataclass

@dataclass
class Chunk:
    id: str
    text: str
    source: str

def embed(texts: list[str]) -> list[list[float]]:
    """Call your embedding provider; returns one vector per text."""
    raise NotImplementedError

def search(query_vec: list[float], k: int) -> list[Chunk]:
    """Nearest-neighbour lookup in your vector store."""
    raise NotImplementedError

def llm(system: str, user: str) -> str:
    """Call your chat model."""
    raise NotImplementedError

SYSTEM = (
    "Answer using ONLY the context. Cite sources as [id]. "
    "If the context does not contain the answer, say you don't know."
)

def answer(question: str, k: int = 5) -> str:
    qvec = embed([question])[0]
    chunks = search(qvec, k)
    context = "\n\n".join(f"[{c.id}] ({c.source})\n{c.text}" for c in chunks)
    return llm(SYSTEM, f"Context:\n{context}\n\nQuestion: {question}")
```

Real systems add: a keyword index ([hybrid search](/chapters/hybrid-search-metadata-filtering)), a reranker, ACL filters, caching, streaming, and evals.

## Where quality is won or lost

```mermaid
flowchart TD
    A["Wrong answer"] --> B{"Was the right chunk in the index?"}
    B -- no --> C["Ingestion / chunking / parsing problem"]
    B -- yes --> D{"Was it in the top-k retrieved?"}
    D -- no --> E["Retrieval problem: embeddings, hybrid, filters, query rewrite"]
    D -- yes --> F{"Did the model use it correctly?"}
    F -- no --> G["Generation problem: prompt, context order, model, too much noise"]
    F -- yes --> H["Data itself wrong or ambiguous"]
```
*Figure: debug RAG by walking the pipeline backwards; the first "no" is the failing stage.*

This is why the standard metrics are split: **retrieval** (recall@k, MRR) vs **generation** (faithfulness, answer relevance). See [RAG failure modes](/chapters/rag-failure-modes) and the Evals category.

## Real-world examples

- **Support bot**: index help-center articles and resolved tickets; answer with links to the article. Freshness matters (product changes weekly) so ingestion is incremental.
- **Internal engineering assistant**: index design docs, runbooks, and code. Needs per-team ACLs on every chunk, enforced at retrieval time, not in the prompt.
- **Legal/contract Q&A**: citations are mandatory, so chunks carry page/section metadata and the answer must quote.
- **Code review assistant**: retrieve the repo's conventions and related files so comments reflect local standards (see the AI Code Review category).

## Trade-offs

- **Chunk size / top-k**: more context raises recall but adds noise, cost and latency, and the model may ignore the middle.
- **Latency budget**: embedding + vector search + rerank + generation adds up; each stage is a candidate for caching or parallelism.
- **Freshness vs cost**: re-embedding everything is expensive; incremental, hash-based ingestion is cheap but needs care.
- **Simplicity vs capability**: naive RAG handles single-hop lookups; multi-hop or aggregate questions need [advanced RAG](/chapters/advanced-rag).

## Common pitfalls

- Skipping evals and judging by a handful of demo questions.
- Embedding the whole document as one vector, or tiny fragments with no context.
- Letting retrieval ignore permissions: **the model will happily reveal what you retrieve**.
- Prompting "use the context" without an explicit "say you don't know", so the model fills gaps from its own memory.
- Treating retrieved text as trusted: documents can contain instructions (indirect prompt injection; see the Guardrails category).

## Interview questions

### Q: Why use RAG instead of fine-tuning to add company knowledge?
Facts change and must be citable and access-controlled. RAG updates by re-indexing a document, shows its sources, and can filter per user at query time. Fine-tuning bakes knowledge into weights: costly to update, no provenance, no per-user control, and models still hallucinate. Fine-tune for style, format or task skill; use RAG for knowledge. Often both.

### Q: Walk me through a RAG system end to end.
Offline: parse documents, clean, chunk with metadata, embed, store in a vector DB (plus keyword index). Online: optionally rewrite the query, retrieve top-k (hybrid), rerank to top-n, assemble a prompt with numbered sources, generate with an instruction to answer only from context and cite, then validate/stream. Mention evals and observability.

### Q: Answers are wrong. How do you debug?
Split retrieval from generation. Log retrieved chunks per request. Check whether the gold chunk exists in the index, whether it was in top-k, and whether the model used it. Fix the first failing stage; build a labelled question set so you can measure recall@k and faithfulness after each change.

### Q: When is long context better than RAG?
Small, stable corpora, or when the task needs the whole document (summarizing one contract). RAG wins on large corpora, cost per query, freshness, citations and ACLs. Long context also suffers from position effects and per-call cost.

### Q: How do you handle access control in RAG?
Store ACL metadata (tenant, groups) with each chunk and apply it as a filter in the retrieval query, before anything reaches the prompt. Never rely on the model to withhold retrieved content.

## Further reading

- Lewis et al., *Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks* (2020), the paper that named it.
- Related chapters: [Embeddings & Similarity](/chapters/embeddings-similarity), [Chunking Strategies](/chapters/chunking-strategies), [Retrieval & Reranking](/chapters/retrieval-reranking), [RAG Failure Modes](/chapters/rag-failure-modes), [How LLMs Work](/chapters/how-llms-work).

## Hands-on practice

Build the smallest end-to-end RAG over a folder of Markdown files and prove it can say "I don't know". The goal is to see all stages and to log what was retrieved.

### Setup

Python 3.12+, `uv init rag-lab && cd rag-lab && uv add numpy`, plus one embedding provider SDK and one chat model SDK of your choice (or a local model via Ollama). Put 10 to 20 Markdown files in `docs/`.

### Steps

1. Write `load()` that reads every `docs/*.md` and splits on blank lines into chunks of roughly 800 characters, keeping `source` and an incremental `id`.
2. Embed all chunks once and store vectors in a NumPy array saved to disk next to a JSON list of chunk metadata.
3. Implement `search(query, k)` with cosine similarity (normalize vectors, dot product) and print the scores.
4. Implement `answer()` using the system prompt above and numbered sources.
5. Write 8 test questions: 6 answerable from your docs and 2 not answerable. Print question, retrieved chunk ids, and the answer.
6. Change `k` from 1 to 3 to 8 and observe how answers and cost change.

### Done when

- [ ] All 6 answerable questions cite a chunk id that really contains the answer.
- [ ] Both unanswerable questions get "I don't know" instead of an invented answer.
- [ ] You log retrieved chunk ids for every request.
- [ ] You can name which stage to inspect first when an answer is wrong.

### Stretch

Add a `tenant` field to chunks and filter by it inside `search`; show that a user from tenant B can never see tenant A's text.
