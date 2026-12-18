---
title: Embeddings & Similarity
slug: embeddings-similarity
category: ai-embeddings-vector-db
order: 1
must: true
xp: 20
summary: An embedding maps text (or images) to a vector so that semantically similar items are close; similarity metrics like cosine measure that closeness.
readingMinutes: 20
exercises: []
---

## TL;DR

- An **embedding model** turns an input into a fixed-length vector (for example 384, 768, 1024 or 1536 numbers). Inputs with similar meaning land near each other in that space.
- Closeness is measured with **cosine similarity**, **dot product** or **Euclidean (L2) distance**. For L2-normalized vectors, all three give the same ranking.
- Embeddings power semantic search, RAG retrieval, clustering, deduplication, recommendations and classification with few labels.
- You must use the **same model** for documents and queries. Switching models means re-embedding everything.
- Anthropic does not offer its own embedding model; it points to providers such as Voyage AI. Common choices: OpenAI `text-embedding-3-*`, Voyage, Cohere, Google, and open models via `sentence-transformers` (BGE, E5, GTE, MiniLM).
- Embeddings find "related", not "true". They are weak on exact identifiers, negation, numbers and rare keywords, which is why [hybrid search](/chapters/hybrid-search-metadata-filtering) exists.

## The idea

```mermaid
flowchart LR
  A["'How do I reset my password?'"] --> M[Embedding model]
  B["'Forgot login credentials'"] --> M
  C["'Best pizza in Rome'"] --> M
  M --> VA[vec A]
  M --> VB[vec B]
  M --> VC[vec C]
  VA -. close .- VB
  VA -. far .- VC
```

*Figure: paraphrases map to nearby vectors even without shared words; unrelated text maps far away.*

An embedding model is trained with a contrastive objective: pull related pairs (query and relevant passage, paraphrases) together, push unrelated pairs apart. The dimensions have no human-readable meaning; only distances matter.

## Similarity metrics

| Metric | Formula | Range | Notes |
|--------|---------|-------|-------|
| Cosine similarity | `a.b / (|a||b|)` | -1 to 1 | Ignores vector length; the default for text |
| Dot product | `a.b` | unbounded | Equals cosine if vectors are unit length; faster |
| Euclidean (L2) | `sqrt(sum (a-b)^2)` | 0 to inf | Distance (smaller = closer); same ranking as cosine on unit vectors |

Rule: **normalize once at ingest** and use dot product (or the database's inner-product operator) everywhere. Check your model card: many models already return normalized vectors.

```python
# pip install sentence-transformers numpy
import numpy as np
from sentence_transformers import SentenceTransformer

model = SentenceTransformer("all-MiniLM-L6-v2")      # 384 dimensions, runs on CPU

docs = [
    "Reset your password from the account settings page.",
    "Our refund policy lasts 30 days.",
    "The Colosseum is a landmark in Rome.",
]
D = model.encode(docs, normalize_embeddings=True)    # shape (3, 384), unit length
q = model.encode(["I forgot my login"], normalize_embeddings=True)[0]

scores = D @ q                                       # cosine, since normalized
for i in np.argsort(-scores):
    print(round(float(scores[i]), 3), docs[i])
```

Brute-force search like this is exact and fine up to roughly hundreds of thousands of vectors; beyond that you need an ANN index ([ANN, HNSW, IVF](/chapters/ann-hnsw-ivf)).

## Using a hosted embedding API

```python
# pip install openai   (shown for the embeddings call only; Anthropic has no embedding endpoint)
from openai import OpenAI

oai = OpenAI()
resp = oai.embeddings.create(
    model="text-embedding-3-small",
    input=["first text", "second text"],
    dimensions=512,                    # text-embedding-3 models allow shortening the vector
)
vectors = [d.embedding for d in resp.data]
```

Look at the model's page for dimensions, max input tokens, price, and whether it expects a **prefix or task type** (many retrieval models want `query:` vs `passage:` prefixes, or an `input_type` of query/document). Forgetting this silently lowers quality.

## Choosing a model

| Factor | What to check |
|--------|---------------|
| Quality on your domain | Run your own retrieval eval (recall@k) on 50-200 real queries; public MTEB scores are a shortlist |
| Dimensions | More = better recall, more storage and slower search; some models support Matryoshka truncation |
| Max input length | Longer chunks need models with bigger windows; also dictates [chunking](/chapters/chunking-strategies) |
| Language | Multilingual models for non-English corpora |
| Cost and latency | API price per million tokens vs self-hosted GPU/CPU |
| Privacy | Hosted API sends your text out; local models do not |
| Domain | Code, legal, medical: specialized models exist |

Storage math: 1M vectors at 1536 float32 dims = `1e6 * 1536 * 4 B` about 6.1 GB, before index overhead. Halving dimensions or using float16 or quantization cuts this.

## Real-world examples

- **Help-center search**: query embedding versus pre-embedded articles beats keyword search on paraphrased questions ("cannot sign in" finds "reset credentials").
- **Duplicate ticket detection**: nightly job embeds new tickets and flags those above 0.9 cosine to an open ticket, linking them for agents.
- **Few-shot selection**: choose the 5 labelled examples most similar to the incoming input for the prompt (dynamic few-shot).
- **Clustering feedback**: embed 100k survey comments, run k-means, label clusters with an LLM.

## Trade-offs

- **High dimensions**: better nuance, costlier. Test truncation (for example 1536 to 512) on your eval before paying for the full size.
- **Hosted vs local**: API is easy and strong; local is private, cheap at volume, but you operate it.
- **General vs fine-tuned**: fine-tuning an embedding model on your query/document pairs can help a lot on specialized jargon, at the cost of data work and re-indexing.
- **Re-embedding cost**: model upgrades require re-embedding the corpus; version vectors by model name.

## Common pitfalls

- Mixing vectors from different models or versions in one index.
- Not normalizing, then using dot product on unnormalized vectors, which favors long or "loud" vectors.
- Exceeding the model's input limit; text is silently truncated by some APIs, losing the end of the chunk.
- Ignoring query/passage prefixes.
- Trusting cosine thresholds across models: "0.8" means different things per model. Calibrate on labelled pairs.
- Expecting embeddings to capture negation or exact matches ("not refundable" vs "refundable" can be very close).

## Interview questions

### Q: What is an embedding and why is it useful?
A dense vector representation produced by a trained model so that semantic similarity corresponds to geometric proximity. It lets you search by meaning, cluster, deduplicate and feed retrieval for LLMs without keyword overlap.

### Q: Cosine vs dot product vs Euclidean?
Cosine compares direction only. Dot product mixes direction and magnitude. L2 is straight-line distance. On unit-normalized vectors they produce identical rankings, so normalize once and use the cheapest (dot product).

### Q: How do you evaluate an embedding model for your application?
Build a labelled set of queries with the documents that should be returned, then measure recall@k, MRR or nDCG for each candidate model and chunking setup. Compare cost, latency and index size too.

### Q: What happens when you change the embedding model?
Vectors from different models live in unrelated spaces, so you must re-embed every document and query, typically into a new index with a cut-over (blue/green), keeping the old one for rollback.

### Q: Where do embeddings fail?
Exact strings (SKUs, error codes, names), negation, numeric comparisons, and very long or multi-topic chunks. Combine with keyword search and metadata filters, then rerank.

## Further reading

- Reimers and Gurevych, "Sentence-BERT" (2019).
- MTEB: Massive Text Embedding Benchmark (Hugging Face leaderboard).
- Sentence-Transformers documentation (sbert.net).
- Provider docs: OpenAI embeddings guide, Voyage AI docs, Cohere embed docs.

## Hands-on practice

Build a tiny semantic search and measure it.

### Setup

- Python 3.12+, `pip install sentence-transformers numpy`.
- 30 short documents (FAQ entries, README sections, anything) in `docs.txt`, one per line.
- Write 10 queries with the expected document line for each in `eval.json`.

### Steps

1. Embed all documents with `normalize_embeddings=True` and keep the matrix in memory.
2. Implement `search(query, k=3)` with a matrix-vector product.
3. Compute recall@1 and recall@3 over your 10 queries.
4. Try a second model (for example `BAAI/bge-small-en-v1.5`, observing its query prefix guidance) and compare recall and encode time.
5. Print the cosine scores for a paraphrase pair, an unrelated pair and a negation pair ("can refund" vs "cannot refund") and note the numbers.

### Done when

- [ ] You report recall@1 and recall@3 for two models on your own data.
- [ ] You can show a negation pair that scores deceptively high.
- [ ] Vectors are normalized and you can say why dot product is then equivalent to cosine.
- [ ] You calculated the storage for 1M vectors at your model's dimensions.
