---
title: Vector DB Comparison (pgvector, Qdrant, Pinecone, Weaviate)
slug: vector-db-comparison
category: ai-embeddings-vector-db
order: 3
must: false
xp: 10
summary: Choose between pgvector, Qdrant, Pinecone, Weaviate and others by scale, filtering needs, operations burden and cost, not by hype.
readingMinutes: 16
exercises: []
---

## TL;DR

- Most apps under tens of millions of vectors are well served by **pgvector** inside the Postgres you already run: one system, transactions, joins, backups, SQL filters.
- Dedicated vector databases earn their place at larger scale or with advanced needs: **Qdrant** (open source, Rust, rich payload filtering, self-host or cloud), **Weaviate** (open source, modules, built-in hybrid search, schema/GraphQL style), **Pinecone** (fully managed, serverless, no ops), plus Milvus, Chroma, Elasticsearch/OpenSearch, MongoDB Atlas Vector Search, Redis and others.
- Decide with **data size, query rate, filter complexity, update pattern, ops capacity, budget and compliance**, then verify on your data with a load test.
- Features and pricing move quickly. Treat the comparison below as a framework and re-check each vendor's docs before committing.

## What a vector DB gives you beyond an index

```mermaid
flowchart LR
  A[Vectors + payload] --> B[ANN index HNSW/IVF]
  A --> C[Metadata store + filters]
  A --> D[Persistence, replication, sharding]
  A --> E[Hybrid search: sparse + dense]
  B --> F[Top-k search API]
  C --> F
  E --> F
```

*Figure: a vector database combines ANN indexing with storage, filtering, scale-out and (often) sparse/dense hybrid retrieval.*

A library like FAISS or hnswlib is only the index: no persistence, replication, filtering or concurrency control. A database wraps those.

## Landscape

| | pgvector | Qdrant | Weaviate | Pinecone |
|---|---|---|---|---|
| Type | Postgres extension | Dedicated, open source | Dedicated, open source | Managed SaaS |
| Index | HNSW, IVFFlat | HNSW (plus quantization options) | HNSW, flat, dynamic | Proprietary, serverless |
| Filtering | Full SQL `WHERE`, joins | Payload filters integrated into search | Property filters, integrated | Metadata filters |
| Hybrid (BM25 + vector) | Combine with Postgres full-text yourself | Sparse + dense vectors, fusion (RRF) | Built-in hybrid with an alpha weight | Sparse-dense support |
| Transactions with app data | Yes (same DB) | No | No | No |
| Ops | You run Postgres | Self-host or Qdrant Cloud | Self-host or Weaviate Cloud | None (managed) |
| Scale sweet spot | up to about tens of millions of vectors on a good box | millions to billions with sharding | millions to billions | managed scale, pay per use |
| Lock-in | Low (standard SQL) | Low (open source) | Low to medium | Higher (proprietary service) |

Notes: capabilities (such as quantization, multi-tenancy, sparse vectors, disk indexes) change between releases; confirm in current documentation. Self-hosted open-source systems trade license cost for operational work.

## Decision flow

```mermaid
flowchart TD
  A[Need vector search] --> B{Already on Postgres and under about 10-50M vectors?}
  B -->|Yes| C[pgvector]
  B -->|No| D{Want zero ops and accept SaaS lock-in?}
  D -->|Yes| E[Pinecone or other managed service]
  D -->|No| F{Heavy filters, multi-tenancy, own infra?}
  F -->|Yes| G[Qdrant or Weaviate or Milvus]
  F -->|No| H[Start with Chroma or pgvector for prototypes]
```

*Figure: a pragmatic default is pgvector; leave it when scale, filter patterns or operations push you out.*

## Code sketches

pgvector with `psycopg` (Postgres plus `CREATE EXTENSION vector`):

```python
# pip install "psycopg[binary]" pgvector numpy
import numpy as np, psycopg
from pgvector.psycopg import register_vector

conn = psycopg.connect("postgresql://postgres:postgres@localhost:5432/postgres", autocommit=True)
conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
register_vector(conn)
conn.execute("CREATE TABLE IF NOT EXISTS docs (id bigserial PRIMARY KEY, tenant text, body text, embedding vector(3))")
conn.execute("INSERT INTO docs (tenant, body, embedding) VALUES (%s, %s, %s)",
             ("acme", "refund policy", np.array([0.1, 0.9, 0.0])))
rows = conn.execute(
    "SELECT id, body FROM docs WHERE tenant = %s ORDER BY embedding <=> %s LIMIT 5",
    ("acme", np.array([0.1, 0.8, 0.1])),
).fetchall()
```

Qdrant with the Python client (in-memory mode for experiments):

```python
# pip install qdrant-client
from qdrant_client import QdrantClient
from qdrant_client.models import (Distance, VectorParams, PointStruct,
                                  Filter, FieldCondition, MatchValue)

qc = QdrantClient(":memory:")                       # or QdrantClient(url="http://localhost:6333")
qc.create_collection("docs", vectors_config=VectorParams(size=3, distance=Distance.COSINE))
qc.upsert("docs", points=[
    PointStruct(id=1, vector=[0.1, 0.9, 0.0], payload={"tenant": "acme", "body": "refund policy"}),
    PointStruct(id=2, vector=[0.9, 0.1, 0.0], payload={"tenant": "globex", "body": "shipping times"}),
])
hits = qc.query_points(
    "docs", query=[0.1, 0.8, 0.1], limit=3,
    query_filter=Filter(must=[FieldCondition(key="tenant", match=MatchValue(value="acme"))]),
).points
```

Keep your application code behind a small interface (`upsert`, `search`, `delete`) so you can change stores.

## Real-world examples

- **B2B SaaS with 2M chunks** and strict per-tenant isolation: pgvector with row-level filters, partitioned by tenant; no new infrastructure and joins to the permissions table.
- **Consumer app with 500M vectors** and spiky traffic: managed serverless vector service to avoid running a cluster.
- **Marketplace search** combining keywords, geo filters and vectors, with heavy faceting: Qdrant or Elasticsearch/OpenSearch, which already handle filter-heavy workloads.

## Trade-offs

- **Single system (pgvector)**: transactional consistency with your data, simple ops, but vector load competes with OLTP and index builds consume RAM and CPU.
- **Dedicated DB**: purpose-built performance and features, but another system to secure, back up, sync with the source of truth, and pay for.
- **Managed**: fastest to start, least control, ongoing cost, data leaves your network (check compliance).
- **Sync problem**: with a separate vector store you must keep it consistent with the primary database (outbox, CDC, or idempotent ingestion; see [ingestion and freshness](/chapters/rag-ingestion-freshness)).

## Common pitfalls

- Picking the database before knowing size, filter patterns and recall requirements.
- Benchmarking only unfiltered queries, then discovering filtered latency and recall are different.
- Treating the vector store as the system of record; keep source data elsewhere so you can re-embed.
- Forgetting access control: filter by tenant or permission at query time, never after generation.
- Underestimating memory for HNSW at your dimensions and count.

## Interview questions

### Q: When would you choose pgvector over a dedicated vector DB?
When you already run Postgres, the corpus is within a few tens of millions of vectors, and you value transactions, SQL filters, joins and operational simplicity. Move out when scale, latency, or advanced features outgrow it.

### Q: What do dedicated vector DBs add?
Scale-out and sharding, specialized ANN indexes and quantization, filter-aware search, built-in hybrid search, managed operations, and tuned performance for pure vector workloads.

### Q: How do you keep a vector store in sync with your primary data?
Treat the primary DB as truth and the vector store as a derived index. Use an outbox or change data capture feeding an idempotent embedding worker, with document versions and delete handling.

### Q: How would you benchmark candidates?
Use your own embeddings and queries, with realistic filters and concurrency. Measure recall@k versus exact search, p50/p95/p99 latency, throughput, index build time, memory and cost at projected scale.

### Q: Multi-tenancy approaches?
Filter by tenant ID in every query, partition or separate collections per tenant for hard isolation and per-tenant deletes, or separate databases for strict compliance. Trade off isolation versus overhead per tenant.

## Further reading

- pgvector README; Qdrant documentation; Weaviate documentation; Pinecone documentation.
- ANN-Benchmarks (ann-benchmarks.com) for index-level comparisons.
- Vendor "filtered search" docs, since filtering is where systems differ most.

## Hands-on practice

Run the same search on two stores and compare.

### Setup

- Docker, Python 3.12+. `docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg17` (check the current tag) and `pip install "psycopg[binary]" pgvector qdrant-client sentence-transformers`.
- 1,000 short texts, each tagged with a `tenant` (3 tenants).

### Steps

1. Embed the texts and load them into pgvector and into Qdrant (in memory or Docker).
2. Run the same 20 queries with a tenant filter on both and compare the top-5 overlap.
3. Add an HNSW index in pgvector; compare `EXPLAIN ANALYZE` before and after.
4. Time 200 queries on each store (single thread) and record p50 and p95.
5. Write a `VectorStore` Protocol with `upsert` and `search` and implement it for both.

### Done when

- [ ] Both stores return filtered results, and you report the top-5 overlap.
- [ ] You have latency numbers and can explain differences honestly (small data means differences are mostly noise).
- [ ] Application code depends only on your `VectorStore` interface.
- [ ] You can state which store you would pick for a given scale and why.
