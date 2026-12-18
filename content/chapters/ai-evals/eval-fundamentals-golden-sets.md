---
title: Eval Fundamentals & Golden Sets
slug: eval-fundamentals-golden-sets
category: ai-evals
order: 1
must: true
xp: 20
summary: Treat LLM quality as something you measure with a versioned dataset of inputs, expected behavior and scorers, instead of judging by a few manual tries.
readingMinutes: 14
exercises: []
---

## TL;DR

- LLM output is non-deterministic and prompts change often, so "it looked fine when I tried it" does not scale. **Evals are the unit tests of AI systems**: a dataset, a task under test, and scorers that produce numbers.
- A **golden set** is a curated, versioned set of representative inputs with expected outputs or grading criteria. It is the heart of every eval.
- Prefer **code-based scorers** (exact match, regex, JSON schema, tool-call equality, unit tests) when the answer is checkable; use **LLM-as-judge** ([LLM-as-Judge](/chapters/llm-as-judge)) or humans for open-ended quality.
- Evaluate **components separately** (retrieval, generation, tool choice) and **end to end**. Start from real failures, not imagined ones.
- Track metrics over time and **gate changes** (prompt, model, retriever) on them ([Offline vs Online Evals & CI Regression Gating](/chapters/offline-online-evals-ci)).

## The eval loop

```mermaid
flowchart LR
    D["Dataset: inputs + expectations"] --> T["Task under test (prompt, model, RAG, agent)"]
    T --> O["Outputs and traces"]
    O --> S["Scorers: code, LLM judge, human"]
    S --> R["Scores per case + aggregate"]
    R --> C{"Better or worse than baseline?"}
    C -->|"change prompt, model, retriever"| T
```

*Figure: an eval run executes the task over a dataset, scores each output, and compares the aggregate with a baseline.*

Vocabulary: a **case** is one input plus expectations; a **scorer** (grader, metric) returns a number or pass/fail; an **experiment run** is one execution of a version of the system over the dataset; a **baseline** is a previous run to compare against.

## What goes in a golden set

Each case should capture:

```json
{
  "id": "refund-policy-007",
  "input": {"question": "Can I return a laptop after 20 days?"},
  "expected": {"must_include": ["30 days"], "must_not_include": ["no returns"]},
  "reference_answer": "Yes. Laptops can be returned within 30 days with the receipt.",
  "tags": ["policy", "returns", "easy"],
  "source": "prod-log-2026-11-03"
}
```

Sources, best first: **real production traffic** (sampled, anonymized), **past bugs and support escalations**, expert-written hard cases, and **synthetic cases** ([Synthetic Data & Human Review](/chapters/synthetic-data-human-review)). Cover the spread: common paths, edge cases, adversarial inputs, out-of-scope questions where the correct behavior is to refuse or say "I don't know", multi-turn cases, and each user segment or language you support.

How big? Start with 30 to 100 carefully chosen cases and grow it; 20 good cases beat 2000 sloppy ones. For statistical comparison between two versions you need enough cases that a real difference is not noise (a difference of 2 points on 50 cases is not evidence).

## Choosing scorers

| Task type | Scorer |
|-----------|--------|
| Classification, extraction | Exact match, F1, JSON-schema validity, field-level accuracy |
| Code generation | Run unit tests (pass@k) |
| Tool calling | Correct tool name and arguments ([Agent & Tool-Use Evals](/chapters/agent-evals)) |
| Summarization, chat, writing | LLM judge with a rubric, pairwise comparison, human review |
| RAG | Retrieval metrics plus faithfulness ([RAG Evals](/chapters/rag-evals)) |
| Safety | Refusal rate on harmful prompts, over-refusal on benign ones ([Red Teaming](/chapters/red-teaming)) |
| Format and style | Regex, length limits, banned-phrase checks |

Cheap deterministic checks run on every case; expensive LLM or human scoring runs on a sample or on release candidates.

## A minimal harness

```python
import json, statistics
from dataclasses import dataclass
from typing import Callable

@dataclass
class Case:
    id: str
    input: dict
    expected: dict

def load(path: str) -> list[Case]:
    with open(path) as f:
        return [Case(**json.loads(line)) for line in f]          # JSONL: one case per line

def score_contains(output: str, expected: dict) -> float:
    ok = all(s.lower() in output.lower() for s in expected.get("must_include", []))
    bad = any(s.lower() in output.lower() for s in expected.get("must_not_include", []))
    return 1.0 if ok and not bad else 0.0

def run_eval(task: Callable[[dict], str], cases: list[Case], scorers: dict[str, Callable]):
    rows = []
    for c in cases:
        out = task(c.input)                                      # call your prompt / RAG / agent
        rows.append({"id": c.id, "output": out,
                     **{name: fn(out, c.expected) for name, fn in scorers.items()}})
    summary = {name: statistics.mean(r[name] for r in rows) for name in scorers}
    return rows, summary

# rows, summary = run_eval(my_app, load("golden.jsonl"), {"contains": score_contains})
# print(summary)  # e.g. {"contains": 0.86}; also inspect the failing rows, not just the mean
```

Frameworks automate the plumbing: promptfoo, DeepEval, Ragas (RAG-specific), Braintrust, LangSmith and Langfuse offer datasets, scorers, experiment comparison and tracing. The concepts above are the same in all of them; check each tool's current docs for syntax.

## Handling non-determinism

- Set `temperature` low (or 0) for evals, and note that even then outputs may vary slightly across runs.
- For borderline cases run **N samples** and report the pass rate, not a single pass/fail.
- Pin the model **version** and prompt version in the experiment record so a score can be reproduced.
- Keep the **scorer** stable too; changing the judge prompt invalidates comparisons with old runs.

## Error analysis beats metrics

The most productive habit: read 50 to 100 failing outputs, group them by cause (retrieval miss, wrong format, hallucinated fact, refusal, tool misuse), and fix the biggest group. Then **turn each real bug into a new golden case**, so it never silently returns. Metrics tell you that something changed; reading outputs tells you why.

## Real-world examples

- A support bot team keeps a 120-case golden set built from escalated tickets. Every prompt change runs against it in CI; a change that raises tone scores but drops refund-policy accuracy from 94 to 81 percent is caught before release.
- A model upgrade looks like "free quality" until the eval shows JSON-validity falling from 99 to 93 percent because the new model wraps output in prose; the fix is structured outputs plus the eval as a regression gate.

## Trade-offs

- Time to build vs speed of iteration: a golden set costs days up front but makes every later change safe to ship.
- Code scorers are cheap, objective and narrow; judge scorers are flexible, noisy and can be biased.
- A static golden set can **overfit**: you tune the prompt to the set. Keep a held-out split and refresh it from production.
- Aggregate scores hide regressions in slices; always report by tag (language, intent, difficulty).

## Common pitfalls

- Evaluating on the same cases used to write few-shot examples (leakage).
- Only happy-path cases, no refusals or adversarial ones.
- Optimizing one average metric while a critical slice gets worse.
- Treating an LLM judge score as ground truth without checking its agreement with humans.
- No baseline, so a score of 0.82 means nothing.
- Dataset in a spreadsheet nobody versions; keep it in git or a dataset tool with versions.

## Interview questions

### Q: How do you evaluate an LLM application?
Build a golden set from real and edge-case inputs, define scorers per task (deterministic checks where possible, rubric-based LLM judges or humans for open-ended quality), run experiments pinned to prompt and model versions, compare against a baseline by slice, read failures to find causes, and gate releases on regressions.

### Q: What makes a good golden set?
Representative of production, covers edge and adversarial cases and refusals, labeled by someone who knows the domain, versioned, split into dev and held-out, and continuously grown from real failures.

### Q: How do you deal with non-determinism in evals?
Lower temperature, sample multiple times for borderline cases, report pass rates with confidence in mind, and fix versions of model, prompt and scorer.

### Q: Offline eval says better but users disagree. Why?
The dataset is not representative, the metric does not match user value, or the judge is biased. Add online signals (feedback, task success) and refresh the dataset from production.

### Q: When would you not use an LLM as the scorer?
When correctness is checkable by code: schema validation, exact fields, unit tests, tool-call equality. Code scorers are cheaper, deterministic and unbiased.

## Further reading

- Hamel Husain, "Your AI Product Needs Evals" and related error-analysis writing.
- Eugene Yan, "Patterns for Building LLM-based Systems & Products".
- Documentation of promptfoo, DeepEval, Braintrust, LangSmith, Langfuse.
- Related chapters: [Synthetic Data & Human Review](/chapters/synthetic-data-human-review), [LLM-as-Judge](/chapters/llm-as-judge), [RAG Evals](/chapters/rag-evals), [Offline vs Online Evals & CI Regression Gating](/chapters/offline-online-evals-ci).

## Hands-on practice

Build a 30-case golden set and an eval harness for a small prompt, then show it catches a regression.

### Setup

Python 3.12+. Any LLM provider key (or a local model). The harness above needs only the standard library. Create `golden.jsonl`.

### Steps

1. Pick a tiny task, for example "classify a support message into one of 5 intents and return JSON".
2. Write 30 cases (JSONL) with at least 5 edge cases (empty message, two intents, another language, abusive text, off-topic) and tag them.
3. Implement the task as a function calling your model with a fixed prompt at temperature 0.
4. Write two scorers: JSON validity and exact intent match. Run and print the mean per scorer and per tag.
5. Save the run to `runs/baseline.json` including model and prompt version.
6. Deliberately degrade the prompt (remove the output-format instruction), re-run, and print which cases flipped from pass to fail versus baseline.
7. Read every failing output and write one sentence on the cause.

### Done when

- [ ] Golden set has 30 tagged cases including edge and off-topic ones.
- [ ] Two scorers run, and results are saved with the prompt and model version.
- [ ] A comparison script lists regressed case ids against the baseline.
- [ ] You can state the failure categories you found and which you would fix first.

### Stretch

- Split dev and held-out sets and show a prompt tuned on dev that scores lower on held-out.
