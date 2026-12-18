---
title: Ingestion Pipelines & Freshness
slug: rag-ingestion-freshness
category: ai-rag
order: 7
must: false
xp: 10
summary: "The offline half of RAG as a data pipeline: connectors, parsing, hashing for incremental updates, deletes, ACL sync, re-embedding on model change, and measuring staleness."
readingMinutes: 12
exercises: []
---

## TL;DR

- Ingestion is a **data-engineering problem**: load, parse, clean, chunk, embed, upsert, and keep it in sync with the source of truth.
- Make it **idempotent and incremental**: key every chunk by `(doc_id, chunk_index)` plus a **content hash**; re-embed only what changed; delete what disappeared.
- **Deletes and permission changes** are the hard part: a removed or restricted document must stop being retrievable quickly.
- Version your **parser, chunker and embedding model**; changing any of them means re-indexing, ideally **blue/green** (build a new index, then switch).
- Track **freshness** (source updated at vs indexed at) as a metric and alert on it.

## Pipeline shape

```mermaid
flowchart LR
    S["Sources: Drive, Confluence, GitHub, S3, DB"] --> C["Connector: list + fetch changes"]
    C --> Q["Queue (one job per doc)"]
    Q --> P["Parse + clean"]
    P --> H{"content hash changed?"}
    H -- no --> Skip["skip"]
    H -- yes --> K["Chunk + context headers"]
    K --> E["Embed (batched)"]
    E --> U[("Upsert vectors + metadata")]
    C --> D["Deleted / moved docs"] --> X["Delete by doc_id"]
    X --> U
```
*Figure: only changed documents flow through the expensive embed step; deletions are first-class events.*

Use a queue and workers (see [Background tasks & workers](/chapters/fastapi-background-tasks-workers)) so a large crawl does not block anything, and so failed docs can be retried independently with a dead-letter list.

## Idempotent, incremental upsert

```python
import hashlib
from dataclasses import dataclass

@dataclass
class DocState:
    doc_id: str
    content_hash: str
    chunk_ids: list[str]

def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()

def ingest(doc_id: str, text: str, acl: list[str], store, state: dict[str, DocState],
           chunker, embed, version: str = "chunker-v3+emb-v1") -> None:
    h = sha(version + text)                      # version change forces re-index
    if doc_id in state and state[doc_id].content_hash == h:
        return                                   # unchanged: no embedding cost
    chunks = chunker(text)
    vectors = embed(chunks)                      # batch these calls in real code
    ids = [f"{doc_id}:{i}" for i in range(len(chunks))]
    store.upsert(ids=ids, vectors=vectors, payloads=[
        {"doc_id": doc_id, "text": c, "acl": acl, "version": version} for c in chunks
    ])
    stale = set(state.get(doc_id, DocState(doc_id, "", [])).chunk_ids) - set(ids)
    if stale:
        store.delete(ids=list(stale))            # doc got shorter: remove orphan chunks
    state[doc_id] = DocState(doc_id, h, ids)

def remove(doc_id: str, store, state: dict[str, DocState]) -> None:
    if doc_id in state:
        store.delete(ids=state.pop(doc_id).chunk_ids)
```

`store` is any vector database client; the shape (`upsert`, `delete`) is the same across them ([comparison](/chapters/vector-db-comparison)). Persist `state` in a table, not memory.

## Change detection

| Source type | How to find changes |
|-------------|--------------------|
| SaaS with webhooks (GitHub, Notion) | Event-driven: webhook enqueues the doc |
| APIs with `modified_since` | Periodic poll with a cursor |
| Files/S3 | ETag / last-modified, or periodic hash scan |
| Databases | CDC / `updated_at` + soft-delete flags |
| No change signal | Full crawl with hash compare (cost: fetch, not embed) |

## Permissions and deletion

- Store `acl` (users/groups/tenant) **on each chunk** and filter at query time. Sync ACL changes **without** re-embedding: update payloads only.
- Prefer **tombstones then purge**: mark deleted immediately (filtered out), hard-delete later.
- Test the guarantee: "after document X is deleted or unshared, no query returns it within N minutes."
- Regulations (GDPR erasure) mean you must be able to delete by `doc_id` or `user_id` across vectors, caches and logs.

## Changing models without downtime

```mermaid
flowchart LR
    A["index v1 (live)"] --> Q1["queries"]
    B["build index v2 in background"] --> V["evaluate v2 vs v1 on golden set"]
    V -->|"better"| SW["switch alias to v2"]
    SW --> Q2["queries"]
    SW --> R["retire v1 later"]
```
*Figure: build and evaluate the new index separately, then flip an alias; keep v1 for fast rollback.*

Vectors from different embedding models are **not comparable**. Never mix them in one index; store the model name and dimension in metadata.

## Parsing quality

Garbage in, garbage out. Check parsed text for: repeated headers/footers, broken tables, scanned pages (needs OCR), lost headings, duplicated boilerplate. Add a small **ingestion report** (pages parsed, empty pages, chunk count) and review samples.

## Real-world examples

- **Wiki bot**: Confluence webhooks enqueue page ids; page edits re-embed only that page; space permission changes update ACL payloads.
- **Codebase index**: on push, diff file hashes, re-chunk changed files by function, delete chunks for removed files.
- **Compliance**: nightly job verifies that every `doc_id` in the vector DB still exists in the source and is still readable by its ACL.

## Trade-offs

- **Streaming vs batch**: webhooks give minutes of freshness but need robust retry; nightly batch is simple but stale.
- **Embedding cost**: hashing saves money; re-embedding on a new model costs the whole corpus once.
- **Hard delete vs tombstone**: tombstones are fast and recoverable; purge is needed for compliance.
- **Index sprawl**: one index per tenant isolates data but multiplies ops; one shared index needs rigorous filters.

## Common pitfalls

- Re-embedding the whole corpus on every run.
- Forgetting orphan chunks when a document shrinks.
- Embedding model upgrade in place, mixing vector spaces.
- ACL stored only at the document level in a system, not on the chunks used for filtering.
- No freshness metric; users discover staleness before you do.
- Not rate-limiting crawlers against source APIs or embedding APIs (see [LLM API rate limits](/chapters/llm-api-rate-limits-retries)).

## Interview questions

### Q: How do you keep a vector index in sync with changing documents?
Detect changes (webhooks, cursors, hashes), process per-document jobs idempotently keyed by `doc_id` and content hash, upsert new chunks, delete orphans and removed documents, and monitor lag between source update and index time.

### Q: A document is deleted or a user loses access. What must happen?
The chunks must stop being retrievable promptly: delete or tombstone by `doc_id`, update ACL payloads, and invalidate caches (including semantic caches) that may hold answers derived from it.

### Q: How do you upgrade the embedding model safely?
Build a parallel index with the new model, evaluate on the golden set, switch an alias, keep the old index for rollback, then drop it. Never mix embeddings from two models.

### Q: How do you make ingestion idempotent?
Deterministic chunk ids and content hashes, upserts rather than inserts, and per-document jobs safe to retry.

## Further reading

- Docs of your vector DB on upserts, payload updates and filtered deletes.
- Unstructured / Docling documentation on document parsing.
- Related chapters: [Chunking Strategies](/chapters/chunking-strategies), [Embeddings & Similarity](/chapters/embeddings-similarity), [Vector DB Comparison](/chapters/vector-db-comparison), [RAG Failure Modes](/chapters/rag-failure-modes).

## Hands-on practice

Build an incremental ingester over a folder and prove it re-embeds only what changed.

### Setup

Python 3.12+, `uv add numpy`. A fake `embed` that counts calls (return a deterministic vector from a hash) is enough; an in-memory dict plays the vector store. Put 10 `.md` files in `docs/`.

### Steps

1. Implement `ingest()` and `remove()` from the chapter with a JSON file as persistent `state`.
2. Run twice and print how many embed calls the second run made (should be 0).
3. Edit one file (make it shorter) and delete another; re-run and confirm orphan chunks and the deleted doc are gone.
4. Add `acl` to payloads and a `search(q, user_groups)` that filters by it; change one doc's ACL and show it disappears for that group without re-embedding.
5. Bump `version` and show that everything is re-indexed.

### Done when

- [ ] Second run makes zero embed calls.
- [ ] A shortened document leaves no orphan chunks.
- [ ] A deleted document is never returned.
- [ ] An ACL change takes effect without an embed call.

### Stretch

Add a `freshness_lag_seconds` metric per document (file mtime vs indexed time) and print the p95.
