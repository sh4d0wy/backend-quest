---
title: Metadata Filtering & Hybrid Search (BM25 + Vectors)
slug: hybrid-search-metadata-filtering
category: ai-embeddings-vector-db
order: 4
must: true
xp: 20
summary: Combine keyword search (BM25) with vector similarity and apply metadata filters so retrieval handles both meaning and exact terms, within the right permissions.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Dense (vector) search** matches meaning but misses exact tokens (error codes, SKUs, names). **Sparse/lexical search (BM25)** matches exact terms but misses paraphrases. **Hybrid search** runs both and fuses the rankings.
- Fuse with **Reciprocal Rank Fusion (RRF)**: `score(d) = sum over lists of 1 / (k + rank)`, typically `k = 60`. It needs only ranks, so no score normalization.
- **Metadata filtering** restricts candidates by attributes (tenant, language, date, doc type, ACL). It is both a relevance tool and a **security control**.
- Filtering interacts with ANN: **pre-filter**, **post-filter**, or **filter-aware traversal** give different recall and latency. Know what your database does.
- A **reranker** (cross-encoder) over the fused top 50-100 is usually the next biggest quality gain ([retrieval and reranking](/chapters/retrieval-reranking)).

## Why hybrid

```mermaid
flowchart LR
  Q["Query: 'error E1042 refund'"] --> D[Dense retriever]
  Q --> S[BM25 retriever]
  D --> F[Fusion: RRF]
  S --> F
  F --> R[Reranker optional]
  R --> T[Top-k context]
```

*Figure: two retrievers with different strengths feed a fusion step, then an optional reranker picks the final top-k.*

| Query | Dense wins | BM25 wins |
|-------|------------|-----------|
| "how do I get my money back" | finds "refund policy" | misses (no word overlap) |
| "ERR_CODE_E1042" | embeds as noise | exact token hit |
| "John Whitaker invoices" | weak on names | strong |
| "can't sign in" | paraphrase to "login problems" | partial |

**BM25** scores a document by query-term frequency with saturation and length normalization, weighted by inverse document frequency (rare terms matter more). Parameters `k1` (about 1.2) and `b` (about 0.75) are standard defaults.

## Implementation sketch

```python
# pip install rank-bm25 sentence-transformers numpy
import re
import numpy as np
from rank_bm25 import BM25Okapi
from sentence_transformers import SentenceTransformer

docs = [
    {"id": 0, "tenant": "acme", "text": "Refund policy: money back within 30 days."},
    {"id": 1, "tenant": "acme", "text": "Error E1042 means the payment gateway timed out."},
    {"id": 2, "tenant": "globex", "text": "Shipping takes 3 to 5 business days."},
]
tok = lambda s: re.findall(r"\w+", s.lower())
bm25 = BM25Okapi([tok(d["text"]) for d in docs])
model = SentenceTransformer("all-MiniLM-L6-v2")
D = model.encode([d["text"] for d in docs], normalize_embeddings=True)

def rrf(rank_lists: list[list[int]], k: int = 60) -> list[int]:
    scores: dict[int, float] = {}
    for ranks in rank_lists:
        for pos, doc_id in enumerate(ranks):          # pos 0 = best
            scores[doc_id] = scores.get(doc_id, 0.0) + 1.0 / (k + pos + 1)
    return sorted(scores, key=scores.get, reverse=True)

def hybrid(query: str, tenant: str, k: int = 3) -> list[dict]:
    allowed = [d["id"] for d in docs if d["tenant"] == tenant]         # PRE-filter
    sparse = bm25.get_scores(tok(query))
    dense = D @ model.encode([query], normalize_embeddings=True)[0]
    by_bm25 = sorted(allowed, key=lambda i: -sparse[i])
    by_dense = sorted(allowed, key=lambda i: -dense[i])
    return [docs[i] for i in rrf([by_bm25, by_dense])[:k]]

print(hybrid("E1042 error", "acme"))
```

Production systems do this inside the database: Postgres full-text (`tsvector`, `ts_rank`) plus pgvector (note `ts_rank` is not true BM25; extensions or Elasticsearch/OpenSearch give BM25), Qdrant sparse vectors with fusion (RRF) via its query API, Weaviate's built-in hybrid query with an `alpha` weight between BM25 and vector, and Elasticsearch/OpenSearch combining `match` and `knn`. Check the current API of your engine.

Alternative to RRF: weighted score fusion `alpha * dense_norm + (1 - alpha) * bm25_norm`, which needs score normalization and tuning per corpus. RRF is the robust default.

## Metadata filtering

Attach structured fields to each chunk at ingest: `tenant_id`, `source`, `doc_type`, `language`, `created_at`, `version`, `acl_groups`. Then constrain searches: `tenant_id = X AND doc_type IN (...) AND created_at > ...`.

```mermaid
flowchart TD
  A[Filtered ANN query] --> B{Strategy}
  B -->|Post-filter| C["Search top-k, drop non-matching: may return fewer than k"]
  B -->|Pre-filter + exact scan| D["Filter first, brute-force small set: exact but slow if large"]
  B -->|Filter-aware graph traversal| E["Check filter during search: fast, best recall"]
```

*Figure: how a filter is applied decides whether you get k relevant, permitted results.*

Gotchas:

- **Post-filtering** after top-k ANN can leave 0 to 3 results when the filter is selective (a tenant owning 0.1% of data). Over-fetch or use a database with filter-aware search.
- **Very selective filters** are often faster as an exact scan over the filtered rows. Postgres planners can choose between index and scan; in pgvector, filtered HNSW can return fewer results than `LIMIT` unless you raise `ef_search` or use iterative scans (check your pgvector version's docs).
- **Index the metadata** (payload indexes in Qdrant, B-tree/GIN in Postgres) or filters become scans.
- **Security**: apply ACL filters at query time inside the retrieval layer, derived from the authenticated user, never from the prompt. Do not retrieve documents the user cannot see and rely on the model to hide them ([prompt injection](/chapters/prompt-injection-jailbreaks)).

```sql
-- Postgres: filter + vector search, with a covering metadata index
CREATE INDEX docs_tenant_idx ON docs (tenant_id, doc_type);
SELECT id, body
FROM docs
WHERE tenant_id = $1 AND doc_type = ANY($2)
ORDER BY embedding <=> $3
LIMIT 10;
```

## Real-world examples

- **Internal knowledge assistant**: hybrid improved recall@5 from 0.71 (dense only) to 0.86 on a set including error codes and policy numbers; reranking took it to 0.91 (illustrative figures from a typical enterprise eval).
- **Multi-tenant SaaS**: every vector query includes `tenant_id` from the session token; a test suite asserts that a user from tenant A can never retrieve tenant B's chunk.
- **News/search app**: recency filter plus a time-decay boost keeps old articles from dominating.

## Trade-offs

- Hybrid costs two retrievals and a fusion step (latency, infra) for a robust quality gain; usually worth it.
- Heavy filters vs recall: very selective filters can break ANN recall unless the engine is filter-aware.
- RRF is simple and robust; weighted fusion can beat it when tuned but is fragile.
- Per-tenant collections give isolation and easy deletes; one shared collection with filters is simpler to operate at scale.

## Common pitfalls

- Using dense-only retrieval and being surprised by failures on IDs and codes.
- Fusing raw scores from different scales (cosine 0.8 vs BM25 12.3).
- Applying permissions after retrieval or in the prompt.
- No payload/metadata indexes, so filtering is slow.
- Stale metadata (document moved tenants or permissions changed but chunks not updated).
- Tokenizing differently at index and query time for BM25.

## Interview questions

### Q: Why hybrid search?
Dense retrieval captures semantics but is unreliable for exact tokens; BM25 is the reverse. Fusing them covers both and is more robust across query types.

### Q: How does reciprocal rank fusion work?
Each document gets `1/(k+rank)` from every list it appears in, summed across lists; documents ranked well by several retrievers rise. It uses ranks only, so no score normalization, with `k` around 60 damping the influence of top ranks.

### Q: Pre-filter vs post-filter in vector search?
Pre-filtering restricts the candidate set before or during search, so you get k permitted results but may be slower or need filter-aware indexes. Post-filtering is simple but can return fewer than k, harming recall under selective filters.

### Q: How do you enforce document-level access control in RAG?
Attach ACL metadata at ingest, derive the user's groups from authenticated identity server-side, and filter inside the retrieval query. Never depend on the model to withhold content it received.

### Q: What comes after hybrid retrieval to improve quality?
A cross-encoder reranker on the top 50-100 candidates, then context assembly and citations. Also query rewriting and better chunking.

## Further reading

- Cormack et al., "Reciprocal Rank Fusion outperforms Condorcet and individual rank learning methods".
- Robertson and Zaragoza, "The Probabilistic Relevance Framework: BM25 and Beyond".
- Qdrant, Weaviate, Elasticsearch and pgvector docs on hybrid and filtered search.

## Hands-on practice

Show where dense, BM25 and hybrid each win, and enforce a tenant filter.

### Setup

- Python 3.12+, `pip install rank-bm25 sentence-transformers numpy`.
- About 50 short documents across 2 tenants, including 5 containing codes like `E1042` and 5 paraphrase-only matches.

### Steps

1. Implement dense-only, BM25-only and hybrid (RRF) retrieval as in the sketch.
2. Write 20 queries: 7 exact-term, 7 paraphrase, 6 mixed. Record the expected document for each.
3. Compute recall@3 for each method per query type and tabulate.
4. Try weighted fusion (min-max normalized) with alpha 0.3, 0.5, 0.7 and compare with RRF.
5. Add a test that a tenant-A query never returns a tenant-B document, including when the best match is in tenant B.

### Done when

- [ ] Your table shows dense winning paraphrases, BM25 winning exact terms, and hybrid close to the best on both.
- [ ] RRF versus weighted fusion is compared with numbers.
- [ ] The tenant isolation test passes and fails if you remove the filter.
- [ ] You can explain pre- versus post-filtering with an example from your data.
