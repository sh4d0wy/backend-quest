---
title: Evaluating Review Quality
slug: evaluating-review-quality
category: ai-code-review
order: 5
must: false
xp: 10
summary: Measure an AI reviewer with a labelled set of PRs (precision, recall, location accuracy) plus online signals like acceptance rate, so prompt and model changes are decisions, not guesses.
readingMinutes: 16
exercises: []
---

## TL;DR

- You cannot improve what you cannot measure: build a **golden set** of PRs/diffs with known issues and known-clean changes, and run it on every prompt, context or model change.
- Offline metrics: **precision** (fraction of posted findings that are real), **recall** (fraction of known issues found), location accuracy, severity agreement, and cost/latency per review.
- Matching a finding to a ground-truth issue is itself fuzzy: match by file, line window and category, optionally with an LLM judge for semantic equality.
- Online metrics: **acceptance rate** (comment led to a change or got a positive reaction), dismissal rate, time-to-merge, and escaped defects.
- Mine real history: bugs fixed later by a human, reverts, and review comments humans wrote are labelled data you already own.

## Two loops

```mermaid
flowchart LR
    subgraph Offline
      G[Golden set<br/>diffs + labelled issues] --> R[Run reviewer]
      R --> M[Match findings to labels]
      M --> S[Precision / recall / cost]
    end
    subgraph Online
      P[Posted comments] --> F[Resolved? replied? reaction?]
      F --> A[Acceptance rate per category]
    end
    S -->|gate a change| D[Deploy]
    A -->|new hard cases| G
```
*Figure: offline evals gate changes; online feedback finds new failure cases to add to the golden set.*

This is the code-review instance of the general approach in [Eval Datasets & Metrics](/chapters/eval-fundamentals-golden-sets) and [Regression Evals & CI](/chapters/offline-online-evals-ci).

## Building the golden set

Sources, from best to cheapest:

1. **Real PRs where a bug was later found**: take the commit that introduced it (from a revert or hotfix) as a positive; the label is the later fix.
2. **Human review comments** on historical PRs: each substantive comment is a label (path, line, category).
3. **Injected bugs**: take clean, merged code and plant realistic defects (off-by-one, missing await, SQL string formatting, swallowed exception). Cheap and controllable, but can be unrepresentative.
4. **Clean PRs**: merged changes with no review problems; essential for measuring false positives.
5. **Traps**: code that looks wrong but is correct (guarded by a caller).

Aim for 50-200 cases; keep a frozen **test split** you do not tune against. Store per case: repo snapshot or diff, ground-truth issues `{path, line_start, line_end, category, severity, description}`.

## Matching findings to labels

```python
def matches(finding, label, *, window=3) -> bool:
    return (
        finding.path == label.path
        and label.line_start - window <= finding.line <= label.line_end + window
        and (finding.category == label.category or semantically_same(finding, label))
    )

def score(findings, labels):
    tp_labels = {i for i, l in enumerate(labels) if any(matches(f, l) for f in findings)}
    tp_findings = [f for f in findings if any(matches(f, l) for l in labels)]
    precision = len(tp_findings) / len(findings) if findings else 1.0
    recall = len(tp_labels) / len(labels) if labels else 1.0
    return precision, recall
```

Notes:

- A finding that points at a real problem **not in your labels** counts as a false positive here; review these manually and add true ones to the labels (labels are never complete).
- `semantically_same` is often an LLM judge ("do these two descriptions refer to the same defect?"). Validate the judge against human decisions on a sample ([LLM-as-Judge](/chapters/llm-as-judge)).
- Report **per category** (security, bug, perf) and per severity; an average hides that you are great at SQL injection and blind to races.
- Count duplicates once; otherwise one issue flagged on 5 lines inflates precision.

## Metrics table

| Metric | Definition | Use |
|--------|-----------|-----|
| Precision | real findings / posted findings | Trust; usually the gating metric |
| Recall | found labels / all labels | Value; watch for drops when raising thresholds |
| F-beta (beta < 1) | weighted harmonic mean favouring precision | Single number for comparisons |
| Location accuracy | findings on the right line / matched findings | Anchoring bugs |
| Severity agreement | matches with same severity | Triage quality |
| Cost per review | tokens x price | Budget |
| p50/p95 latency | time to post | UX |
| Acceptance rate | comments resolved-with-change or thumbs-up / posted | Online truth |

## Online signals

- **Resolved with a code change** touching the commented lines: strong positive. **Resolved without change** or dismissed: ambiguous or negative.
- Explicit feedback (thumbs, "not useful" reason codes) is sparse but high quality.
- **Escaped defects**: bugs later fixed in code the bot reviewed and passed. Hard to attribute but the true measure of recall.
- Guard against Goodhart: if you optimise acceptance rate alone, the bot learns to say only obvious things.

## Running evals in CI

```python
# pytest-style regression gate
import json, pathlib, pytest

CASES = [json.loads(p.read_text()) for p in pathlib.Path("evals/cases").glob("*.json")]

@pytest.fixture(scope="session")
def results():
    return run_all(CASES)          # runs reviewer, returns scored results

def test_precision_floor(results):
    assert results.precision >= 0.80

def test_recall_floor(results):
    assert results.recall >= 0.55

def test_no_security_regression(results):
    assert results.by_category["security"].recall >= results.baseline["security"].recall - 0.05
```

LLM output is stochastic: run each case 3 times or set temperature low, compare **aggregates** and use a tolerance rather than exact equality.

## Real-world examples

- Teams building reviewers publish internal benchmarks of injected bugs and compare models on them; model upgrades are gated on these numbers.
- Open datasets of code-review comments from open-source repositories are used as noisy labels, then cleaned by hand.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Injected bugs | Cheap, many | Synthetic, easy to overfit |
| Real historical bugs | Representative | Few, labelling effort |
| LLM judge for matching | Handles paraphrase | Adds judge error and cost |
| Line-window matching | Deterministic | Misses same-bug-different-line |
| Online-only measurement | Real behaviour | Slow, noisy, risky to learn on users |

## Common pitfalls

- A golden set made only of positives, so precision is unmeasured.
- Tuning prompts on the same cases you report.
- Treating unlabelled real findings as wrong forever.
- Comparing runs with different diff-filter or context settings, so the change you credit is not the one that happened.
- Reporting one overall F1.
- Ignoring variance: a +2% change inside run-to-run noise.

## Interview questions

### Q: How do you know a new prompt is better?
Run the frozen golden set before and after, with repeated runs, and compare precision, recall per category and cost against a tolerance. Inspect the diff of individual findings, not only aggregates. Ship behind a flag and watch acceptance rate.

### Q: How do you build ground truth cheaply?
Mine reverts and hotfix commits for real bugs, historical human review comments, plus injected defects and clean/trap examples. Keep a frozen test split and add every production miss.

### Q: Why is recall hard to measure?
Labels are incomplete and a missed bug is invisible unless someone finds it later. Use injected bugs, escaped-defect tracking and expert re-review of samples.

## Further reading

- Documentation of an eval framework you use (for example promptfoo, DeepEval, Ragas, Braintrust).
- Papers on automated code review datasets and LLM-as-judge reliability.
- Related chapters: [Reducing False Positives & Noise](/chapters/reducing-false-positives), [Eval Datasets & Metrics](/chapters/eval-fundamentals-golden-sets), [Regression Evals & CI](/chapters/offline-online-evals-ci), [Testing with pytest](/chapters/python-pytest).

## Hands-on practice

Build a 15-case golden set and a scorer, then use it to compare two prompt versions.

### Setup

Your review lab, `pytest`, and a repo with some history (`git log --grep=fix` helps find bugs).

### Steps

1. Create 15 case files: 6 real or injected bugs, 5 clean diffs, 4 traps. Include labels with line ranges.
2. Implement `matches` and `score`; print precision and recall overall and per category.
3. Run prompt v1 three times and record the spread.
4. Change the prompt (v2), rerun three times, compare against the spread.
5. Add pytest floors and make one run fail on purpose by loosening a prompt rule.

### Done when

- [ ] The suite runs with one command and prints per-category metrics.
- [ ] You can say whether v2 beats v1 outside the run-to-run noise.
- [ ] The clean and trap cases produce a measurable false-positive rate.
- [ ] A deliberately worse prompt makes a test fail.

### Stretch

- Replace line-window matching with an LLM judge and report how often it disagrees with you on 20 pairs.
