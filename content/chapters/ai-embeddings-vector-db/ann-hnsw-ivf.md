---
title: Vector Search Algorithms (ANN, HNSW, IVF)
slug: ann-hnsw-ivf
category: ai-embeddings-vector-db
order: 2
must: true
xp: 20
summary: Approximate nearest neighbour indexes such as HNSW graphs and IVF clusters trade a little recall for orders of magnitude faster vector search.
readingMinutes: 20
exercises: []
---

## TL;DR

- Exact (brute-force) k-NN compares the query to every vector: `O(N * d)`. It is perfect recall and fine up to roughly 100k to 1M vectors on one machine.
- **ANN** (approximate nearest neighbour) indexes return the top-k **most likely** neighbours, much faster, with **recall < 100%**. You tune the recall/latency/memory triangle.
- **HNSW** (Hierarchical Navigable Small World): a layered proximity graph; greedy search from the top layer down. Best recall and speed in memory, higher RAM use, slower builds. The default in most vector DBs.
- **IVF** (inverted file): k-means partitions vectors into `nlist` cells; search only the `nprobe` closest cells. Cheaper to build, lower memory, needs training and tuning.
- **Quantization** (scalar, product quantization, binary) compresses vectors to cut memory, often combined with IVF (IVF-PQ) or used with rescoring.
- Measure **recall@k against exact search** on your data. Never tune ANN by latency alone.

## Why ANN

```mermaid
flowchart LR
  Q[Query vector] --> E{Index type}
  E -->|Flat, exact| F["Scan all N vectors: O(N*d)"]
  E -->|HNSW| H["Graph walk: about O(log N) hops"]
  E -->|IVF| I["Scan nprobe cells: about O(N * nprobe/nlist)"]
```

*Figure: exact search scans everything; ANN structures visit a small, well-chosen subset of the data.*

In high dimensions, classic tree indexes (k-d trees) degrade (the "curse of dimensionality"), so vector indexes rely on graphs, clustering and compression instead.

## HNSW

Idea: build a **navigable small-world graph** where each vector links to nearby vectors (plus a few long-range links). Stack several layers: the top layer is sparse with long jumps, the bottom layer contains all points with short links. Search enters at the top, greedily moves to the closest neighbour, drops a layer, and repeats; at the bottom it keeps a candidate list of size `ef`.

```mermaid
flowchart TB
  L2["Layer 2: few nodes, long links"] --> L1["Layer 1: more nodes"]
  L1 --> L0["Layer 0: all nodes, short links, final beam search"]
```

*Figure: HNSW search descends from sparse upper layers to the dense bottom layer, narrowing in on the query.*

| Parameter | Meaning | Effect of raising it |
|-----------|---------|----------------------|
| `M` | links per node | Better recall, more RAM, slower build |
| `ef_construction` | candidate list while building | Better graph quality, slower build |
| `ef_search` | candidate list at query time | Better recall, slower queries |

Good: high recall (often 95-99%+) at low latency, supports incremental inserts. Bad: memory-hungry (vectors plus graph), deletes are awkward (tombstones, periodic rebuild), index build is slow.

```python
# pip install hnswlib numpy
import numpy as np
import hnswlib

dim, n = 128, 50_000
rng = np.random.default_rng(0)
data = rng.standard_normal((n, dim)).astype("float32")

index = hnswlib.Index(space="cosine", dim=dim)
index.init_index(max_elements=n, ef_construction=200, M=16)
index.add_items(data, np.arange(n))
index.set_ef(64)                                       # query-time recall knob

queries = rng.standard_normal((100, dim)).astype("float32")
labels, dists = index.knn_query(queries, k=10)

# recall@10 against exact search
d = data / np.linalg.norm(data, axis=1, keepdims=True)
q = queries / np.linalg.norm(queries, axis=1, keepdims=True)
exact = np.argsort(-(q @ d.T), axis=1)[:, :10]
recall = np.mean([len(set(a) & set(b)) / 10 for a, b in zip(labels, exact)])
print("recall@10 =", round(float(recall), 3))
# random Gaussian vectors have no cluster structure, so recall here is far lower than on real embeddings; use your own data
```

## IVF (and IVF-PQ)

Training clusters the data into `nlist` centroids with k-means. Each vector goes into the list of its nearest centroid. At query time, find the `nprobe` nearest centroids and scan only those lists. Larger `nprobe` raises recall and cost. **Product quantization (PQ)** splits each vector into sub-vectors and stores a short code per sub-vector, shrinking memory 10-50x with some accuracy loss; results are often **re-scored** against full vectors.

```python
# pip install faiss-cpu numpy
import faiss, numpy as np

d, n = 128, 100_000
xb = np.random.default_rng(1).standard_normal((n, d)).astype("float32")
faiss.normalize_L2(xb)

nlist = 256
quantizer = faiss.IndexFlatIP(d)
index = faiss.IndexIVFFlat(quantizer, d, nlist, faiss.METRIC_INNER_PRODUCT)
index.train(xb)                 # k-means on the data (or a sample)
index.add(xb)
index.nprobe = 8                # lists to visit per query
D, I = index.search(xb[:5], 10)
```

Caveat: IVF needs data to train and degrades if the data distribution drifts after training (re-train periodically). pgvector's IVFFlat has the same property.

## Comparison

| | Flat (exact) | HNSW | IVF / IVF-PQ |
|---|---|---|---|
| Recall | 100% | very high | good, tune `nprobe` |
| Query speed | slow at scale | fastest | fast |
| Memory | vectors only | vectors + graph (most) | lowest with PQ |
| Build | none | slow | needs training, faster than HNSW |
| Updates | trivial | inserts ok, deletes costly | adds fine; retrain on drift |
| Best for | under about 1M, ground truth | latency-critical, RAM available | very large, memory-constrained |

Other methods you may meet: DiskANN/Vamana (SSD-resident graphs), ScaNN (anisotropic quantization), LSH, and binary quantization plus rescore.

## pgvector in practice

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE items (id bigserial PRIMARY KEY, body text, embedding vector(384));

-- HNSW with cosine distance operators
CREATE INDEX ON items USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
SET hnsw.ef_search = 100;                    -- default 40; raise for recall

-- or IVFFlat
-- CREATE INDEX ON items USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
-- SET ivfflat.probes = 10;

SELECT id, body FROM items ORDER BY embedding <=> $1 LIMIT 10;   -- <=> cosine distance
```

The index is used only when the `ORDER BY` operator matches the opclass (`<=>` with `vector_cosine_ops`, `<->` L2, `<#>` negative inner product). Verify defaults and limits (maximum indexed dimensions) against the current pgvector README.

## Real-world examples

- **10M-chunk support corpus**: HNSW with `M=16`, `ef_search=100` reached 97% recall@10 at about 10 ms; recall dropped to 90% at `ef_search=20`. They picked 100 after measuring against exact results.
- **Billion-scale image search**: IVF-PQ in a distributed index to fit memory, with a full-vector rescoring stage on the top 100 candidates.
- **Filtered search gone wrong**: post-filtering ANN results by tenant returned 3 of 10 expected hits; see [metadata filtering](/chapters/hybrid-search-metadata-filtering).

## Trade-offs

- **Recall vs latency**: raising `ef_search`/`nprobe` buys recall at linear-ish cost; pick the knee of the curve on your own data.
- **RAM vs disk**: HNSW in RAM is fastest; quantization or disk-based indexes cut cost at some quality or latency price.
- **Write pattern**: heavy updates or deletes favor systems with background compaction; static corpora can use tighter, slower-to-build indexes.
- **Recall target is a business choice**: missing the right chunk 3% of the time may be fine for search and unacceptable for compliance retrieval.

## Common pitfalls

- Shipping with default parameters and never measuring recall against brute force.
- Building IVF on a tiny or unrepresentative sample, then growing the data 10x.
- Mismatched distance metric between index and query (`vector_l2_ops` index, cosine query).
- Filtering after ANN and ending up with fewer than k results.
- Forgetting memory: HNSW for 100M x 1024 dims does not fit one box.
- Benchmarking on random vectors; real embeddings have structure and behave differently.

## Interview questions

### Q: Why use ANN instead of exact k-NN?
Exact search is linear in the dataset size. ANN indexes visit a small fraction of vectors, giving sub-linear latency with a small, tunable loss in recall, which is what makes million-to-billion-scale search interactive.

### Q: Explain HNSW at a high level.
A multi-layer proximity graph. Search greedily descends from a sparse top layer to the dense bottom layer, then runs a beam search with `ef` candidates. `M` controls connectivity, `ef_construction` build quality, `ef_search` query-time recall versus speed.

### Q: HNSW vs IVF: when would you pick each?
HNSW for the best recall and latency when RAM allows and data changes incrementally. IVF (often with PQ) when memory or build time is the constraint or the dataset is very large and relatively static.

### Q: How do you measure ANN quality?
recall@k versus exact search on a held-out query set, plus end-to-end retrieval metrics (did the right chunk make the top-k for real questions), together with p95 latency and memory.

### Q: What does quantization do?
It stores vectors with fewer bits (int8, product-quantized codes, binary), shrinking memory and speeding distance computations at some accuracy loss, usually mitigated by re-scoring candidates with the original vectors.

## Further reading

- Malkov and Yashunin, "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs".
- Jegou et al., "Product Quantization for Nearest Neighbor Search".
- FAISS wiki (github.com/facebookresearch/faiss) and the ANN-Benchmarks project (ann-benchmarks.com).
- pgvector README (github.com/pgvector/pgvector).

## Hands-on practice

Measure the recall/latency trade-off yourself.

### Setup

- Python 3.12+, `pip install hnswlib numpy sentence-transformers` (or use random vectors, understanding real embeddings behave differently).
- Optional: Docker with `pgvector/pgvector` image for the SQL part.

### Steps

1. Create 50,000 vectors (real embeddings of any text corpus are better than random).
2. Compute exact top-10 for 200 queries with NumPy as ground truth.
3. Build an HNSW index with `M=16`; sweep `ef_search` in 10, 20, 50, 100, 200 and record recall@10 and mean query time.
4. Repeat with `M=8` and `M=32`; record index build time and recall.
5. Optional: create the same table in pgvector, build HNSW and IVFFlat, and compare `EXPLAIN ANALYZE` plans and recall.

### Done when

- [ ] You have a table of `ef_search` versus recall and latency.
- [ ] You can name the setting where extra recall stops being worth the latency.
- [ ] You can explain what `M` and `ef_construction` changed in build time and memory.
- [ ] Your recall numbers came from comparison with exact search, not guesses.
