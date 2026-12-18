---
title: Reducing False Positives & Noise
slug: reducing-false-positives
category: ai-code-review
order: 4
must: true
xp: 20
summary: Keep an AI reviewer trusted by combining deterministic checks, generate-then-verify passes, confidence thresholds, deduplication, comment budgets and a feedback loop.
readingMinutes: 18
exercises: []
---

## TL;DR

- Developers stop reading a reviewer after a handful of wrong comments. **Precision beats recall** for adoption: a missed nit costs little, a wrong "critical" costs trust.
- Noise has distinct sources: hallucinated bugs, missing context, style nagging, duplicates, repeat comments on every push, and over-long summaries. Each has a different fix.
- The standard toolkit: deterministic tools first, **generate then verify** (a second pass tries to refute each finding), confidence and severity thresholds, dedupe, a per-PR comment budget, and learning from resolved/ignored feedback.
- Measure with **acceptance rate** (comments fixed or thumbs-up) and **false-positive rate** on a labelled set, not comment counts.

## Where noise comes from

```mermaid
flowchart TD
    N[Noisy review] --> A[Hallucinated issue<br/>model invents a bug]
    N --> B[Missing context<br/>caller already guards it]
    N --> C[Style / taste<br/>linter's job]
    N --> D[Duplicates<br/>same issue on 6 lines, or every push]
    N --> E[Too many low-value comments<br/>30 nits bury 1 real bug]
    A --> A1[Verify pass, require failure scenario]
    B --> B1[Richer context, retrieval]
    C --> C1[Ignore rules, run linters first]
    D --> D1[Cluster + fingerprint]
    E --> E1[Budget + severity threshold]
```
*Figure: each noise source maps to a specific mitigation.*

## Mitigation 1: deterministic first

Run ruff, mypy, ESLint, Semgrep, tests, secret scanners before the LLM. Pass their output in as context ("these were already reported, do not repeat") and let the model handle what rules cannot express. This removes the whole style category and anchors the model on facts.

## Mitigation 2: generate, then verify

A cheap, recall-oriented first pass produces candidate findings; a second call (often a stronger model, with more context) receives **one finding at a time** and must answer: is this real, given the code? It can use tools (read the caller, grep).

```python
import asyncio
from pydantic import BaseModel
from typing import Literal

class Verdict(BaseModel):
    verdict: Literal["real", "not_real", "unsure"]
    reason: str
    evidence: list[str]        # file:line quotes that support the verdict

async def verify(client, finding, context: str) -> Verdict:
    prompt = f"""A reviewer claims this issue exists. Try to REFUTE it using the code.
Claim: {finding.message} at {finding.path}:{finding.line}
Code context:
{context}
If the claim is contradicted by the code (for example, the value is validated by a
caller), answer not_real and quote the evidence. Answer real only if you can describe
the exact input that triggers the failure."""
    return await client.parse(prompt, Verdict)   # your structured-output wrapper

async def filter_findings(client, findings, ctx_for):
    verdicts = await asyncio.gather(*(verify(client, f, ctx_for(f)) for f in findings))
    return [f for f, v in zip(findings, verdicts) if v.verdict == "real"]
```

Why it works: refuting is an easier, more grounded task than open-ended bug hunting, and requiring *evidence quotes* makes guessing visible. Cost: roughly one extra call per candidate, so verify only findings above a minimum severity.

## Mitigation 3: thresholds and a budget

```python
def select(findings, *, max_comments=8, min_conf=0.7):
    rank = {"critical": 0, "major": 1, "minor": 2, "nit": 3}
    keep = [f for f in findings if f.confidence >= min_conf and f.severity != "nit"]
    keep.sort(key=lambda f: (rank[f.severity], -f.confidence))
    posted, overflow = keep[:max_comments], keep[max_comments:]
    return posted, overflow          # overflow goes into the summary as a short list
```

A per-PR **comment budget** forces ranking. The overflow is summarised, not dropped silently.

## Mitigation 4: dedupe and stability across pushes

- **Cluster** findings with the same root cause (same message embedding or same rule on adjacent lines) into one comment that lists the lines.
- **Fingerprint** each finding: hash of `(path, normalised message, nearby code text)`. Store posted fingerprints per PR; do not repost on the next `synchronize`, and if a thread was resolved or dismissed, do not reopen it.
- Re-review only **changed hunks since the last reviewed commit**, not the whole PR again.

```python
import hashlib, re

def fingerprint(f, code_window: str) -> str:
    norm = re.sub(r"\W+", " ", f.message.lower()).strip()
    code = re.sub(r"\s+", "", code_window)
    return hashlib.sha256(f"{f.path}|{norm}|{code}".encode()).hexdigest()[:16]
```

Hashing nearby *code text* (not line numbers) keeps the fingerprint stable when lines shift.

## Mitigation 5: feedback loop

Signals: comment resolved after a code change (accepted), thread dismissed or replied "not an issue" (rejected), reaction thumbs, human reviewer saying the same thing later (true positive). Use them to:

1. Compute acceptance rate per rule/category and **auto-mute** categories under a threshold per repo.
2. Feed rejected examples back as "do not flag" few-shot examples or repo-specific rules.
3. Build your eval set ([Evaluating Review Quality](/chapters/evaluating-review-quality)).

## Real-world examples

- Reviewers commonly expose a "learnings" or "instructions" feature where a dismissed comment turns into a repo-specific rule.
- Security-focused tools combine SAST output with an LLM triage step to suppress unreachable or test-only findings.

## Trade-offs

| Technique | Reduces | Costs |
|-----------|---------|-------|
| Verify pass | Hallucinations, missing-context errors | +1 call per finding, latency |
| High confidence threshold | Wrong comments | Lower recall; model confidence is poorly calibrated |
| Comment budget | Overload | May hide a 9th real issue (use summary overflow) |
| Rich context | Context-blindness | Index cost, tokens |
| Auto-mute by feedback | Repeated noise | Needs enough feedback volume; can mute real classes |
| Deterministic-first | Style noise | Tool maintenance |

## Common pitfalls

- Trusting the model's self-reported confidence as calibrated probability. Calibrate it against labelled outcomes.
- Verifying with the *same* prompt and context as generation: it agrees with itself. Give the verifier different context and a refutation task.
- Dropping low-severity findings silently, then not knowing recall fell.
- Line-number-based dedupe, which breaks after every rebase.
- Reposting resolved threads after each push.
- Optimising "fewer comments" without a recall check: you can reach zero noise by saying nothing.

## Interview questions

### Q: Developers say the bot is noisy. What do you do?
Quantify first: label a sample of comments (useful, wrong, nit, duplicate) to see the mix. Then fix by source: ignore rules and linters for style, richer context for missing-context errors, a verify pass for hallucinations, fingerprint dedupe for repeats, a budget for volume. Track acceptance rate weekly.

### Q: Explain generate-then-verify. Why does it help?
Separate recall and precision stages. Candidate generation is permissive; verification asks a narrower question (refute with evidence), possibly with tools and a stronger model. It cuts false positives at the cost of extra calls, which you limit by verifying only serious candidates.

### Q: How do you avoid reposting the same comment every push?
Stable fingerprints based on file and code text rather than line numbers, a store of posted/resolved fingerprints, and reviewing only the incremental diff since the last reviewed commit.

### Q: Precision or recall for a review bot?
Early on precision: trust is fragile and unread comments have zero value. Once trusted, widen recall with opt-in categories, and measure both on a labelled set.

## Further reading

- Papers and blog posts on LLM self-verification and "LLM-as-judge" limits.
- Semgrep and CodeQL docs on triage workflows.
- Related chapters: [How AI Code Review Works](/chapters/how-ai-code-review-works), [Evaluating Review Quality](/chapters/evaluating-review-quality), [LLM-as-Judge](/chapters/llm-as-judge), [Python asyncio](/chapters/python-asyncio).

## Hands-on practice

Add a verify pass and a budget to your reviewer and measure the effect on a small labelled set.

### Setup

The review lab from earlier chapters, `asyncio`, and 8 diffs with known answers (a few planted bugs, a few clean, a few with a "looks wrong but is guarded elsewhere" trap).

### Steps

1. Run the reviewer and label every finding true or false by hand in a CSV.
2. Implement `verify` with a refutation prompt and `evidence` quotes; give it the full changed file.
3. Rerun and compare precision and recall before and after.
4. Add `select` with `max_comments=5` and an overflow list in the summary.
5. Implement `fingerprint`, store posted ones in SQLite, push a trivial commit and confirm no repeats.

### Done when

- [ ] You have a before/after table with precision and recall.
- [ ] At least one trap finding is removed by the verifier with a quoted evidence line.
- [ ] A rebase that shifts line numbers does not change fingerprints.
- [ ] Overflow findings appear in the summary instead of vanishing.

### Stretch

- Add auto-mute: ignore a category once its acceptance rate in your CSV is below 30% over 10 samples.
