---
title: Advanced RAG (GraphRAG, Agentic RAG, Multi-hop)
slug: advanced-rag
category: ai-rag
order: 6
must: false
xp: 10
summary: "What to do when single-shot retrieval is not enough: multi-hop questions, agentic retrieval loops, GraphRAG for global questions, and Self/Corrective RAG, with the cost of each."
readingMinutes: 12
exercises: []
---

## TL;DR

- **Naive RAG** = one retrieval, one generation. It fails on **multi-hop** ("Who manages the author of the incident postmortem?"), **aggregate/global** ("What are the main themes across all tickets?") and **ambiguous** questions.
- **Agentic RAG**: retrieval becomes a **tool** an agent calls repeatedly, deciding what to search next and when it has enough ([Agent Loop](/chapters/agent-loop-tool-use)).
- **GraphRAG**: extract entities and relations into a **knowledge graph** (plus community summaries) to answer relationship and corpus-wide questions.
- **Corrective/Self-RAG**: grade retrieved documents and the draft answer, then re-retrieve, rewrite, or abstain.
- Each step multiplies **latency, cost and failure modes**. Escalate only when evals show naive RAG failing on a question class.

## Question types decide the architecture

| Question type | Example | Works with |
|---------------|---------|-----------|
| Single fact lookup | "What is the refund window?" | Naive RAG |
| Multi-hop | "Which team owns the service that caused INC-204?" | Iterative / agentic retrieval, graph |
| Comparison / aggregation | "Compare plan limits across tiers" | Decomposition + per-part retrieval |
| Global / thematic | "What are the recurring complaints this quarter?" | GraphRAG or map-reduce summarization |
| Needs fresh/structured data | "Current open P1s" | Tool/SQL call, not retrieval |

## Multi-hop with a retrieval loop

```mermaid
flowchart TD
    Q["Question"] --> P["Plan: what do I need first?"]
    P --> R["Retrieve"]
    R --> J{"Enough to answer?"}
    J -- no --> N["Formulate next query using findings"]
    N --> R
    J -- yes --> G["Generate final answer with citations"]
    J -- budget hit --> X["Abstain / partial answer"]
```
*Figure: iterative retrieval loops until the evidence is sufficient or a step budget is reached.*

```python
def multi_hop(llm, retrieve, question: str, max_steps: int = 4) -> str:
    notes: list[str] = []
    query = question
    for _ in range(max_steps):
        docs = retrieve(query, k=4)
        notes.append("\n".join(d["text"] for d in docs))
        decision = llm(
            f"Question: {question}\nNotes so far:\n" + "\n---\n".join(notes) +
            "\nIf the notes suffice, reply 'ANSWER: <answer>'. "
            "Otherwise reply 'SEARCH: <next query>'."
        ).strip()
        if decision.startswith("ANSWER:"):
            return decision.removeprefix("ANSWER:").strip()
        query = decision.removeprefix("SEARCH:").strip()
    return "I could not find enough evidence within the step budget."
```

Always cap steps and total tokens ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)).

## Agentic RAG

Expose `search_docs(query, filters)` (and maybe `search_tickets`, `run_sql`) as [tools](/chapters/tool-calling) to an agent. The model chooses which, with what query, and how many times. Benefits: handles multi-hop and mixed sources; failure modes: loops, over-searching, inconsistent latency, harder evals. Keep tool descriptions precise and results small.

## GraphRAG

Vector search retrieves **similar passages**; it cannot easily answer "how are these things related" or "summarize everything".

```mermaid
flowchart LR
    D["Documents"] --> E["LLM extracts entities + relations"]
    E --> K[("Knowledge graph")]
    K --> C["Community detection (e.g. Leiden)"]
    C --> S["Summaries per community"]
    Q["Question"] --> L["Local: entity neighbourhood"]
    Q --> Gl["Global: map-reduce over community summaries"]
    K --> L
    S --> Gl
```
*Figure: GraphRAG indexes a graph and hierarchical summaries so it can answer local relationship questions and global thematic ones.*

Microsoft's GraphRAG popularized this (local vs global search). Costs: indexing runs an LLM over the **entire corpus** (expensive), graphs need updating when documents change, and extraction errors become wrong edges. Cheaper alternatives: store `doc -> entities` metadata, or use Postgres/Neo4j for explicit relations you already have (org charts, service dependencies) and combine with vector search.

## Corrective and Self-RAG

Add critics:

1. **Retrieval grader**: is each chunk relevant? Drop irrelevant ones.
2. If too few relevant chunks: **rewrite the query** or fall back to web/another index.
3. **Answer grader**: is the answer supported (faithful) and does it address the question? If not, regenerate or abstain.

This is the same idea as LLM-as-judge in [Evals](/chapters/llm-as-judge), run online instead of offline, and each grader adds latency.

## Real-world examples

- **Incident assistant**: hop 1 finds the postmortem, hop 2 finds the owning team's on-call doc, hop 3 finds the current rotation.
- **Research assistant**: decomposes "compare X and Y" into sub-questions and cites each sub-answer.
- **Enterprise knowledge map**: GraphRAG over interviews/reports answers "what themes recur across divisions?" which top-k retrieval cannot.

## Trade-offs

- **Latency**: 3 to 6 sequential LLM calls turn 2 s answers into 15 s; stream progress to the user.
- **Cost**: GraphRAG indexing and agent loops are order-of-magnitude more expensive than naive RAG.
- **Determinism and testability** drop as the model controls control flow.
- **Often enough**: better chunking, hybrid search, reranking and query rewriting fix most failures at a fraction of the cost. Escalate last.

## Common pitfalls

- Reaching for GraphRAG/agents before measuring naive RAG on the failing question class.
- No step, token or time budget; infinite or wasteful loops.
- Retrieval tool returns whole documents, blowing the context in two hops.
- Graph extraction without validation: duplicate entities ("IBM" vs "I.B.M.") fragment the graph.
- Forgetting ACLs: agents retrieving on behalf of a user must use that user's permissions every hop.

## Interview questions

### Q: When would you choose agentic RAG over a fixed pipeline?
When questions need a variable number of steps or multiple sources, so the control flow cannot be fixed in advance. Otherwise a fixed pipeline is cheaper, faster, and easier to test and debug.

### Q: What problem does GraphRAG solve that vector RAG does not?
Corpus-wide synthesis and relationship questions: it builds an entity graph with community summaries so it can answer "themes across everything" or "how is A connected to B". Cost is heavy indexing and graph maintenance.

### Q: How do you stop an agentic retriever from looping?
Hard limits on steps, tokens and wall time, a "sufficient evidence" check, de-duplicating repeated queries, and an abstain path when the budget is exhausted.

### Q: Explain Corrective RAG.
Grade retrieved documents for relevance; if insufficient, rewrite the query or use another source; grade the generated answer for faithfulness; regenerate or abstain when it fails.

### Q: How would you evaluate a multi-hop RAG system?
A dataset of multi-hop questions with labelled supporting documents; measure per-hop recall, final answer correctness, number of steps and cost, not just the final text.

## Further reading

- Edge et al., *From Local to Global: A Graph RAG Approach to Query-Focused Summarization* (Microsoft, 2024).
- Asai et al., *Self-RAG* (2023); Yan et al., *Corrective RAG* (2024).
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Query Rewriting & HyDE](/chapters/query-rewriting-hyde), [Agent Loop & Tool Use](/chapters/agent-loop-tool-use), [RAG Failure Modes](/chapters/rag-failure-modes).

## Hands-on practice

Build a multi-hop question that naive RAG fails, then fix it with a bounded retrieval loop.

### Setup

Python 3.12+, your retrieval stack and a chat model. Write 6 small documents where the answer to one question needs two of them (for example: doc A "Alice wrote the postmortem for INC-204", doc B "Alice reports to Bob").

### Steps

1. Ask "Who does the author of the INC-204 postmortem report to?" with naive one-shot RAG (k=2); record the result.
2. Implement `multi_hop()` above and run the same question; print each step's query and retrieved ids.
3. Add a token counter and a step cap; make the loop return an abstain message when exceeded.
4. Create one unanswerable multi-hop question and confirm it abstains.
5. Compare calls, tokens, and latency between naive and multi-hop.

### Done when

- [ ] Naive RAG fails (or is unreliable) and multi-hop succeeds on the same question.
- [ ] The loop respects `max_steps` and reports its step trace.
- [ ] The unanswerable question abstains.
- [ ] You can state the cost multiple versus naive RAG.

### Stretch

Store entities and "reports_to" edges in a dict-based graph and answer the same question with a 2-hop graph walk, no LLM loop.
