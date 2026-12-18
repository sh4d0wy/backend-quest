---
title: Retrieval & Reranking
slug: retrieval-reranking
category: ai-rag
order: 3
must: true
xp: 20
summary: Two-stage retrieval, a cheap high-recall first pass followed by a cross-encoder reranker, plus MMR, score fusion and how to measure recall@k and MRR.
readingMinutes: 13
exercises: []
---

## TL;DR

- Retrieval is a **two-stage funnel**: stage 1 (bi-encoder vectors, BM25, or both) fetches ~50 to 200 candidates **fast and with high recall**; stage 2 (a **reranker**, usually a cross-encoder) re-scores them **precisely** and keeps the top 3 to 10.
- Bi-encoders embed query and document **separately** (fast, precomputable). Cross-encoders read **query and document together** (slow, much more accurate).
- Merge several retrievers with **Reciprocal Rank Fusion (RRF)**, which needs ranks, not comparable scores.
- Use **MMR** or dedupe to avoid ten near-identical chunks.
- Measure with **recall@k** (is the gold chunk in the candidates?), **MRR / nDCG** (how high is it?). Rerank cannot recover what stage 1 missed.

## The funnel

```mermaid
flowchart LR
    Q["Query"] --> V["Vector search top 100"]
    Q --> B["BM25 top 100"]
    V --> F["Fuse (RRF) top 50"]
    B --> F
    F --> R["Cross-encoder rerank"]
    R --> T["Top 5 to LLM"]
```
*Figure: wide cheap recall, then narrow expensive precision.*

Why not rerank everything? A cross-encoder runs a model per (query, document) pair: 50 pairs is fine, 5 million is impossible. Why not skip it? Vector similarity is a rough proxy for "answers the question"; rerankers learn relevance directly and routinely lift precision noticeably.

## Bi-encoder vs cross-encoder

| | Bi-encoder (embeddings) | Cross-encoder (reranker) |
|---|---|---|
| Input | Query and doc encoded separately | `[query, doc]` together |
| Doc vectors precomputed | Yes (index time) | No (per query) |
| Cost at query time | One embed + ANN lookup | One forward pass per candidate |
| Accuracy | Good | Better |
| Role | Recall | Precision |

Hosted rerank APIs (Cohere Rerank, Voyage, Jina) and open models (BGE rerankers, `cross-encoder/ms-marco-*`) all fit this slot. Locally with `sentence-transformers`:

```python
from sentence_transformers import CrossEncoder

reranker = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")

def rerank(query: str, candidates: list[str], top_n: int = 5) -> list[tuple[str, float]]:
    scores = reranker.predict([(query, c) for c in candidates])
    ranked = sorted(zip(candidates, scores), key=lambda x: x[1], reverse=True)
    return ranked[:top_n]
```

Pad the pipeline with a score threshold: if even the best reranked score is low, return "no relevant context" instead of forcing the LLM to answer from noise.

## Fusing retrievers: RRF

Cosine similarity and BM25 scores live on different scales, so do not add them. **Reciprocal Rank Fusion** uses only ranks:

```python
def rrf(rankings: list[list[str]], k: int = 60) -> list[str]:
    """rankings: one ordered list of doc ids per retriever, best first."""
    score: dict[str, float] = {}
    for ranking in rankings:
        for rank, doc_id in enumerate(ranking, start=1):
            score[doc_id] = score.get(doc_id, 0.0) + 1.0 / (k + rank)
    return sorted(score, key=score.get, reverse=True)

assert rrf([["a", "b", "c"], ["b", "a", "d"]])[:2] == ["a", "b"]
```

A document ranked well by both lists wins. `k=60` is the common default and rarely needs tuning. Details of hybrid search are in [Metadata Filtering & Hybrid Search](/chapters/hybrid-search-metadata-filtering).

## Diversity: MMR

Top-k often returns the same paragraph from three near-duplicate documents. **Maximal Marginal Relevance** greedily picks the next item that is relevant to the query but dissimilar to what is already chosen:

```python
import numpy as np

def mmr(q: np.ndarray, docs: np.ndarray, k: int = 5, lam: float = 0.7) -> list[int]:
    """Vectors must be L2-normalised. lam=1 is pure relevance, lam=0 pure diversity."""
    sims_q = docs @ q
    chosen: list[int] = []
    candidates = list(range(len(docs)))
    while candidates and len(chosen) < k:
        def score(i: int) -> float:
            redundancy = max((docs[i] @ docs[j] for j in chosen), default=0.0)
            return lam * sims_q[i] - (1 - lam) * redundancy
        best = max(candidates, key=score)
        chosen.append(best)
        candidates.remove(best)
    return chosen
```

## Measuring retrieval

Build a small labelled set: question plus the id(s) of the chunk(s) that answer it.

```python
def recall_at_k(results: list[list[str]], gold: list[set[str]], k: int) -> float:
    hits = sum(1 for r, g in zip(results, gold) if g & set(r[:k]))
    return hits / len(gold)

def mrr(results: list[list[str]], gold: list[set[str]]) -> float:
    total = 0.0
    for r, g in zip(results, gold):
        for rank, doc_id in enumerate(r, start=1):
            if doc_id in g:
                total += 1 / rank
                break
    return total / len(gold)
```

Track recall@50 for stage 1 (the ceiling for everything after), then recall@5 / MRR after reranking.

## Real-world examples

- **Docs search**: BM25 catches exact error codes ("E1043") that embeddings blur; vectors catch paraphrases; RRF merges both; a reranker orders the final 5.
- **E-commerce Q&A**: filters (brand, in-stock) applied inside the vector query, then reranked by a cross-encoder fine-tuned on click data.
- **Latency-sensitive chat**: rerank only when the first-stage score margin is small, skip it otherwise.

## Trade-offs

- **Candidate count**: more candidates raise recall but linearly raise rerank latency and cost.
- **Hosted vs self-hosted reranker**: API is easy but adds a network hop and data egress; local GPU/CPU models add ops work.
- **top-n to the LLM**: fewer chunks mean cheaper, faster, less distracting; too few miss multi-part answers.
- **Fine-tuning a reranker** on your clicks/labels beats generic ones but needs data and evaluation discipline.

## Common pitfalls

- Reranking before you have good recall: fix stage 1 first (check recall@50).
- Summing raw BM25 and cosine scores.
- Truncating documents silently: cross-encoders have a max length (often 512 tokens), so long chunks lose their tail.
- No threshold, so irrelevant context always reaches the prompt.
- Evaluating by eye on five queries.

## Interview questions

### Q: Why two stages instead of one better embedding model?
Embeddings must be computed once per document independently of the query, which limits accuracy. Cross-encoders see query and document jointly, which is more accurate but cannot be precomputed or run over millions of docs. The funnel gets recall cheaply and precision where it matters.

### Q: Explain Reciprocal Rank Fusion and why use it.
It scores each doc as the sum of `1/(k + rank)` across retrievers. It ignores raw scores (incomparable between BM25 and cosine), is parameter-light, and rewards agreement between retrievers.

### Q: Reranking made results worse. Why might that be?
Gold chunk not in candidates (recall problem), documents truncated beyond reranker max length, domain mismatch of the reranker, or chunk text lacking context so the pair looks irrelevant. Compare recall@N before and after on a labelled set.

### Q: What is MMR for?
Reducing redundancy in the final set so the context covers more distinct information, controlled by a relevance/diversity weight.

### Q: Which metrics do you use for retrieval?
recall@k (coverage), MRR (position of first hit), nDCG (graded relevance), plus precision@k when context budget is tight.

## Further reading

- Cormack et al., *Reciprocal Rank Fusion outperforms Condorcet* (2009).
- Carbonell & Goldstein, *The Use of MMR* (1998).
- Sentence-Transformers docs on cross-encoders and retrieve-and-rerank.
- Related chapters: [Embeddings & Similarity](/chapters/embeddings-similarity), [Vector Search Algorithms](/chapters/ann-hnsw-ivf), [Query Rewriting & HyDE](/chapters/query-rewriting-hyde), [RAG Failure Modes](/chapters/rag-failure-modes).

## Hands-on practice

Add a reranker to a retrieval pipeline and prove with numbers that it helps (or does not). The goal is to separate stage-1 recall from stage-2 precision.

### Setup

Python 3.12+, `uv add sentence-transformers rank-bm25 numpy`. Use the corpus and question set from [RAG Architecture](/chapters/rag-architecture) practice (at least 15 labelled questions).

### Steps

1. Build two retrievers: BM25 (`rank_bm25.BM25Okapi` over whitespace-tokenized chunks) and vector cosine search.
2. Compute recall@10 for each alone, then for the RRF fusion above.
3. Rerank the fused top 30 with `CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")`.
4. Compute recall@3 and MRR before and after reranking.
5. Add a score threshold and list the questions where the pipeline now says "no context".

### Done when

- [ ] You have a table: BM25, vector, RRF, RRF+rerank with recall@k and MRR.
- [ ] You found at least one query where the retrievers disagree and RRF helped.
- [ ] You can say whether failures are stage 1 or stage 2.
- [ ] You measured added latency of the reranker per query.

### Stretch

Implement `mmr` and show it removes near-duplicate chunks from the final 5.
