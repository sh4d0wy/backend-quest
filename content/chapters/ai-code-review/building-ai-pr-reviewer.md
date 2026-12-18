---
title: Building an AI PR Reviewer (GitHub Webhooks + LLM)
slug: building-ai-pr-reviewer
category: ai-code-review
order: 2
must: true
xp: 20
summary: Build a webhook-driven GitHub bot with FastAPI that verifies signatures, fetches the PR diff, calls an LLM and posts one batched review through the pull request review API.
readingMinutes: 25
exercises: []
---

## TL;DR

- Flow: GitHub sends a `pull_request` webhook, you **verify the HMAC signature**, return `202` fast, review in a background job, then post **one review** with inline comments.
- Verify `X-Hub-Signature-256` (`sha256=` + HMAC-SHA256 of the raw body with your secret) using a constant-time compare (`hmac.compare_digest`). Never use `==`.
- Authenticate as a **GitHub App** (installation tokens), not a personal token: scoped permissions, per-repo install, short-lived credentials.
- Post via `POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews` with `commit_id`, `event` and `comments[]`. Get the diff with `Accept: application/vnd.github.v3.diff` on the *get a pull request* endpoint.
- Be **idempotent**: GitHub redelivers, and users push repeatedly. Key work by `(repo, pr, head_sha)`.

## Architecture

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant API as FastAPI webhook
    participant Q as Queue / background task
    participant LLM as LLM provider
    GH->>API: POST /webhook (pull_request, X-Hub-Signature-256)
    API->>API: verify HMAC, parse, filter action
    API-->>GH: 202 Accepted (within seconds)
    API->>Q: enqueue (repo, pr, head_sha)
    Q->>GH: GET /pulls/{n} (Accept: diff)
    Q->>LLM: diff + context, structured output
    LLM-->>Q: findings JSON
    Q->>Q: validate, dedupe, filter
    Q->>GH: POST /pulls/{n}/reviews (event=COMMENT, comments[])
```
*Figure: webhook receipt is separated from the slow LLM work; the bot ends with a single review call.*

GitHub expects the webhook endpoint to respond quickly (within about 10 seconds, otherwise the delivery is marked failed), so never call the LLM inline. See [Background Tasks & Workers](/chapters/fastapi-background-tasks-workers).

## Step 1: receive and verify the webhook

Verify against the **raw bytes**: re-serialising parsed JSON changes whitespace and breaks the HMAC.

```python
import hashlib, hmac, os
from fastapi import FastAPI, Header, HTTPException, Request, BackgroundTasks

app = FastAPI()
SECRET = os.environ["GITHUB_WEBHOOK_SECRET"].encode()

def valid_signature(body: bytes, header: str | None) -> bool:
    if not header or not header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(SECRET, body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header)

@app.post("/webhook", status_code=202)
async def webhook(
    request: Request,
    tasks: BackgroundTasks,
    x_hub_signature_256: str | None = Header(default=None),
    x_github_event: str = Header(default=""),
    x_github_delivery: str = Header(default=""),
):
    body = await request.body()
    if not valid_signature(body, x_hub_signature_256):
        raise HTTPException(401, "bad signature")
    if x_github_event != "pull_request":
        return {"ignored": x_github_event}
    payload = await request.json()
    if payload["action"] not in {"opened", "synchronize", "reopened", "ready_for_review"}:
        return {"ignored": payload["action"]}
    pr = payload["pull_request"]
    if pr.get("draft"):
        return {"ignored": "draft"}
    tasks.add_task(review_pr, payload["repository"]["full_name"],
                   pr["number"], pr["head"]["sha"],
                   payload["installation"]["id"])
    return {"queued": True}
```

Action values to care about: `opened`, `synchronize` (new commits pushed), `reopened`, `ready_for_review`. Ignore the rest (`labeled`, `edited`, ...) unless you build a label trigger.

## Step 2: authenticate as a GitHub App

A GitHub App has a private key. Your service signs a short-lived JWT (RS256, `iss` = app id), exchanges it at `POST /app/installations/{installation_id}/access_tokens` for an **installation token** (valid about one hour), then calls the API with `Authorization: Bearer <token>`. Permissions needed for a commenting reviewer: Pull requests: read and write, Contents: read. Subscribe the app to the Pull request event.

```python
import time, jwt, httpx   # PyJWT (with cryptography installed)

def app_jwt(app_id: str, private_key_pem: str) -> str:
    now = int(time.time())
    return jwt.encode({"iat": now - 60, "exp": now + 9 * 60, "iss": app_id},
                      private_key_pem, algorithm="RS256")

async def installation_token(client: httpx.AsyncClient, installation_id: int) -> str:
    r = await client.post(
        f"https://api.github.com/app/installations/{installation_id}/access_tokens",
        headers={"Authorization": f"Bearer {app_jwt(APP_ID, PRIVATE_KEY)}",
                 "Accept": "application/vnd.github+json"})
    r.raise_for_status()
    return r.json()["token"]
```

Why an App and not a personal access token: the token belongs to a bot identity (comments are not attributed to a human), permissions are per-app and per-install, and credentials expire. Cache installation tokens until shortly before expiry.

## Step 3: fetch the diff and review it

```python
GH = "https://api.github.com"

async def fetch_diff(client, token, repo, number) -> str:
    r = await client.get(f"{GH}/repos/{repo}/pulls/{number}",
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github.v3.diff"})
    r.raise_for_status()
    return r.text
```

For per-file patches with metadata (and pagination) use `GET /repos/{repo}/pulls/{number}/files`; each item has `filename`, `status` and `patch` (absent for binary or very large files). Then run the pipeline from [How AI Code Review Works](/chapters/how-ai-code-review-works): filter, annotate, prompt, validate against diff lines.

## Step 4: post one review

Post a single review instead of N separate comments: one notification, atomic, and you choose the event.

```python
async def post_review(client, token, repo, number, head_sha, summary, findings):
    comments = [
        {"path": f.path, "line": f.line, "side": "RIGHT",
         "body": f"**{f.severity}** ({f.category}): {f.message}"}
        for f in findings
    ]
    r = await client.post(
        f"{GH}/repos/{repo}/pulls/{number}/reviews",
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github+json"},
        json={"commit_id": head_sha, "body": summary,
              "event": "COMMENT", "comments": comments})
    r.raise_for_status()
```

Facts worth knowing about this endpoint:

- `event` is `APPROVE`, `REQUEST_CHANGES` or `COMMENT`; omit it and the review is left `PENDING`. A bot should normally use `COMMENT`: it must not block merges or approve code on its own.
- `commit_id` pins the review to the commit you analysed. If the author pushed meanwhile, the comments still refer to the reviewed commit instead of landing on shifted lines.
- Each comment needs `path` and `body`, plus either `line` (+ `side`, `start_line`, `start_side` for multi-line) or the legacy `position` (offset within the diff, 1 = the line right after the first `@@` header). Prefer `line`/`side`.
- A comment on a line that is not part of the diff makes the whole request fail with `422`. This is why you validate anchors first and, as a fallback, retry without the offending comments and put them in the summary.
- GitHub rate-limits content creation; posting many reviews in a burst can return `403`/`429` with `Retry-After`. Batch, and back off ([Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries)).

## Idempotency and concurrency

```mermaid
flowchart TD
    W[Webhook delivery] --> K{"seen (repo, pr, head_sha)?"}
    K -- yes --> X[Drop: duplicate or redelivery]
    K -- no --> L[Mark in-progress]
    L --> R[Review]
    R --> P[Post review]
    P --> D[Mark done]
    N[New push: new head_sha] --> C[Cancel / supersede older run]
```
*Figure: deduplicate by head commit, and let a newer push supersede an in-flight review.*

- Store `(repo, pr, head_sha)` in a table with a unique constraint; GitHub can redeliver the same delivery (`X-GitHub-Delivery` id) and you can also see two events for one push.
- On `synchronize`, cancel or ignore results of the previous run, and avoid repeating comments already posted: compare new findings with existing review comments (`GET /pulls/{n}/comments`) by `(path, line, fingerprint of message)`.
- Fork PRs: secrets and write tokens behave differently for forks in GitHub Actions; with a GitHub App you still get the installation token, but be explicit about whether you review forks.

## Real-world examples

- Most commercial reviewers are GitHub Apps with exactly this shape: webhook, queue, LLM, review API.
- Teams without an app server run the same logic in **GitHub Actions** on `pull_request`: simpler hosting, but secrets are not exposed to fork PRs by default and each run pays CI startup time.
- Self-hosted variants point the LLM call at an internal [gateway](/chapters/llm-gateway-pattern) for cost control and provider fallback.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| GitHub App + webhook server | Real-time, bot identity, per-install permissions | You operate a service and a private key |
| GitHub Actions workflow | No server, easy secrets | Slower, fork PR limits, tied to CI minutes |
| In-process BackgroundTasks | Trivial | Lost on restart; use a real queue for production |
| Queue (SQS, Celery, ARQ) | Retries, concurrency limits, durability | More moving parts |
| `event=COMMENT` | Safe, non-blocking | No merge gate |
| `REQUEST_CHANGES` | Can gate merges | Bot errors block humans; trust erodes fast |

## Common pitfalls

- Verifying the signature on parsed JSON instead of raw bytes, or comparing with `==`.
- Doing the LLM call inside the request handler, causing delivery timeouts and redeliveries.
- No dedupe, so each redelivery posts a duplicate review.
- Using a long-lived personal token with broad scopes.
- Posting comments on lines outside the diff and losing the whole review to a `422`.
- Reviewing the bot's own comments or other bots' PRs in a loop; filter `sender.type == "Bot"` where appropriate.
- Logging the full webhook payload or diff (may contain secrets or proprietary code).

## Interview questions

### Q: How do you secure a webhook endpoint?
Shared secret configured on the webhook; compute HMAC-SHA256 over the raw request body and compare with `X-Hub-Signature-256` (`sha256=` prefix) using a constant-time function. Reject otherwise. Also restrict event types, keep the endpoint fast, and treat payload fields as untrusted input.

### Q: Why respond 202 and process in the background?
GitHub times out slow deliveries and may redeliver. Acknowledge after verification and enqueue, so LLM latency (seconds to minutes) is decoupled from delivery. Add idempotency so redeliveries are harmless.

### Q: App vs personal access token vs Action?
App: best identity and least privilege, short-lived installation tokens, works across many repos. PAT: ties to a human, broad, long-lived. Action: no hosting but limited by CI and fork rules.

### Q: What happens when the author pushes while you are mid-review?
`synchronize` produces a new `head_sha`. Pin the review to the `commit_id` you analysed, cancel or discard stale work, and avoid re-posting comments that already exist.

## Further reading

- GitHub Docs: "Validating webhook deliveries", "Pull request review" REST endpoints, "Authenticating as a GitHub App installation".
- FastAPI docs: `Request.body()` and background tasks.
- Related chapters: [How AI Code Review Works](/chapters/how-ai-code-review-works), [FastAPI Basics & Routing](/chapters/fastapi-basics-routing), [Idempotency](/chapters/idempotency), [Webhooks](/chapters/webhooks).

## Hands-on practice

Run the bot against a private test repository and make it post one review on a PR.

### Setup

Python 3.12+, `uv add fastapi uvicorn httpx pyjwt cryptography pydantic`, a tunnel to localhost (for example `ngrok http 8000` or `cloudflared tunnel`), a throwaway GitHub repo and a GitHub App you create under your account (permissions: Pull requests read/write, Contents read; event: Pull request; webhook URL = tunnel `/webhook`, plus a secret). Install the app on the test repo.

### Steps

1. Implement `/webhook` with signature verification and test it by sending a request with a wrong signature (expect `401`).
2. Implement `installation_token` and print the repo's open PR titles to prove auth works.
3. Implement `fetch_diff`, then a stub reviewer that returns one hard-coded finding on a real added line.
4. Post it with `post_review` and confirm the inline comment appears on the PR.
5. Replace the stub with an LLM call returning the `Review` schema from the previous chapter.
6. Add the `(repo, pr, head_sha)` dedupe table (SQLite is fine), then use "Redeliver" in the app's Advanced tab and confirm no second review.

### Done when

- [ ] A request with a bad or missing signature gets `401` and never reaches your code path.
- [ ] A new PR produces exactly one review with inline comments.
- [ ] Redelivering the same event produces no duplicate.
- [ ] A comment on a non-diff line does not lose the other comments (you retried without it and put it in the summary).
- [ ] No secret or diff content appears in your logs.

### Stretch

- Add a `/review` PR-comment trigger via the `issue_comment` event.
- Move the job to a real queue and cap concurrency at 3.
