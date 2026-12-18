---
title: Hallucination Mitigation
slug: hallucination-mitigation
category: ai-guardrails
order: 4
must: true
xp: 20
summary: Why language models state false things fluently, and the layered techniques (grounding, citations, abstention, verification, constrained output) that reduce it, because it cannot be eliminated.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **hallucination** is fluent output that is unsupported or false: invented facts, citations, APIs or quotes. It happens because the model is trained to produce **plausible text**, not to verify truth, and it has no built-in "I don't know" for missing knowledge.
- Two kinds: **intrinsic** (contradicts the provided context) and **extrinsic** (adds information not in the context or false in the world). Different fixes apply.
- Mitigation is layered: **ground in retrieved or tool-fetched sources**, require **citations**, allow and reward **abstention**, use **lower temperature** for factual tasks, **constrain output**, then **verify** (claim checking, judge, rules) and **measure** with evals.
- Use tools for what models are bad at: calculation, dates, lookups, code execution. Never ask a model to recall exact numbers, IDs or quotes from memory when you can fetch them.
- It can be reduced, not eliminated. Design the product so wrong answers are visible and recoverable (sources shown, human review for high stakes).

## Why it happens

```mermaid
flowchart TD
    Q["Question"] --> M["Model predicts next tokens from patterns"]
    M --> K{"Knowledge in weights or context?"}
    K -->|"yes"| OK["Usually correct"]
    K -->|"rare, outdated, ambiguous, or absent"| H["Still produces confident, plausible text = hallucination"]
```

*Figure: when the needed fact is missing or weakly learned, the model still generates the most plausible continuation.*

Contributors: rare or post-training-cutoff facts, ambiguous questions, long contexts where the relevant passage is buried, conflicting sources, pressure to always answer (prompts that forbid refusal), and weak retrieval feeding irrelevant text. Sampling randomness adds more variation.

## Mitigation stack

```mermaid
flowchart LR
    A["1. Ground: retrieval, tools, APIs"] --> B["2. Prompt: use only context, cite, abstain"]
    B --> C["3. Constrain: structured output, enums, quotes"]
    C --> D["4. Verify: claim check, judge, rules"]
    D --> E["5. Product: show sources, confidence, human review"]
    E --> F["6. Measure: evals on answerable and unanswerable cases"]
```

*Figure: defenses stack from data and prompting through verification to product design and measurement.*

### 1. Ground the answer

Retrieval-augmented generation supplies the facts at answer time ([RAG Architecture](/chapters/rag-architecture)). Quality of retrieval caps quality of answers, so fix retrieval first ([Retrieval & Reranking](/chapters/retrieval-reranking), [RAG Failure Modes](/chapters/rag-failure-modes)). For live or exact data (inventory, balances, dates, math) call a **tool** or API ([Function / Tool Calling](/chapters/tool-calling)) rather than letting the model recall or compute.

### 2. Prompt for grounding and abstention

```python
SYSTEM = """You answer questions using ONLY the numbered sources below.
Rules:
- Cite sources like [1] after each claim.
- If the sources do not contain the answer, reply exactly: "I don't have enough information to answer that."
- Do not use outside knowledge. Do not guess."""

def build_prompt(question: str, sources: list[str]) -> list[dict]:
    numbered = "\n\n".join(f"[{i+1}] {s}" for i, s in enumerate(sources))
    return [{"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"Sources:\n{numbered}\n\nQuestion: {question}"}]
```

Also: low temperature for factual tasks ([Sampling Parameters](/chapters/sampling-parameters)); put the most relevant chunks at the start or end of the context since models use the middle less reliably; keep context focused rather than dumping everything.

### 3. Constrain the output

Structured output with enums and required fields reduces free invention. A powerful pattern is **extractive answers**: require the model to return the exact supporting quote and then check by code that the quote is a substring of the source.

```python
def verify_quote(answer_quote: str, sources: list[str]) -> bool:
    norm = lambda s: " ".join(s.lower().split())
    return any(norm(answer_quote) in norm(src) for src in sources)
```

### 4. Verify

| Technique | How | Cost |
|-----------|-----|------|
| Citation check | Every claim has a citation id that exists and (by code) quotes real text | Low |
| Claim-level groundedness | Split answer into claims; judge or NLI model checks each against sources ([RAG Evals](/chapters/rag-evals)) | Medium |
| Self-consistency | Sample several answers; low agreement means low confidence | High (n calls) |
| Verification question chain | Model drafts, plans checks, answers them independently, revises (Chain-of-Verification) | High |
| Rule-based | Numbers in the answer must appear in sources; IDs must exist in the database | Low |
| Retrieval-score threshold | If best retrieval score is below a threshold, abstain without calling the generator | Low |

Reasoning-model "thinking" can help on logic tasks but does not guarantee factual grounding.

### 5. Product design

Show **sources and quotes** the user can click, label AI content, offer "was this wrong?" feedback, and route high-stakes domains (medical, legal, financial) to human review. In agents, require tool-verified facts before taking actions.

### 6. Measure

Evaluate faithfulness on answerable questions and **abstention correctness** on unanswerable ones, plus citation precision; track in CI and online ([Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets), [LLM-as-Judge](/chapters/llm-as-judge)). Tracking only accuracy hides cases where the model should have said "I don't know".

## Real-world examples

- Lawyers have been sanctioned for filing briefs with court cases invented by a chatbot. A grounded design retrieves from a verified case-law database and links each citation to the real document, and a code check confirms the cited case exists.
- An airline chatbot gave a customer wrong refund-policy information and the company was held to it by a tribunal; the lesson is to ground policy answers in the current policy text and escalate when unsure, since the business owns what its bot says.
- A support assistant reduced wrong answers by adding a retrieval-score threshold: below it, the bot hands off to a human instead of trying.

## Trade-offs

- Strict grounding and abstention reduce wrong answers but increase "I don't know" responses and can feel unhelpful; tune with measured precision/recall of abstention.
- Verification layers add latency and cost; apply the expensive ones only to high-risk responses.
- Citations improve trust and auditability but models can fabricate citations, so verify them in code.
- Lower temperature reduces variation but does not remove hallucination.

## Common pitfalls

- Believing a bigger model or a better prompt eliminates hallucination.
- Prompts demanding "always give an answer".
- Trusting model-generated citations, URLs or quotes without checking them.
- Letting the model do arithmetic, date math or exact lookups.
- No negative test cases in evals.
- Equating faithfulness-to-context with truth when the context itself is wrong or stale ([RAG Ingestion Pipelines & Freshness](/chapters/rag-ingestion-freshness)).

## Interview questions

### Q: Why do LLMs hallucinate?
They are trained to predict plausible next tokens, not to check facts; missing, rare or ambiguous knowledge still yields fluent output, and nothing forces abstention. Context problems (irrelevant or buried retrieval) and decoding randomness add to it.

### Q: How would you reduce hallucinations in a customer-facing RAG bot?
Improve retrieval, instruct the model to use only the sources and abstain otherwise, require citations verified in code, threshold on retrieval confidence, use tools for exact data, validate outputs, evaluate faithfulness and abstention on a golden set, and show sources with an escalation path.

### Q: Intrinsic vs extrinsic hallucination?
Intrinsic contradicts the provided source; extrinsic adds unsupported content not verifiable from the source. Faithfulness metrics target both relative to the context.

### Q: Does temperature 0 fix it?
No. It reduces randomness but the most probable continuation can still be wrong.

### Q: How would you detect hallucinations at runtime?
Claim-level checks against sources, citation and quote verification, self-consistency across samples, retrieval-score thresholds, and rule checks on numbers and identifiers.

## Further reading

- Ji et al., "Survey of Hallucination in Natural Language Generation" (2023).
- Dhuliawala et al., "Chain-of-Verification Reduces Hallucination in Large Language Models" (2023).
- Provider documentation on citations and grounding features.
- Related chapters: [RAG Evals](/chapters/rag-evals), [RAG Failure Modes](/chapters/rag-failure-modes), [Context Assembly & Citations](/chapters/context-assembly-citations), [Input/Output Guardrails](/chapters/input-output-guardrails).

## Hands-on practice

Measure hallucination in a baseline prompt and cut it with grounding, abstention and quote verification.

### Setup

Python 3.12+, an LLM provider key, and a short document set (5 to 10 paragraphs about a fictional company so the model cannot know the answers from training).

### Steps

1. Write 15 questions: 10 answerable from the documents and 5 that are not.
2. Baseline: ask the model each question with no documents; record how often it invents an answer to the fictional questions.
3. Grounded: pass the documents with the `SYSTEM` prompt above; record accuracy on answerable ones and correct abstention on unanswerable ones.
4. Add quote extraction (JSON with `answer` and `quote`) and use `verify_quote`; count answers whose quote fails verification.
5. Add a retrieval-score threshold (use embedding similarity) that abstains before calling the model; compare abstention correctness.
6. Report a table: hallucination rate, correct-abstention rate, false-abstention rate for each variant.

### Done when

- [ ] You have the three rates for at least three variants.
- [ ] Quote verification catches at least one unsupported answer (or you explain why none occurred).
- [ ] Unanswerable questions are in the set and scored.
- [ ] You can name which technique gave the largest improvement and its cost.

### Stretch

- Add self-consistency (5 samples) and see whether disagreement predicts wrong answers.
