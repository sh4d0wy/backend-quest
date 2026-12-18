---
title: Offline vs Online Evals & CI Regression Gating
slug: offline-online-evals-ci
category: ai-evals
order: 6
must: false
xp: 10
summary: Run evals on a fixed dataset before shipping and on live traffic after, and wire them into CI so a prompt, model or retriever change that lowers quality cannot merge unnoticed.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Offline evals** run on a fixed dataset before release: repeatable, comparable, safe. **Online evals** run on real production traffic: representative, but noisy and after the fact.
- You need both. Offline catches regressions before users do; online catches **distribution shift**, new failure types and what the dataset missed, and feeds new cases back into the dataset.
- Put offline evals in **CI**: on every change to a prompt, model version, retrieval config or tool schema, run the suite and **fail the build on regression** beyond a threshold.
- Keep CI evals **fast and cheap** (a smoke set, cached outputs, small judge model) and run the **full suite** nightly or pre-release.
- Treat prompts, model versions and judge prompts as **versioned artifacts** whose changes require passing evals ([Deployment, Scaling & Versioning](/chapters/llm-deployment-versioning)).

## The lifecycle

```mermaid
flowchart LR
    DEV["Change: prompt / model / retriever"] --> OFF["Offline eval on golden set"]
    OFF -->|"pass gate"| REL["Release (canary / A/B)"]
    OFF -->|"fail"| DEV
    REL --> ON["Online monitoring: user feedback, judge on samples, guardrail hits"]
    ON --> MINE["Mine failures and new patterns"]
    MINE --> DS["Add cases to golden set"]
    DS --> OFF
```

*Figure: offline gates protect release; online signals feed new cases back into the dataset.*

## Offline vs online

| | Offline | Online |
|--|---------|--------|
| Data | Curated golden set | Real traffic |
| Timing | Before release, in CI | During and after release |
| Ground truth | Labels or references available | Usually none: use feedback and proxy metrics |
| Strength | Repeatable, safe, comparable | Representative, catches drift |
| Weakness | Can be stale or unrepresentative | Noisy, delayed, user impact already happened |
| Typical metrics | Pass rate, faithfulness, tool accuracy | Thumbs up/down, task completion, escalation or retry rate, latency, cost, judge scores on a sample, guardrail trigger rate |

Online evaluation techniques:

- **Implicit signals**: user rewrites the question, copies the answer, abandons, asks for a human.
- **Explicit feedback**: thumbs, ratings (sparse, biased toward extremes).
- **Sampled LLM judging**: run reference-free judges (faithfulness to retrieved context, policy compliance) on 1 to 10 percent of traffic.
- **A/B tests and canaries**: route a fraction of traffic to the new version and compare outcome metrics with enough sample size.
- **Shadow mode**: run the new version in parallel on live inputs without showing results, then compare offline.
- **Alerts** on metric drops, spikes in refusal rate, guardrail hits, latency or cost per request.

## CI regression gating

A simple, effective gate: compare the candidate's scores with a stored **baseline** and fail if any key metric drops by more than a tolerance, or if specific **must-pass** cases fail.

```python
# eval_gate.py - run in CI after producing candidate.json
import json, sys

TOLERANCE = {"faithfulness": 0.02, "json_valid": 0.0, "tool_accuracy": 0.03}  # allowed drop per metric
MUST_PASS = {"refund-policy-007", "injection-001"}                              # critical case ids

def main(baseline_path: str, candidate_path: str) -> int:
    base, cand = json.load(open(baseline_path)), json.load(open(candidate_path))
    failures = []
    for metric, tol in TOLERANCE.items():
        drop = base["summary"][metric] - cand["summary"][metric]
        if drop > tol:
            failures.append(f"{metric}: {base['summary'][metric]:.3f} -> {cand['summary'][metric]:.3f}")
    for case in cand["cases"]:
        if case["id"] in MUST_PASS and not case["passed"]:
            failures.append(f"must-pass case failed: {case['id']}")
    print("\n".join(failures) or "eval gate passed")
    return 1 if failures else 0

if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
```

Run it from CI, for example a GitHub Actions step `python run_evals.py --out candidate.json && python eval_gate.py baseline.json candidate.json`, with the provider key in the CI secret store. Frameworks integrate the same idea: promptfoo and DeepEval can run in CI and exit non-zero on failed assertions or thresholds; check their docs for current flags.

Design points:

- **Tolerance vs noise**: LLM evals are noisy. Measure run-to-run variance (run the baseline 3 to 5 times) and set thresholds above it, or use paired comparisons and significance tests on per-case results.
- **Hard gates for critical behavior** (safety, schema validity, policy facts) with zero tolerance; **soft gates** (style) as warnings.
- **Update baselines deliberately**: a human-approved step, ideally recorded in the PR.
- **Trigger on relevant paths only**: prompts directory, model config, retriever code, tool definitions.
- **Pin versions** in the run output (model id, prompt hash, judge prompt hash, dataset version) so a result is reproducible.
- **Cost control**: a 30 to 50 case smoke set on every PR with a cheap judge; the full set nightly; cache LLM calls keyed by (prompt, model, params) for unchanged cases; run cases in parallel within provider rate limits ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)).

## Closing the loop

```mermaid
flowchart TD
    P["Production trace"] --> F{"Flagged?<br/>(bad feedback, judge fail, guardrail hit)"}
    F -->|"yes"| R["Human triage"]
    R --> C["Turn into golden-set case with expected behavior"]
    C --> G["Golden set grows"]
    G --> CI["CI gate protects against recurrence"]
```

*Figure: every real failure becomes a permanent regression test.*

## Real-world examples

- A team's PR template requires the eval report link. A model-version bump that looked identical in manual testing failed the JSON-validity gate (97 percent to 90 percent), and they added structured output enforcement before merging.
- A canary of a new prompt shows better judge scores but a 15 percent rise in "talk to a human" clicks; the online metric overruled the offline one and exposed a tone issue the dataset lacked.

## Trade-offs

- Strict gates prevent regressions but slow iteration and can block good changes because of noise; use tolerances and re-runs for borderline results.
- More online sampling gives better coverage but costs money and raises privacy concerns about sending user data to a judge.
- A/B tests give causal answers but need traffic and time; offline evals are fast but only as good as the dataset.

## Common pitfalls

- Treating a single noisy run as pass or fail.
- Gate only on an average, ignoring slices and critical cases.
- Baseline never updated (everything fails) or updated automatically (regressions get baked in).
- Not versioning judge prompts; the "regression" is the judge changing.
- No path from production failures to the dataset.
- CI evals with real side-effecting tools or production keys.

## Interview questions

### Q: Offline vs online evals?
Offline: fixed dataset before release, repeatable, used as a gate. Online: live traffic after release, catches drift and unknown failures using feedback, sampled judges and A/B tests. Use both and feed online failures back into the offline set.

### Q: How would you stop a prompt change from degrading quality?
Version the prompt, run the eval suite in CI comparing with a baseline, gate on thresholds and must-pass cases, require review for baseline updates, then canary in production with monitoring.

### Q: How do you handle noise in gating?
Estimate variance from repeated baseline runs, set thresholds above it, use paired per-case comparisons, re-run borderline failures, and keep critical checks deterministic.

### Q: Online, how do you measure quality with no labels?
Implicit user signals, explicit feedback, reference-free judge metrics on samples (faithfulness, policy compliance), guardrail trigger rates, and A/B outcome metrics like task completion or escalation rate.

## Further reading

- Documentation for promptfoo and DeepEval CI integrations; Langfuse, LangSmith and Braintrust docs on online evaluation and experiments.
- Ron Kohavi et al., "Trustworthy Online Controlled Experiments" for A/B testing.
- Related chapters: [Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets), [LLM-as-Judge](/chapters/llm-as-judge), [Observability & Tracing](/chapters/llm-observability-tracing), [Deployment, Scaling & Versioning](/chapters/llm-deployment-versioning).

## Hands-on practice

Add a regression gate to a repository and prove it blocks a bad prompt change.

### Setup

Python 3.12+, a git repository with `prompts/system.txt`, `golden.jsonl` (from the Eval Fundamentals practice, or any 20 cases), `run_evals.py` that writes `candidate.json` with `summary` and `cases`, and optionally a GitHub repo for Actions.

### Steps

1. Run the suite on the current prompt three times; record the min and max of each metric to estimate noise.
2. Save one run as `baseline.json` and commit it.
3. Write `eval_gate.py` with tolerances above the observed noise and a small must-pass list.
4. Create a branch that damages the prompt (remove a key rule), run the suite and the gate, and confirm it exits non-zero with a readable reason.
5. Create a branch with a harmless wording change and confirm the gate passes.
6. Add a CI workflow (or a `Makefile` target) that runs both steps when `prompts/**` changes.
7. Add a script that appends a flagged production-style failure to `golden.jsonl` and re-run the gate.

### Done when

- [ ] You have measured noise and your tolerance is justified by it.
- [ ] The damaged prompt fails the gate and the harmless change passes.
- [ ] The run output records prompt hash, model id and dataset version.
- [ ] A new failure case can be added to the dataset in one command.

### Stretch

- Replace the threshold check with a paired bootstrap on per-case scores and report a confidence interval.
