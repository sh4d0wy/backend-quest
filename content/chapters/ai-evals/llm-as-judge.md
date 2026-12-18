---
title: LLM-as-Judge
slug: llm-as-judge
category: ai-evals
order: 3
must: true
xp: 20
summary: Use a strong model with a clear rubric to grade open-ended outputs at scale, and calibrate it against human labels because judges are biased and noisy.
readingMinutes: 14
exercises: []
---

## TL;DR

- For open-ended outputs (summaries, answers, tone, helpfulness) no string match works and humans do not scale. An **LLM judge** scores outputs against a **rubric**.
- Three styles: **pointwise** (score one output), **pairwise** (A vs B, which is better), **reference-based** (compare with a gold answer). Pairwise is more reliable for ranking versions; pointwise for absolute gates.
- Judges have known biases: **position bias**, **verbosity bias**, **self-preference**, and sensitivity to prompt wording. Mitigate by swapping order, controlling length, using a different model family, and testing the judge.
- **Always validate the judge against human labels** (agreement, precision/recall on the failure class) before trusting its numbers.
- Make judge outputs **structured** (reasoning then a verdict in JSON) and use **one criterion per judge** instead of one vague "quality" score.

## Pointwise judge

```mermaid
flowchart LR
    I["Input + output (+ context, reference)"] --> J["Judge prompt with rubric"]
    J --> V["Reasoning, then verdict JSON"]
    V --> P["Parse + validate"]
    P --> A["Aggregate: pass rate, mean, by slice"]
```

*Figure: the judge sees the case and rubric, reasons briefly, and emits a structured verdict that code aggregates.*

A good judge prompt is specific, gives a rubric with anchored levels, asks for reasoning before the verdict, and requests strict JSON:

```python
import json
from pydantic import BaseModel, Field, ValidationError

JUDGE_PROMPT = """You are grading an answer from a customer-support assistant.

Question: {question}
Policy excerpt (ground truth): {policy}
Assistant answer: {answer}

Criterion: FAITHFULNESS. The answer must not state anything that contradicts or goes beyond the policy excerpt.
- pass: every factual claim is supported by the policy excerpt.
- fail: at least one claim is unsupported or contradicts the policy.

First write 1-3 sentences of reasoning, then output JSON on the last line:
{{"verdict": "pass" | "fail", "reason": "<short>"}}"""

class Verdict(BaseModel):
    verdict: str = Field(pattern="^(pass|fail)$")
    reason: str

def judge(call_llm, **case) -> Verdict | None:
    text = call_llm(JUDGE_PROMPT.format(**case), temperature=0)
    last = text.strip().splitlines()[-1]
    try:
        return Verdict.model_validate(json.loads(last))
    except (json.JSONDecodeError, ValidationError):
        return None            # count and monitor unparsable verdicts; do not silently treat as pass
```

`call_llm` is any function wrapping your provider. If your provider supports structured outputs or tool-forced JSON, prefer that over parsing the last line ([Structured Outputs](/chapters/structured-outputs)). Doubled braces in the template are because `str.format` is used.

## Pairwise judge and position bias

Asked "which answer is better, A or B?", models tend to favor the first (or sometimes second) position. Run both orders and count only consistent winners:

```python
def pairwise(call_llm, question, a, b) -> str:
    def ask(x, y):  # returns "first" | "second" | "tie"
        p = (f"Question: {question}\n\nAnswer 1:\n{x}\n\nAnswer 2:\n{y}\n\n"
             "Which answer is more correct and helpful? Reply with exactly one word: first, second, or tie.")
        return call_llm(p, temperature=0).strip().lower()
    r1, r2 = ask(a, b), ask(b, a)
    if r1 == "first" and r2 == "second": return "A"
    if r1 == "second" and r2 == "first": return "B"
    return "tie"                          # inconsistent or tie: treat as no preference
```

## Known biases and fixes

| Bias | What happens | Mitigation |
|------|--------------|-----------|
| Position | Prefers first (or last) answer | Randomize or run both orders |
| Verbosity | Longer answers score higher | State "length is not quality"; compare at equal length; add length as a separate metric |
| Self-preference | Prefers outputs from its own model family | Judge with a different family, or an ensemble |
| Leniency / score inflation | Everything gets 4 or 5 of 5 | Binary rubrics with anchored examples |
| Prompt sensitivity | Wording changes results | Version the judge prompt; re-validate after edits |
| Missing knowledge | Cannot verify facts it does not know | Provide the ground truth or context in the prompt |

## Validate the judge (the step people skip)

1. Collect 50 to 200 outputs and have humans label them with the same rubric ([Synthetic Data & Human Review](/chapters/synthetic-data-human-review)).
2. Run the judge on the same set.
3. Compute agreement and **per-class precision and recall**. If failures are rare (5 percent), plain accuracy is misleading: a judge that always says "pass" has 95 percent accuracy.
4. Inspect disagreements, revise rubric or prompt, re-run. Hold out a fresh set to avoid overfitting the judge to your calibration set.

```python
def judge_report(human: list[bool], model: list[bool]):
    """True = pass. Reports precision/recall for catching FAILS, the class that matters."""
    tp = sum((not h) and (not m) for h, m in zip(human, model))   # judge caught a real fail
    fp = sum(h and (not m) for h, m in zip(human, model))         # judge flagged a good answer
    fn = sum((not h) and m for h, m in zip(human, model))         # judge missed a real fail
    return {"fail_precision": tp / (tp + fp or 1), "fail_recall": tp / (tp + fn or 1)}
```

## Practical guidance

- **One criterion per judge** (faithfulness, relevance, tone, safety). A single "overall quality" judge is vague and hard to debug.
- Provide **context**: the retrieved passages, the policy, the reference answer; judges grade support, not world knowledge.
- Ask for **reasoning first**, then verdict (chain-of-thought before the label tends to help); keep reasoning short and log it for debugging.
- Use **temperature 0**, a **strong model**, and sometimes a **panel** of two or three judges with majority vote for high-stakes gates.
- A cheaper small model can often handle narrow binary checks; test before swapping.
- Track **unparsable and abstaining** judge outputs as their own metric.
- Cost: every judge call is another LLM call per case. Judge a sample online; judge everything offline.

## Real-world examples

- A RAG team runs separate judges for "is the answer supported by the retrieved context" and "does it answer the question", which pinpointed that most failures were retrieval, not generation ([RAG Evals](/chapters/rag-evals)).
- A summarizer team found their judge scored longer summaries higher; adding a length-controlled comparison and a "no new facts" criterion removed the bias.
- Model-vs-model leaderboards such as Chatbot Arena use human pairwise preferences; MT-Bench style papers showed strong LLM judges agree with humans at roughly human-human rates on general chat, but with the biases above (Zheng et al., 2023).

## Trade-offs

- Judges scale and are flexible, but add cost, latency, noise and bias; code scorers are better whenever applicable.
- Pairwise is sensitive to small differences but gives relative, not absolute, quality and needs 2x calls with order swapping.
- Detailed rubrics improve consistency but are costlier to write and maintain; they drift as product requirements change ("criteria drift").

## Common pitfalls

- Never validating against humans, then optimizing a metric that does not track quality.
- Judge and generator being the same model and prompt style.
- Ignoring judge output parse failures (counted as pass).
- Changing the judge prompt between runs and comparing scores across them.
- Using a 1-10 scale with no anchors.
- Putting the answer under evaluation inside the judge prompt without delimiters, letting the answer's text act as instructions (a prompt-injection vector against the judge; see [Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks)).

## Interview questions

### Q: What are the biases of LLM judges and how do you reduce them?
Position, verbosity and self-preference biases, score inflation and prompt sensitivity. Swap answer order, control or separately measure length, use a different model family or ensemble, use binary anchored rubrics, and version judge prompts.

### Q: How do you know you can trust your judge?
Compare it with human labels on a held-out set, report agreement and precision/recall on the failure class, review disagreements, and re-validate whenever the judge model or prompt changes.

### Q: Pointwise vs pairwise?
Pointwise gives absolute scores for gating and dashboards but is prone to inflation. Pairwise is better for deciding which of two versions is better but needs order swapping and does not give an absolute quality level.

### Q: When should you not use a judge?
When a deterministic check exists (schema validity, exact fields, unit tests, tool-call equality), or when the stakes require expert human review.

### Q: How do you judge faithfulness in RAG?
Give the judge the retrieved context and the answer, have it decompose the answer into claims and check each against the context; this is what Ragas-style faithfulness does.

## Further reading

- Zheng et al., "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena" (2023).
- Hamel Husain, "Creating a LLM-as-a-Judge That Drives Business Results".
- Related chapters: [Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets), [RAG Evals](/chapters/rag-evals), [Hallucination Mitigation](/chapters/hallucination-mitigation).

## Hands-on practice

Build a faithfulness judge and measure it against your own labels.

### Setup

Python 3.12+, `pip install pydantic`, and an LLM provider key. Wrap your provider in `call_llm(prompt, temperature)`.

### Steps

1. Write 30 (question, context, answer) triples: 15 faithful, 15 containing one subtle unsupported claim. Label each yourself.
2. Implement the pointwise judge above and run it on all 30; print the confusion matrix and `judge_report`.
3. Print every disagreement and revise the rubric (add an anchored example), then re-run and compare.
4. Implement `pairwise` and test it on 10 pairs where you know the better answer, with and without order swapping; count how often the winner changes when order is swapped.
5. Add a verbose-but-wrong answer and check whether the judge favors it.
6. Count unparsable judge outputs.

### Done when

- [ ] You have fail precision and recall for your judge on your labeled set.
- [ ] You can show at least one improvement in agreement from a rubric edit.
- [ ] You measured position bias (flip rate) on pairwise.
- [ ] Unparsable verdicts are counted, not ignored.

### Stretch

- Try a different model family as judge and compare agreement with human labels.
