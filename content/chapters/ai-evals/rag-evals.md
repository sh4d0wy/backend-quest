---
title: RAG Evals (Faithfulness, Context Precision/Recall)
slug: rag-evals
category: ai-evals
order: 4
must: true
xp: 20
summary: Score a RAG system in two parts, retrieval (did we fetch the right context) and generation (is the answer grounded and relevant), so you know which stage to fix.
readingMinutes: 14
exercises: []
---

## TL;DR

- A RAG answer can be wrong because **retrieval failed** (the right passage was not fetched) or **generation failed** (the model ignored or contradicted the passage). End-to-end accuracy alone cannot tell you which.
- Evaluate in two layers:
  - **Retrieval**: context recall, context precision, hit rate, MRR, nDCG.
  - **Generation**: **faithfulness** (grounded in the retrieved context), **answer relevance** (addresses the question), and **correctness** against a reference when you have one.
- Ragas names the main metrics **Faithfulness, Context Precision, Context Recall, Response Relevancy**; most are computed with an LLM judge ([LLM-as-Judge](/chapters/llm-as-judge)).
- Retrieval metrics against labeled relevant documents are cheap and deterministic; build them first.
- Add **negative cases**: questions the corpus cannot answer, where the right behavior is to say so.

## Where failures come from

```mermaid
flowchart LR
    Q["Question"] --> R["Retriever"]
    R --> C["Retrieved contexts"]
    C --> G["Generator (LLM)"]
    Q --> G
    G --> A["Answer"]
    C -. "context precision / recall" .-> M1["Retrieval metrics"]
    C -. "faithfulness" .-> M2["Generation metrics"]
    A -. "answer relevance / correctness" .-> M2
```

*Figure: retrieval metrics look at the contexts; generation metrics look at the answer relative to the contexts and the question.*

Diagnosis table:

| Observation | Likely cause | Fix area |
|-------------|--------------|----------|
| Low context recall | Right chunk not retrieved | Chunking, embeddings, hybrid search, query rewriting ([Retrieval & Reranking](/chapters/retrieval-reranking)) |
| Low context precision | Many irrelevant chunks, noise | Reranking, smaller k, filters |
| High recall, low faithfulness | Model adds facts not in context | Prompt (ground in context), lower temperature, citations ([Hallucination Mitigation](/chapters/hallucination-mitigation)) |
| Faithful but low relevance | Answers a different question | Prompting, query understanding |
| Fails on unanswerable questions | No "I don't know" behavior | Abstention instruction, thresholding retrieval scores |

## Retrieval metrics (need labeled relevant chunks)

For each question, label which chunks (or documents) are relevant. Then:

- **Recall@k**: fraction of the relevant items that appear in the top k.
- **Precision@k**: fraction of the top k that are relevant.
- **Hit rate@k**: 1 if at least one relevant item is in the top k.
- **MRR**: mean of 1/rank of the first relevant item.
- **nDCG**: rewards relevant items ranked higher, supports graded relevance.

```python
def recall_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    return len(set(retrieved[:k]) & relevant) / len(relevant) if relevant else 0.0

def precision_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    top = retrieved[:k]
    return sum(x in relevant for x in top) / len(top) if top else 0.0

def reciprocal_rank(retrieved: list[str], relevant: set[str]) -> float:
    for i, doc_id in enumerate(retrieved, start=1):
        if doc_id in relevant:
            return 1.0 / i
    return 0.0

# cases: [{"retrieved": [...ids...], "relevant": {...ids...}}]
def evaluate_retrieval(cases, k=5):
    n = len(cases)
    return {
        f"recall@{k}": sum(recall_at_k(c["retrieved"], c["relevant"], k) for c in cases) / n,
        f"precision@{k}": sum(precision_at_k(c["retrieved"], c["relevant"], k) for c in cases) / n,
        "mrr": sum(reciprocal_rank(c["retrieved"], c["relevant"]) for c in cases) / n,
    }
```

Note how the LLM-judged "context recall" of Ragas differs: it checks whether the **reference answer's claims are supported by the retrieved contexts**, so it needs a reference answer but not chunk-level labels.

## Generation metrics

**Faithfulness (groundedness)**: break the answer into atomic claims, then check each against the retrieved context. Score = supported claims / total claims. It measures hallucination relative to the context, **not** truth in the world: an answer faithful to a wrong document is still "faithful".

**Answer (response) relevance**: does the answer address the question, not whether it is true? A common implementation generates likely questions from the answer and compares them to the original by embedding similarity.

**Correctness**: compare to a reference answer (by judge or semantic similarity) when you have gold answers.

**Context precision (judge-based)**: are the retrieved chunks that are relevant ranked near the top, i.e. is there a lot of noise.

Using Ragas (verify against its current docs, the API is changing; the "collections" style below is the current one, while `SingleTurnSample` belongs to the older API):

```python
import asyncio
from openai import AsyncOpenAI
from ragas.llms import llm_factory
from ragas.metrics.collections import Faithfulness

async def main():
    llm = llm_factory("<judge-model-id>", client=AsyncOpenAI())
    scorer = Faithfulness(llm=llm)
    result = await scorer.ascore(
        user_input="When was the first Super Bowl?",
        response="The first Super Bowl was held on Jan 15, 1967.",
        retrieved_contexts=["The first AFL-NFL World Championship Game was played on January 15, 1967 ..."],
    )
    print(result.value)   # 0.0 to 1.0

asyncio.run(main())
```

Other options: DeepEval and TruLens offer similar metric sets, and you can write your own claim-checking judge with the pattern from [LLM-as-Judge](/chapters/llm-as-judge). Metric names and implementations differ between libraries, so a "faithfulness 0.9" from one tool is not comparable to another's. Validate the metric against human labels on your data.

## The dataset

Each case needs `question`, optionally `reference_answer` and `relevant_chunk_ids`, plus tags. Build it from real questions, plus synthetic questions generated from your chunks ([Synthetic Data & Human Review](/chapters/synthetic-data-human-review)). Include:

- multi-hop questions needing several chunks,
- questions whose answers span a table or a list,
- near-duplicate documents (versions) to test staleness,
- **unanswerable** questions (expected: abstain),
- adversarial or injected text in documents ([Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks)).

Run retrieval evals fast on every index or chunking change; run judge-based generation evals on a sample or in CI nightly.

## Real-world examples

- A team's end-to-end accuracy was 71 percent. Retrieval recall@5 was 62 percent: the **biggest** lever was chunking and hybrid search, not a better prompt. After fixing retrieval, faithfulness issues became the next largest bucket.
- A legal-research tool measured per-claim citation support and required each sentence in the answer to have a supporting chunk, rejecting answers below a threshold.

## Trade-offs

- Chunk-level labels give exact retrieval metrics but are expensive; document-level labels are cheaper but coarse.
- LLM-judged metrics need no labels but add cost and noise and vary across tools.
- More context (large k) raises recall but lowers precision and can distract the model ("lost in the middle").
- A high faithfulness score can mask a bad answer if retrieval returned the wrong document.

## Common pitfalls

- Reporting only end-to-end correctness.
- Using faithfulness as proof of truth.
- Evaluating retrieval only on answerable questions.
- Changing chunk size or ids and invalidating `relevant_chunk_ids` labels; prefer stable document ids plus spans.
- Comparing metrics across libraries or judge models.
- Never testing with the real production index (stale data, duplicates).

## Interview questions

### Q: How do you evaluate a RAG system?
Separate retrieval and generation. For retrieval use labeled relevant chunks and recall@k, precision@k, MRR or nDCG. For generation use faithfulness to retrieved context, answer relevance and correctness against a reference, mostly with calibrated LLM judges. Include unanswerable and adversarial cases and slice by question type.

### Q: What is faithfulness and why is it not enough?
It is the fraction of answer claims supported by the retrieved context. It measures hallucination relative to context, not real-world truth; if retrieval is wrong, a faithful answer is still wrong, so you must also measure retrieval.

### Q: Context precision vs context recall?
Recall: did the retrieved set contain what is needed to answer. Precision: how much of the retrieved set is relevant (and ranked high). Low recall means missed knowledge; low precision means noise and cost.

### Q: Your RAG answers are wrong. How do you debug?
Check whether the relevant chunk was retrieved (recall@k). If not, fix chunking, embeddings, hybrid search, rewriting. If yes but not used, look at ranking, context assembly and prompt. If used but contradicted, tune the prompt, temperature, or model.

### Q: How do you test that the system abstains correctly?
Add unanswerable questions whose expected behavior is "I don't know"; measure abstention rate on those and the false-abstention rate on answerable ones.

## Further reading

- Ragas documentation (metrics: faithfulness, context precision, context recall, response relevancy).
- Es et al., "RAGAS: Automated Evaluation of Retrieval Augmented Generation" (2023).
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Retrieval & Reranking](/chapters/retrieval-reranking), [RAG Failure Modes](/chapters/rag-failure-modes), [LLM-as-Judge](/chapters/llm-as-judge).

## Hands-on practice

Measure retrieval and generation separately on a small corpus and show which stage limits quality.

### Setup

Python 3.12+, `pip install sentence-transformers numpy`, a small corpus (10 to 20 Markdown files), and an LLM key for generation and judging.

### Steps

1. Chunk the corpus (about 500 characters, with ids like `doc-3#2`) and embed with a local model.
2. Write 25 questions with the relevant chunk ids; include 5 unanswerable questions.
3. Retrieve top 5 per question; compute recall@5, precision@5 and MRR with the code above.
4. Generate answers from the retrieved chunks with an instruction to use only the context and abstain otherwise.
5. Write a claim-level faithfulness judge (or use Ragas) and score every answer; list the lowest 5.
6. Change chunk size to 200 and 1000 characters and re-run retrieval metrics; tabulate the effect.
7. Report which stage (retrieval or generation) loses more points.

### Done when

- [ ] You have a table of recall@5, precision@5 and MRR for at least two chunk sizes.
- [ ] Faithfulness is scored per answer and the worst answers are analyzed.
- [ ] Unanswerable questions have an abstention rate.
- [ ] You can state, with numbers, whether retrieval or generation is the bottleneck.

### Stretch

- Add a cross-encoder reranker and measure the change in precision@5 and MRR.
