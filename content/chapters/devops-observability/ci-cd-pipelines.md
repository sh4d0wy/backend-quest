---
title: CI/CD Pipelines
slug: ci-cd-pipelines
category: devops-observability
order: 6
must: true
xp: 20
summary: Automate build, test and release so every commit is verified and deployable, and understand the stages, branching, artifact and rollback practices that make delivery fast and safe.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Continuous Integration (CI)**: every change is merged frequently into the main branch and automatically built and tested, so integration problems surface in minutes, not at release time.
- **Continuous Delivery**: every passing commit produces a release-ready artifact and can be deployed with one approved click. **Continuous Deployment** goes further: every passing commit is deployed to production automatically.
- A pipeline is a series of **stages** (lint, build, unit tests, package, integration tests, deploy to staging, deploy to production) where cheap, fast checks run first and failure stops the line.
- Build **once**, promote the **same immutable artifact** through environments, with configuration injected per environment. Never rebuild for production.
- Safe delivery pairs the pipeline with progressive rollout ([blue-green](/chapters/blue-green-deployment), [canary](/chapters/canary-releases), [feature flags](/chapters/feature-flags)), automated rollback, and backwards-compatible [database migrations](/chapters/database-migrations).
- Key metrics (DORA): deployment frequency, lead time for changes, change failure rate, time to restore service.

## Why CI/CD

Without automation, releases are rare, large and scary: weeks of merged work, manual test passes, a midnight deploy and a runbook. Big batches mean more can go wrong and it is hard to find which change broke things. CI/CD flips this: small changes, shipped often, each verified automatically. The DORA research (the *Accelerate* book) found that high-performing teams deploy more often **and** have lower failure rates, because small changes are easier to reason about, test and roll back.

## CI, Delivery and Deployment

```mermaid
flowchart LR
    DEV["Developer: push / open PR"] --> CI["CI: build, lint, test"]
    CI --> ART["Versioned artifact (image) in registry"]
    ART --> STG["Deploy to staging + integration tests"]
    STG --> GATE{"Manual approval?"}
    GATE -- "Continuous Delivery: yes" --> PROD["Production"]
    GATE -- "Continuous Deployment: no, automatic" --> PROD
    PROD --> MON["Monitor: SLOs, error rate"]
    MON -- "regression" --> RB["Automated rollback"]
```

*Figure: one path from commit to production; the only difference between delivery and deployment is whether a human approves the last step.*

| Term | Meaning | Human gate |
|------|---------|-----------|
| Continuous Integration | Merge often, auto build and test every change | n/a |
| Continuous Delivery | Always releasable, deploy on demand | Yes, before production |
| Continuous Deployment | Every green commit goes to production | No |

## Anatomy of a pipeline

```mermaid
flowchart TB
    subgraph PR["On every pull request (fast, under 10 min)"]
        L["Lint + typecheck"] --> U["Unit tests"]
        U --> S["Security: dependency audit, secret scan, SAST"]
        S --> B["Build image"]
    end
    subgraph MAIN["On merge to main"]
        B2["Build + tag image with git SHA"] --> P["Push to registry + image scan"]
        P --> I["Integration / contract tests (ephemeral DB)"]
        I --> D1["Auto-deploy to staging"]
        D1 --> E["E2E smoke tests"]
        E --> D2["Progressive deploy to production"]
    end
    PR --> MAIN
```

*Figure: a typical two-phase pipeline, fast feedback on PRs and the full release path on main.*

Typical stages and why they are ordered this way (**fail fast**: cheapest and most likely-to-fail checks first):

1. **Checkout and dependency install** with caching (`node_modules` keyed on the lockfile hash) and `npm ci` for reproducibility.
2. **Lint, format and type check**: seconds, catches many mistakes.
3. **Unit tests**: fast, isolated, run on every push. Parallelize and shard them to keep the pipeline short.
4. **Static security checks**: dependency vulnerability audit, secret scanning, SAST, license checks.
5. **Build the artifact**: a Docker image, tagged immutably with the commit SHA (and optionally a semantic version). Scan it. See [Docker and containers](/chapters/docker-containers).
6. **Integration and contract tests** against real dependencies (Postgres and Redis as service containers or Testcontainers) and API contracts between services.
7. **Deploy to staging**, run smoke and end-to-end tests. Keep E2E tests few: they are slow and flaky.
8. **Deploy to production** with a progressive strategy, then verify with health checks and SLO metrics.

The testing pyramid applies: many unit tests, fewer integration tests, very few E2E tests. An inverted pyramid gives slow, flaky pipelines that people stop trusting.

## A GitHub Actions example

```yaml
name: ci
on:
  pull_request:
  push: { branches: [main] }

permissions: { contents: read }

jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env: { POSTGRES_PASSWORD: test }
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 5s --health-retries 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run lint && npm run typecheck
      - run: npm test
        env: { DATABASE_URL: postgres://postgres:test@localhost:5432/postgres }

  publish:
    needs: test
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions: { contents: read, packages: write }
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with: { registry: ghcr.io, username: "${{ github.actor }}", password: "${{ secrets.GITHUB_TOKEN }}" }
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/acme/api:${{ github.sha }}
```

Equivalents: GitLab CI, Jenkins, CircleCI, Buildkite, Azure DevOps. The ideas are identical: a declarative file in the repo ("pipeline as code"), jobs that run in clean containers or VMs, a dependency graph between jobs, and cached and shared artifacts.

## Artifacts, environments and configuration

- **Build once, deploy many.** The image that passed staging is exactly the bytes that go to production, identified by digest. Rebuilding per environment can produce different results (a dependency moved) and invalidates your testing.
- **Immutable versioned tags** (git SHA), never `latest`, so a rollback means "deploy the previous known-good SHA".
- **Configuration outside the artifact**: environment variables, ConfigMaps, secrets from a vault ([secrets management](/chapters/secrets-management)). Keep environments as similar as possible (twelve-factor "dev/prod parity").
- **Secrets in CI**: use the platform's encrypted secrets or, better, short-lived **OIDC federation** to the cloud (no long-lived keys in CI). Pipelines are a prime attack target: pin third-party actions by commit SHA, give jobs least-privilege tokens, and never expose secrets to jobs triggered by untrusted fork PRs.
- **Reproducible builds and supply-chain security**: lockfiles, pinned base images, generate an SBOM, sign images (cosign, SLSA provenance).

## Branching and merging

- **Trunk-based development**: short-lived branches (hours to a day or two), merged to `main` often, incomplete work hidden behind [feature flags](/chapters/feature-flags). It is the model that best supports CI and what high performers do.
- **GitFlow** (long-lived `develop`, `release`, `hotfix` branches): suits versioned, shipped software, but long-lived branches delay integration and bring merge pain; usually a poor fit for web services.
- Protect `main`: required status checks, code review, no direct pushes, merge queues so merged changes are tested together rather than each against a stale base.

## Deployment, rollout and rollback

The pipeline's last mile decides how risky a release is:

- **Rolling update**: replace instances gradually ([Kubernetes basics](/chapters/kubernetes-basics)).
- **Blue-green**: deploy the full new version beside the old and switch traffic atomically ([blue-green](/chapters/blue-green-deployment)).
- **Canary**: send 1%, 10%, 50% of traffic to the new version, watching metrics, and abort automatically on regression ([canary releases](/chapters/canary-releases)).
- **Feature flags** decouple *deploy* (code is live) from *release* (users see it), so the rollback of a feature is a toggle, not a deploy.

```mermaid
sequenceDiagram
    autonumber
    participant CD as Pipeline
    participant K as Cluster
    participant M as Metrics (SLO)
    CD->>K: Deploy image sha-9f2c to 5% of traffic
    K-->>M: Emit error rate, latency
    CD->>M: Query: error budget burn OK after 10 min?
    M-->>CD: Healthy
    CD->>K: Increase to 50 percent, then 100 percent
    M-->>CD: Regression detected at 50 percent
    CD->>K: Roll back to previous SHA
```

*Figure: a pipeline-driven progressive rollout with an automatic metric gate and rollback path.*

**Rollback** options: redeploy the previous artifact (fast if artifacts are immutable and you keep history), flip back traffic (blue-green), or disable the flag. Rolling *forward* with a quick fix is sometimes right, but you need the choice. Decide the rollback plan before deploying.

### The database is the hard part

Code rolls back easily; schema does not. Make migrations **backward compatible** with the previous app version, using the **expand and contract** pattern: (1) *expand*: add the new nullable column or table; (2) deploy code that writes both and reads the new one; (3) backfill; (4) *contract*: drop the old column in a later release. Never ship a migration that breaks the currently running version, since during a rolling deploy both versions run simultaneously. See [database migrations](/chapters/database-migrations). Run migrations as a separate, controlled pipeline step (or Kubernetes Job), not at app startup on every replica.

## Measuring delivery: DORA metrics

| Metric | Question | Elite benchmark (rough) |
|--------|----------|-------------------------|
| Deployment frequency | How often do we ship to production? | On demand, multiple per day |
| Lead time for changes | Commit to production | Under a day |
| Change failure rate | Share of deploys causing a failure | Under about 15% |
| Time to restore | How fast do we recover? | Under an hour |

First two measure speed, last two stability. They rise together in healthy teams. Pair with [SLOs and error budgets](/chapters/slos-slas-alerting) so release velocity responds to reliability.

## Real-world examples

- **Amazon** has reported deploying to production thousands of times per day (on the order of one every few seconds across teams) using automated pipelines with canary stages and automatic rollback.
- **Etsy and Facebook** are classic trunk-based examples with feature flags decoupling deploy from release.
- **GitOps** (Argo CD, Flux): the pipeline's CD half becomes "commit the new image tag to a config repo, and an in-cluster agent reconciles the cluster to match". Git history becomes the audit trail and rollback is `git revert`. See [infrastructure as code](/chapters/infrastructure-as-code).
- **Notable failures**: Knight Capital (2012) lost around 440 million dollars in 45 minutes after a partial, manual deployment left one server on old code. A reminder to automate deploys and verify uniformity. The 2024 CrowdStrike outage is another example of a content update pushed to all hosts at once with no staged rollout.

## Trade-offs

| Choice | Pros | Cons |
|--------|------|------|
| Continuous deployment | Max speed, tiny batches | Requires strong tests, monitoring, flags and a rollback habit |
| Manual approval gate | Compliance, human judgment | Slower, batches grow, approvals become rubber stamps |
| Monorepo pipeline | Atomic cross-service changes | Needs affected-only builds to stay fast |
| Polyrepo | Independent pipelines per service | Cross-repo changes and versioning pain |
| Many E2E tests | Realistic confidence | Slow, flaky, costly to maintain |
| Self-hosted runners | Control, private network access, cost | Security hardening and maintenance |
| Trunk-based | Fast integration | Requires flags and discipline |

## Common pitfalls

- **Slow, flaky pipelines**: people retry until green and stop trusting failures. Quarantine flaky tests, parallelize, cache dependencies.
- **Rebuilding per environment**, so production runs something never tested.
- **Deploying `latest`**: no traceability and no precise rollback.
- **Secrets in the repo, logs or fork-triggered jobs**; long-lived cloud keys in CI instead of OIDC.
- **Migrations that break the old version** during a rolling deploy.
- **No post-deploy verification**: green pipeline, broken production. Gate on health checks and metrics.
- **"Works in CI" drift**: CI environment differs from production (OS, Node version, missing services).
- **Manual hotfixes that skip the pipeline**, so the fix is not tested and the repo diverges from production.
- **Big-bang releases** hidden inside the pipeline (hundreds of commits per deploy).
- **No rollback rehearsal**: the first time you try it is during an outage.

## Interview questions

### Q: Explain CI vs continuous delivery vs continuous deployment.

CI means developers integrate into the shared branch frequently and every change is automatically built and tested. Continuous delivery extends it so every passing change yields a deployable artifact and production release is a push-button decision. Continuous deployment removes the button: every change passing the pipeline is released automatically.

### Q: What stages would you put in a pipeline for a Node.js API, and in what order?

Install with cached `npm ci`, lint and typecheck, unit tests, dependency and secret scanning, build and scan the container image, integration tests against ephemeral Postgres and Redis, push the immutable image, deploy to staging with smoke tests, then progressive production rollout with metric gates. Order is cheapest and fastest first to fail early and give quick feedback.

### Q: Why "build once, deploy many"?

So that what you tested is exactly what you ship. Rebuilding can pull different dependency versions or base layers. The artifact is immutable and identified by SHA or digest; environment differences are only configuration.

### Q: How do you roll back safely?

Keep immutable artifacts and deploy history so the previous SHA can be redeployed quickly, or flip blue-green traffic, or turn off a feature flag. Make database changes backward compatible (expand and contract) so the old code still works against the new schema. Automate rollback on SLO regression, and rehearse it.

### Q: How do you handle database migrations in a CD pipeline?

Run them as an explicit step before the new code serves traffic, make each migration backward and forward compatible for one version because old and new code run together during rollout, avoid long locks, and split destructive changes into later releases (expand and contract).

### Q: How do you keep secrets safe in CI/CD?

Use the platform's secret store or a vault, scope them to the jobs that need them, prefer short-lived credentials via OIDC to the cloud over static keys, mask them in logs, never expose them to untrusted PR builds, pin third-party actions by SHA, and scan for committed secrets.

### Q: Trunk-based development vs GitFlow?

Trunk-based uses short-lived branches merged daily into main, with flags for unfinished work, which enables true CI and small deploys. GitFlow uses long-lived branches and formal releases, suited to packaged, versioned products but slower and merge-heavy for continuously delivered services.

### Q: What would you do about a flaky test suite?

Treat it as a defect: identify and quarantine flaky tests with tracking, fix root causes (shared state, time dependence, order dependence, real network calls), isolate with fresh containers per run, add targeted retries only as a stopgap, and keep the E2E layer small.

### Q: Which metrics tell you whether your delivery process is healthy?

The four DORA metrics: deployment frequency, lead time for changes, change failure rate and time to restore. Track them over time rather than as targets to game.

## Further reading

- Humble and Farley, *Continuous Delivery*; Forsgren, Humble, Kim, *Accelerate* (DORA metrics).
- GitHub Actions, GitLab CI and Jenkins documentation (pipeline as code, caching, OIDC).
- Google SRE Workbook, chapter "Canarying Releases".
- Related chapters: [Docker and containers](/chapters/docker-containers), [Kubernetes basics](/chapters/kubernetes-basics), [blue-green deployment](/chapters/blue-green-deployment), [canary releases](/chapters/canary-releases), [feature flags](/chapters/feature-flags), [infrastructure as code](/chapters/infrastructure-as-code), [logging, metrics and tracing](/chapters/logging-metrics-tracing).

## Hands-on practice

Write a GitHub Actions pipeline for a small Node.js service and run it locally with `act`, so you see the stages, the fail-fast behavior and the artifact flow without pushing anything. This exercises the chapter's core idea: a pipeline is code that turns every commit into a tested, versioned artifact.

### Setup

Docker running, Node.js 24, and the `act` runner (one of):

```bash
brew install act                 # macOS / Linuxbrew
gh extension install nektos/act  # or via the GitHub CLI
mkdir pipeline-lab && cd pipeline-lab && git init && npm init -y
```

### Steps

1. Add `index.js` exporting an `add(a, b)` function and `test/add.test.js` using the built-in `node:test` runner. Set `"test": "node --test"` in `package.json`.
2. Create `.github/workflows/ci.yml` with `on: [push, pull_request]` and jobs `lint-and-test`, `build` (needs `lint-and-test`) and `deploy` (needs `build`, only when `github.ref == 'refs/heads/main'`).
3. In `lint-and-test` use `actions/checkout`, `actions/setup-node` with `node-version: 24` and `cache: npm`, then `npm ci` and `npm test`.
4. In `build` write the commit SHA to `dist/version.txt` and upload `dist/` with `actions/upload-artifact`. In `deploy` download it and echo the version.
5. Run `act push` and read the output. Then break a test on purpose and run it again to see `build` and `deploy` skipped.
6. Add a `concurrency` group that cancels in-progress runs on the same ref, and a `timeout-minutes: 10` on each job.
7. Add a matrix over Node 22 and 24 to `lint-and-test` and compare the job list.

### Done when

- [ ] `act push` runs the three jobs in order and prints the SHA in `deploy`.
- [ ] A failing test stops the pipeline before `build`.
- [ ] The cache step reports a hit on the second run.
- [ ] No secret or token is hard-coded in the workflow file.

### Stretch

- Add a job that builds a Docker image tagged with the SHA (see [Docker and containers](/chapters/docker-containers)).
- Add a manual-approval environment gate before `deploy` and note which part `act` cannot simulate.
