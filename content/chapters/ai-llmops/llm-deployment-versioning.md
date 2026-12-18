---
title: Deployment, Scaling & Versioning Prompts/Models
slug: llm-deployment-versioning
category: ai-llmops
order: 6
must: false
xp: 10
summary: Ship LLM apps safely by versioning prompts and models as artifacts, gating releases with evals, rolling out gradually, scaling stateless workers and handling provider deprecations.
readingMinutes: 17
exercises: []
---

## TL;DR

- In an LLM app, **prompt, model, parameters, tools, retrieval config and guardrail rules** are all part of the release. Change any one and behaviour changes, so each must be versioned and traceable.
- Treat prompts like code: version control or a prompt registry, review, tests (evals), staged rollout, rollback by flag.
- Pin **model versions** (dated snapshots, not floating aliases) in production; providers deprecate models, so plan migrations with evals and canaries.
- Scale the **stateless API tier** horizontally; LLM calls are slow, IO-bound and rate-limited, so concurrency limits, queues and backpressure matter more than CPU.
- Release safely with offline evals, shadow traffic, canary or A/B, and online score monitoring ([Canary Releases](/chapters/canary-releases), [Feature Flags](/chapters/feature-flags)).

## What is a "release" in an LLM app

```mermaid
flowchart LR
    subgraph Release bundle
      P[Prompt templates<br/>vN]
      M[Model + params<br/>snapshot id]
      T[Tools / schemas]
      R[Retriever config<br/>index version, top_k]
      G[Guardrail rules]
    end
    Release --> EV[Offline evals]
    EV -->|pass| SH[Shadow / canary 5%]
    SH -->|scores ok| FULL[100%]
    SH -->|regression| RB[Rollback by flag]
    FULL --> MON[Online monitoring<br/>scores, cost, latency]
    MON --> EV
```
*Figure: a release bundles prompt, model, tools, retrieval and guardrails; evals gate it, a canary exposes it, monitoring closes the loop.*

Record the bundle id on every trace and response metadata (`prompt_version`, `model`, `index_version`) so you can answer "what changed?" ([Observability & Tracing](/chapters/llm-observability-tracing)).

## Versioning prompts

Options, simplest first:

| Approach | How | Fits |
|----------|-----|------|
| Prompts in the repo (files/templates) | Reviewed in PRs, deployed with code | Small teams, prompts tied to code |
| Prompt registry (for example Langfuse prompt management) | Versions and labels (`production`, `staging`) fetched at runtime; change without redeploy | Non-engineers edit; fast rollback |
| Config in DB/feature-flag service | Flag selects version per user/tenant | A/B tests, per-tenant behaviour |

```python
from dataclasses import dataclass
from string import Template

@dataclass(frozen=True)
class PromptVersion:
    name: str
    version: int
    template: str
    model: str            # pinned snapshot id
    temperature: float = 0.2

    def render(self, **vars) -> str:
        return Template(self.template).substitute(**vars)   # fails loudly on a missing variable

REGISTRY = {
    ("summarise", 3): PromptVersion("summarise", 3, "Summarise for $audience:\n$text",
                                    model="gpt-4o-mini-2024-07-18"),
}

def get_prompt(name: str, user_id: str, flags) -> PromptVersion:
    v = flags.variant(name, user_id)       # e.g. 3 for 95% of users, 4 for 5%
    return REGISTRY[(name, v)]
```

Rules: immutable versions (never edit in place), labels that move (`production` points to v3), changelog with reason, and an eval run linked to each promotion. Test templates for missing variables and injection of user text into the wrong slot.

## Versioning models

- Use **dated snapshot ids** where the provider offers them; floating aliases ("latest") can change behaviour overnight.
- Providers publish deprecation schedules; track them and schedule migrations. Keep a fallback model in your [gateway](/chapters/provider-routing-fallbacks) for outages and retirements.
- Model change = new release: rerun full evals, compare cost and latency, check output format regressions, canary.
- For self-hosted models also pin the engine version, weights revision (commit hash), quantisation and chat template ([Open-Source Models & Self-Hosting](/chapters/self-hosting-open-models)).
- Embedding model changes require **re-embedding the entire index** (vectors are not comparable across models): build a new index, dual-read or shadow compare, then switch alias ([RAG Ingestion Pipelines & Freshness](/chapters/rag-ingestion-freshness)).

## Release process

1. **Offline evals** on the golden set; compare to the production baseline with a tolerance ([Regression Evals & CI](/chapters/offline-online-evals-ci)).
2. **Shadow mode**: run the new version on a copy of live traffic, store outputs, score them, show nothing to users.
3. **Canary / A/B**: 1-5% of traffic, compare online scores, cost, latency, error rate and guardrail triggers.
4. **Ramp** gradually; automatic rollback on SLO or score breach.
5. **Postmortems** add failing cases to the eval set.

```python
def route_version(user_id: str, percent_new: int) -> str:
    import hashlib
    bucket = int(hashlib.sha256(user_id.encode()).hexdigest(), 16) % 100   # sticky per user
    return "v4" if bucket < percent_new else "v3"
```

Sticky bucketing keeps a user on one variant across a conversation.

## Scaling the serving tier

- **Stateless API pods** behind a load balancer; conversation state in Redis/Postgres, not memory ([Autoscaling](/chapters/autoscaling), [Docker & Containers](/chapters/docker-containers)).
- Work is IO-bound waiting on providers: use async endpoints and tune concurrency per pod ([Async Endpoints & Concurrency](/chapters/fastapi-async-concurrency)). Autoscale on in-flight requests or queue depth rather than CPU.
- **Provider rate limits** are the real ceiling: central limiter, retries with jittered backoff, multiple keys/regions, fallbacks ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)).
- **Long jobs** (batch evals, ingestion, agents running minutes) go to queues and workers with retries and idempotency ([Background Tasks & Workers](/chapters/fastapi-background-tasks-workers)).
- **Backpressure:** bound queues, return `429`/`503` with `Retry-After`, shed low-priority work first.
- **Self-hosted GPU tier:** slow cold starts (loading weights), so keep warm replicas, scale on concurrent requests/queue length, use a gateway for spillover to APIs.
- Timeouts and circuit breakers everywhere; a stuck provider must not exhaust your worker pool ([Circuit Breaker](/chapters/timeouts-retries-circuit-breakers)).

## Config as code and environments

- Separate dev/staging/prod keys and budgets; never share production keys with notebooks.
- Secrets in a manager, not images ([Secrets Management](/chapters/secrets-management)).
- Infrastructure and gateway config in version control ([Infrastructure as Code](/chapters/infrastructure-as-code)).
- Run a **smoke eval** (10 cases) after every deploy against staging and production.

## Real-world examples

- A team promoted a "small tweak" to a system prompt directly in production; refunds-policy answers regressed for a week because nothing tagged traces with prompt versions. Afterwards: registry, labels, eval gate, canary.
- A provider retired a model snapshot with notice; teams with pinned ids, evals and a gateway fallback migrated in a day, others scrambled.
- An embedding model upgrade was rolled out via a new index plus alias swap, with shadow retrieval comparison before cutover.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Prompts in git | Review, history, atomic with code | Redeploy to change |
| Runtime registry | Fast iteration, rollback | Another dependency; drift from tested code |
| Floating model alias | Automatic improvements | Silent behaviour change |
| Pinned snapshot | Reproducible | Forced migrations on deprecation |
| Shadow traffic | Safe real-world data | Double cost |
| Canary on user traffic | Real signal | Some users see regressions |

## Common pitfalls

- Editing the production prompt in a UI with no eval and no version on traces.
- Changing prompt, model and retrieval in one release, so you cannot attribute a regression.
- Autoscaling on CPU for IO-bound LLM calls.
- Per-pod rate limits that together exceed the provider quota.
- Ignoring deprecation emails.
- Forgetting to re-embed after switching embedding models.
- Sticky sessions missing, so a conversation flips between prompt versions.

## Interview questions

### Q: How do you version and roll out a prompt change safely?
Immutable versions in git or a registry, run evals against the golden set, shadow or canary a small percent with sticky bucketing, monitor online scores, cost and latency, promote via a label or flag, keep rollback one click away, and tag every trace with the version.

### Q: What changes between a code deploy and an LLM app deploy?
More artifacts change behaviour (prompts, model, tools, retrieval, guardrails) and outputs are probabilistic, so tests are statistical evals with tolerances, rollouts need online quality metrics, and external model deprecations force releases you did not choose.

### Q: How do you scale an LLM API service?
Stateless async pods, autoscale on concurrency or queue depth, central rate limiting and retries against provider quotas, queues for long work, bounded backpressure, fallbacks, and GPU pools with warm replicas if self-hosting.

### Q: A provider deprecates your model in 60 days. Plan?
Inventory usages, run evals on candidate replacements, compare cost/latency, adjust prompts, shadow and canary, migrate by flag, keep the old route until the cutoff, and update fallbacks.

## Further reading

- Langfuse prompt management docs; your provider's model deprecation and versioning pages.
- Google SRE book chapters on release engineering and canarying.
- Related chapters: [Regression Evals & CI](/chapters/offline-online-evals-ci), [Blue-Green Deployment](/chapters/blue-green-deployment), [CI/CD Pipelines](/chapters/ci-cd-pipelines), [Testing & Deploying FastAPI](/chapters/fastapi-testing-deploying).

## Hands-on practice

Add prompt versioning, a canary split and a rollback flag to a small FastAPI LLM endpoint.

### Setup

Python 3.12+, `uv add fastapi uvicorn openai pydantic`, an API key, and a 10-case golden set (JSON file).

### Steps

1. Create two prompt versions (v1 terse, v2 detailed) in a registry dict with pinned model ids.
2. Add a `FLAGS` file/env controlling `percent_new` and use sticky bucketing by user id.
3. Return `prompt_version` and `model` in response headers and log them.
4. Write `eval.py` that runs the golden set for a given version and prints score, mean tokens and latency.
5. Simulate a bad release (v2 with a broken instruction), show the eval catching it and set `percent_new=0` to roll back without redeploying.
6. Add a smoke eval that runs on startup in a `/healthz/deep` endpoint (cached for 5 minutes).

### Done when

- [ ] Every response and log line carries the prompt version and model.
- [ ] The same user id always gets the same variant at a given percentage.
- [ ] The bad version fails the eval gate and a rollback takes one config change.
- [ ] You can show a table comparing v1 and v2 on score, tokens and latency.

### Stretch

- Move prompts into Langfuse prompt management and fetch the `production` label at runtime with a local cache fallback.
