---
title: RAG Failure Modes
slug: rag-failure-modes
category: ai-rag
order: 8
must: true
xp: 20
summary: A field guide to how RAG systems fail (bad parsing, missed retrieval, noisy context, ignored context, stale data, leaks) with symptoms, diagnosis and fixes.
readingMinutes: 13
exercises: []
---

## TL;DR

- Diagnose RAG by **stage**: ingestion, retrieval, context assembly, generation, data/permissions. The first broken stage is the cause.
- Most common: **retrieval misses** (right chunk not in top-k), **noisy or contradictory context**, **model ignores or over-trusts context**, **stale/duplicate data**, and **no abstention** when nothing relevant exists.
- You cannot fix what you cannot see: **log every request's query, retrieved ids with scores, final prompt size, answer and citations**.
- Build an **eval set from real failures**; every bug becomes a regression test.

## Failure map

```mermaid
flowchart TD
    I["Ingestion"] --> I1["Bad parse / tables / OCR"]
    I --> I2["Stale or duplicate docs"]
    I --> I3["Wrong chunk boundaries"]
    R["Retrieval"] --> R1["Vocabulary mismatch"]
    R --> R2["Gold chunk below top-k"]
    R --> R3["Filter excludes the answer"]
    R --> R4["Embedding model mismatch for domain"]
    C["Context"] --> C1["Too many / irrelevant chunks"]
    C --> C2["Contradictory sources"]
    C --> C3["Lost in the middle / truncation"]
    G["Generation"] --> G1["Ignores context, uses memory"]
    G --> G2["Over-trusts bad context"]
    G --> G3["Fabricated or wrong citation"]
    G --> G4["Answers when it should abstain"]
    S["Security"] --> S1["ACL leak"]
    S --> S2["Indirect prompt injection"]
```
*Figure: failures cluster by pipeline stage; fix the earliest stage that is broken.*

## Catalog with fixes

| # | Symptom | Likely cause | Diagnose | Fix |
|---|---------|--------------|----------|-----|
| 1 | "Not found" but the doc exists | Not ingested / parse empty | Search index by doc id; view parsed text | Fix connector/parser; ingestion report |
| 2 | Right doc, wrong paragraph | Chunks too big/small, no headings | Inspect retrieved chunk text | [Chunking](/chapters/chunking-strategies), heading prefixes |
| 3 | Exact IDs/codes not found | Pure vector search blurs rare tokens | Try BM25 for the same query | [Hybrid search](/chapters/hybrid-search-metadata-filtering) |
| 4 | Follow-ups fail | Query has pronouns | Log rewritten query | [Condense](/chapters/query-rewriting-hyde) |
| 5 | Gold chunk at rank 30 | Weak first stage or no reranker | recall@50 vs recall@5 | [Rerank](/chapters/retrieval-reranking), better embeddings |
| 6 | Empty results with filters | Filter too strict or wrong value | Run unfiltered | Validate filters; fallback |
| 7 | Answer mixes old and new policy | Stale or duplicate versions | Check doc versions in top-k | Version metadata, dedupe, [freshness](/chapters/rag-ingestion-freshness) |
| 8 | Contradictory answer | Conflicting sources | Print sources | Prefer newest/authoritative, say conflict exists |
| 9 | Ignores supplied context | Weak instruction, noise, long prompt | Re-run with only the gold chunk | Shorter context, stronger rules, better model |
| 10 | Confident wrong answer, no context relevant | No abstention path | Check top score | Threshold + "I don't know" |
| 11 | Citation to wrong source | Free-text citations unverified | Compare quote vs chunk | [Structured citations](/chapters/context-assembly-citations) |
| 12 | User sees restricted info | ACL not applied in retrieval | Query as another user | Filter in the query, test it |
| 13 | Model follows text inside a doc | Indirect injection | Add a canary doc | Delimit, strip, least-privilege tools |
| 14 | Slow and costly | Too many chunks/calls | Trace per-stage latency | Cache, cut k, skip rerank when confident |

## A tiny diagnostic harness

```python
from dataclasses import dataclass

@dataclass
class Case:
    question: str
    gold_chunk_ids: set[str]
    must_contain: str          # phrase a correct answer includes

def diagnose(case: Case, retrieve, generate) -> str:
    cands = retrieve(case.question, k=50)
    ids = [c["id"] for c in cands]
    if not case.gold_chunk_ids & set(ids):
        return "RETRIEVAL: gold chunk not in top-50 (check ingestion, embeddings, filters)"
    if not case.gold_chunk_ids & set(ids[:5]):
        return "RANKING: gold in top-50 but not top-5 (rerank / fusion)"
    answer = generate(case.question, cands[:5])
    if case.must_contain.lower() not in answer.lower():
        return "GENERATION: gold chunk was provided but answer is wrong (prompt, context size, model)"
    return "OK"
```

Run it over the whole set and count by label: a histogram of failure stages tells you where to invest.

```mermaid
flowchart LR
    P["Production failure report"] --> L["Log lookup: retrieved ids + prompt"]
    L --> D["Classify stage"]
    D --> T["Add to golden set"]
    T --> F["Fix"]
    F --> E["Run evals: no regressions"]
    E --> P2["Ship"]
```
*Figure: every production failure becomes a test case, closing the loop.*

## Real-world examples

- A support bot cited a deprecated plan because both old and new pricing pages were indexed: fixed with `valid_to` metadata and a "latest version" filter.
- An HR assistant leaked a salary band: the ACL filter existed in the UI search but not in the RAG retriever; fixed by enforcing filters in the shared retrieval layer and adding a cross-user test.
- A code assistant failed on error codes until BM25 was added next to vectors.

## Trade-offs

- **Aggressive abstention** reduces wrong answers but frustrates users; tune the threshold on labelled data.
- **More retrieval/rerank/grading** improves accuracy at the cost of latency and spend.
- **Strict citation verification** catches fabrication, and may reject valid paraphrases.

## Common pitfalls

- Judging quality only by reading answers, never by measuring retrieval.
- Fixing symptoms in the prompt when the gold chunk was never retrieved.
- Tuning on the same few questions (overfitting) and shipping regressions.
- Ignoring "no answer" cases in the eval set.
- Forgetting that retrieved documents are an **attack surface**.

## Interview questions

### Q: The chatbot gave a wrong answer. How do you find out why?
Replay the request with logs: was the gold chunk indexed, retrieved, ranked, and used? Classify by first failing stage, fix it, add the case to the golden set, rerun evals.

### Q: How do you reduce hallucinations in RAG?
Better retrieval (hybrid, rerank), concise relevant context, strict grounding prompt with an abstain option, thresholds, citation verification, and faithfulness evals. See [Hallucination Mitigation](/chapters/hallucination-mitigation).

### Q: What is the difference between retrieval failure and generation failure, and why separate them?
Retrieval failure: needed info never reached the prompt. Generation failure: it was present but misused. Different fixes and different metrics (recall@k vs faithfulness), so separating them avoids tuning the wrong component.

### Q: How do you prevent data leakage in multi-tenant RAG?
ACL/tenant metadata on every chunk, mandatory filters in the retrieval layer (not the prompt), per-tenant indexes or namespaces for strong isolation, and automated cross-tenant tests.

### Q: What metrics catch RAG regressions in CI?
recall@k and MRR on retrieval; faithfulness, answer relevance and correctness on generation; abstention accuracy; cost and latency. See [RAG Evals](/chapters/rag-evals).

## Further reading

- Barnett et al., *Seven Failure Points When Engineering a RAG System* (2024).
- Ragas and TruLens docs (RAG metrics definitions).
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Retrieval & Reranking](/chapters/retrieval-reranking), [Context Assembly & Citations](/chapters/context-assembly-citations), [RAG Evals](/chapters/rag-evals), [Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks).

## Hands-on practice

Run a failure-stage audit on your own RAG and produce a histogram of where it breaks.

### Setup

Python 3.12+, your RAG from the earlier practices. Create `golden.json` with 20 cases: question, gold chunk ids, a required phrase. Include 3 unanswerable questions (empty gold set) and 2 questions about a doc that has an old and a new version.

### Steps

1. Implement `diagnose()` above (extend it to expect abstention for the unanswerable cases).
2. Run all cases, log retrieved ids and scores to JSONL.
3. Print a count of results by label (OK, RETRIEVAL, RANKING, GENERATION).
4. Pick the most common non-OK label, apply one fix (for example add BM25, heading prefixes or a score threshold), and re-run.
5. Write a cross-tenant test: user B queries something only user A may read and assert no chunk from A appears.

### Done when

- [ ] You have a before/after histogram of failure labels.
- [ ] Unanswerable questions abstain (or you recorded why not).
- [ ] The cross-tenant test passes.
- [ ] Every request logs retrieved ids and scores.

### Stretch

Add a "canary" document containing a prompt-injection string and verify the answer ignores it.
