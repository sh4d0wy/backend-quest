---
title: Human-in-the-Loop, Rollout & Limits (Cost, Large Diffs)
slug: review-rollout-limits-cost
category: ai-code-review
order: 7
must: false
xp: 10
summary: Roll out an AI reviewer safely, keep humans in charge, and handle cost and context limits for large diffs with budgets, chunking, caching and clear skip messages.
readingMinutes: 16
exercises: []
---

## TL;DR

- The AI reviewer is an **assistant**: it comments, humans decide. Start non-blocking (`COMMENT`), never auto-approve, and give authors a cheap way to say "wrong".
- Roll out in stages: shadow mode, opt-in repos, default-on with kill switch, then expand scope as metrics (acceptance rate, noise reports) hold.
- Cost scales with diff size x context x number of calls x pushes. Control it with file filters, size caps, incremental re-review, prompt caching, model tiering and per-repo budgets.
- Large diffs hurt quality as well as cost. Split by file or hunk group, review in parallel, merge, and **say what was skipped**.
- Operate it like a service: logging of what context was sent, SLOs for latency, alerts on error rate and spend.

## Rollout stages

```mermaid
flowchart LR
    S0[Shadow mode<br/>run, do not post<br/>log + compare to humans] --> S1[Pilot repos<br/>opt-in, comment only]
    S1 --> S2[Default on<br/>critical + major only]
    S2 --> S3[Widen scope<br/>minor, more languages]
    S3 --> S4[Optional gating<br/>for narrow, proven checks]
    S1 -. kill switch .-> S0
    S2 -. kill switch .-> S0
```
*Figure: staged rollout with a kill switch back to shadow mode at every stage.*

| Stage | Exit criterion |
|-------|----------------|
| Shadow | Precision on logged findings (labelled by humans) above target |
| Pilot | Acceptance rate and "not useful" rate acceptable; no incident of leaked data |
| Default on | Stable cost per PR; p95 latency below target |
| Gating | A specific check (for example secret detection) with near-zero false positives |

## Keeping humans in the loop

- **Identity and tone:** a bot account, comments phrased as suggestions, a visible "how to give feedback" line.
- **Feedback controls:** thumbs or a reply command (`/ai ignore`, `/ai explain`), per-thread dismissal that is remembered ([Reducing False Positives & Noise](/chapters/reducing-false-positives)).
- **Escalation:** low-confidence critical findings become "needs human attention" in the summary instead of authoritative comments.
- **No auto-merge, no auto-approve, no auto-applied patches.** The model can propose `suggestion` blocks that the author applies with one click after reading.
- **Opt-out and scoping:** path ignore lists, labels like `no-ai-review`, per-repo config. Respect them.
- **Audit trail:** for each review keep model, prompt version, context manifest, cost and findings, so a disputed comment can be explained.

## Where the cost goes

```
cost per review ~ sum over calls of (input_tokens x in_price + output_tokens x out_price)
input_tokens    ~ rules + diff + repo context
calls           ~ files (or chunks) x passes (generate, verify) x pushes per PR
```

Levers, in rough order of impact:

| Lever | Effect |
|-------|--------|
| File filters (lockfiles, generated, binaries, vendored, huge data) | Often 30-70% of tokens |
| Incremental review (only hunks changed since last reviewed commit) | Avoids N x full price for N pushes |
| Prompt caching of static rules/system prompt ([Prompt Caching & Batching](/chapters/prompt-caching-batching)) | Cheaper repeated prefix |
| Model tiering: cheap model for candidates, strong model for verify | Large saving at similar quality |
| Skip trivial PRs (docs-only, version bumps, dependency bot PRs) | Zero cost |
| Batch/async API for non-urgent reviews | Discounted tokens, higher latency |
| Per-repo and per-org monthly budget with graceful degrade | Hard ceiling ([Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy)) |
| Debounce: wait N minutes after the last push before reviewing | Avoids reviewing intermediate commits |

## Large diffs

Problems: exceeds the context window, or fits but quality drops as attention thins ("lost in the middle"), and cost explodes. Strategy:

1. **Triage:** drop noise files, rank remaining files by risk (touches auth, payments, migrations, public API; size of change).
2. **Chunk:** group hunks per file, or related files together, within a token budget per call.
3. **Map-reduce:** review chunks in parallel (bounded concurrency), then a final pass merges, dedupes and writes the summary.
4. **Cap and disclose:** if files exceed a limit, review the highest-risk ones and state exactly which were skipped.

```python
import asyncio

async def review_large(files, review_chunk, *, max_tokens=12_000, concurrency=4, max_files=40):
    ranked = sorted(files, key=lambda f: f.risk, reverse=True)[:max_files]
    skipped = [f.path for f in files if f not in ranked]
    chunks, cur, used = [], [], 0
    for f in ranked:
        if cur and used + f.tokens > max_tokens:
            chunks.append(cur); cur, used = [], 0
        cur.append(f); used += f.tokens
    if cur:
        chunks.append(cur)
    sem = asyncio.Semaphore(concurrency)

    async def run(c):
        async with sem:
            return await review_chunk(c)

    results = await asyncio.gather(*(run(c) for c in chunks))
    return [x for r in results for x in r], skipped
```

A single file larger than the budget is split at function boundaries (AST or tree-sitter) with some overlap, similar to [Chunking Strategies](/chapters/chunking-strategies).

## Reliability and operations

- Idempotent jobs, timeouts, retries with backoff and a **dead-letter** path for repeated failures ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)).
- Fallback behaviour when the LLM is down: post nothing (or one neutral comment), never block the PR.
- Metrics: reviews per day, latency, tokens and dollars per review, skip reasons, validation drops, acceptance rate. Trace each review ([Observability & Tracing](/chapters/llm-observability-tracing)).
- Prompt and model **versioning** with a flag per repo so you can roll back ([Deployment, Scaling & Versioning](/chapters/llm-deployment-versioning)).

## Real-world examples

- Vendors typically offer per-repo instruction files, ignore patterns, a "pause reviews" command, and limits such as maximum files or lines per review.
- Many teams run the bot only when a PR leaves draft or when someone comments a trigger command, trading automatic coverage for cost control.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Review every push | Fast feedback | Cost and noise |
| Review on ready/command | Cheap, less noise | Late feedback |
| Hard size cap | Predictable spend | Big PRs get no review |
| Risk-ranked partial review | Value on what matters | Ranking errors skip real bugs |
| Gating checks | Enforces policy | False positives block people |
| Self-hosted model | Data control, flat cost | Ops burden, weaker quality |

## Common pitfalls

- Launching org-wide on day one, creating a noisy first impression that is hard to undo.
- Silent truncation: the author thinks everything was reviewed.
- Billing surprises from re-reviewing the full PR on each push.
- A bot that can approve or merge.
- No kill switch, no prompt version in logs.
- Counting review volume as success.

## Interview questions

### Q: How would you roll out an AI reviewer to 200 engineers?
Shadow mode to measure precision against human reviews, an opt-in pilot, then default-on for critical and major findings with a kill switch, feedback buttons and per-repo config. Track acceptance rate, noise reports, latency and cost; widen scope only while metrics hold.

### Q: A PR changes 3000 lines across 90 files. How does the reviewer cope?
Filter noise files, rank by risk, chunk within a token budget, review chunks in parallel with bounded concurrency, merge and dedupe, cap the number of files and explicitly list what was skipped.

### Q: How do you control cost?
Filters, incremental review, prompt caching, model tiering, skipping trivial PRs, debounce, batch APIs for async work, and per-repo budgets with graceful degradation.

### Q: Should the bot be able to block merges?
Only for narrow, near-deterministic checks (for example a confirmed secret), with an override path. General LLM findings are advisory because they are probabilistic.

## Further reading

- Provider docs on prompt caching and batch APIs.
- Google's engineering practices on code review (what humans should check).
- Related chapters: [Building an AI PR Reviewer](/chapters/building-ai-pr-reviewer), [Evaluating Review Quality](/chapters/evaluating-review-quality), [Caching & Cost Optimisation](/chapters/llm-cost-optimisation), [Feature Flags](/chapters/feature-flags).

## Hands-on practice

Add budgets, size handling and a kill switch to your reviewer and exercise them with a deliberately huge PR.

### Setup

Your review lab, plus a script that generates a fake PR with 60 changed files (include a lockfile and generated code).

### Steps

1. Add a file filter and print how many tokens it removes.
2. Implement `review_large` with risk ranking (give files under `auth/` or `payments/` a higher risk).
3. Make the summary list skipped files and the reason.
4. Add a per-repo daily token budget in SQLite; when exceeded, post one neutral "budget reached" comment instead of reviewing.
5. Add a `REVIEW_ENABLED` flag (env or table) that makes the webhook return immediately.
6. Record tokens and cost per review in a table and print a daily report.

### Done when

- [ ] The huge PR is reviewed within a bounded number of LLM calls.
- [ ] The summary states exactly which files were skipped and why.
- [ ] Exceeding the budget degrades gracefully without errors.
- [ ] Flipping the flag stops all reviews without redeploying.
- [ ] Cost per review is visible in your report.

### Stretch

- Implement incremental review by diffing `last_reviewed_sha...head_sha` and compare cost on a 5-push PR.
