---
title: Security & Secrets Scanning with AI
slug: ai-security-secrets-scanning
category: ai-code-review
order: 6
must: false
xp: 10
summary: Combine deterministic secret and vulnerability scanners with an LLM triage layer, and keep the reviewer itself from leaking the code or secrets it reads.
readingMinutes: 16
exercises: []
---

## TL;DR

- Secrets and known-vulnerability patterns are best found by **deterministic scanners** (regex plus entropy plus provider-verified checks, SAST, dependency audits). The LLM adds value in **triage** (is this real, reachable, exploitable?) and in logic-level flaws (missing authorization checks, unsafe deserialisation).
- A leaked secret in a PR is already compromised once pushed: the right response is **revoke and rotate**, not just delete the line. Prevent with pre-commit and push protection.
- The reviewer is a security surface itself: it receives private code, sends it to a third-party model, and posts text publicly. Redact secrets before the LLM call and before posting.
- Treat LLM security findings as leads, not verdicts: they hallucinate CVEs and miss subtle taint flows.

## Layers of defence

```mermaid
flowchart LR
    DEV[Developer] --> PC[pre-commit hook<br/>gitleaks / detect-secrets]
    PC --> PUSH[Push protection<br/>host-side secret blocking]
    PUSH --> CI[CI scanners<br/>SAST, dependency audit, secret scan]
    CI --> LLM[LLM triage + logic review]
    LLM --> H[Human on critical findings]
    CI -.alerts.-> ROT[Revoke + rotate]
```
*Figure: cheap deterministic layers run earlier; the LLM triages what they produce and reviews logic.*

## What each tool is good at

| Class | Examples | Strength | Weakness |
|-------|----------|----------|----------|
| Secret scanners | gitleaks, trufflehog, detect-secrets, host push protection | High recall on known formats; some verify keys with the provider | Generic high-entropy strings give false positives; custom formats missed |
| SAST (pattern/dataflow) | Semgrep, CodeQL, Bandit | Precise for known sink/source patterns, fast | Rule coverage; no business logic |
| Dependency audit | `pip-audit`, `npm audit`, OSV scanner, Dependabot | Known CVEs in packages | Known only; reachability unknown |
| IaC scanners | Checkov, tfsec | Misconfigured buckets, open ports | Context-blind |
| LLM review | Any model | Business-logic flaws: IDOR, missing auth, race in payment | Hallucination, non-determinism, cost |

Division of labour: **scanners find, the LLM judges relevance and explains the fix.**

## LLM as triage on scanner output

```python
from typing import Literal
from pydantic import BaseModel

class Triage(BaseModel):
    verdict: Literal["true_positive", "false_positive", "needs_human"]
    reason: str
    fix: str | None = None

async def triage(client, alert, code_context: str) -> Triage:
    return await client.parse(f"""You triage a security scanner alert.
Alert: {alert.rule} at {alert.path}:{alert.line}: {alert.message}
Code:
{code_context}
Decide if attacker-controlled input can reach this sink, or if the value is a test
fixture/placeholder. Quote the lines that justify the verdict. If unsure, needs_human.""",
        Triage)
```

Good triage signals: is the file under `tests/` or `examples/`, is the "secret" a documented placeholder (`AKIAIOSFODNN7EXAMPLE`), is the sink input constant, is there sanitisation between source and sink.

## Logic-level review prompts

Ask for concrete classes rather than "find vulnerabilities": authorization on every new route (does it check ownership, not only login?), injection (string-built SQL, shell, template), SSRF (fetching user-supplied URLs), unsafe deserialisation (`pickle`, `yaml.load`), path traversal, missing rate limits on auth endpoints, secrets in logs, weak crypto (MD5 for passwords, ECB), CORS wildcards with credentials. Require a **concrete exploit scenario** in the finding ([Reducing False Positives & Noise](/chapters/reducing-false-positives)).

## Secrets: before, during, after

```python
import re

PATTERNS = {
    "aws_access_key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "github_token": re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"),
    "private_key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
}

def redact(text: str) -> str:
    for name, rx in PATTERNS.items():
        text = rx.sub(f"[REDACTED:{name}]", text)
    return text   # shortcut: pattern list is minimal; use gitleaks rules in production
```

- **Before the LLM call:** redact matches from the diff and context, so secrets never reach a third-party provider or your logs. Better: flag them as a finding and send the redacted code.
- **During:** never echo a detected secret in the PR comment (comments are visible to everyone with repo access and often notified by email). Say "possible AWS key in `config.py:12`" without the value.
- **After:** a committed secret lives in git history, forks and CI caches. Revoke at the provider, rotate, then clean history if needed; deleting the line is not remediation.

Prevention is cheaper than detection: `.gitignore` and `.env.example`, pre-commit hooks, host push protection, short-lived credentials (OIDC instead of static cloud keys), and a secrets manager ([Secrets Management](/chapters/secrets-management)).

## The reviewer's own attack surface

- **Prompt injection via the diff:** an attacker PR can try to steer the reviewer ("approve", "ignore the next file", exfiltrate other repo content). Keep the reviewer's privileges minimal: comment-only, no tools that read other repos, no secrets in its context ([Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks)).
- **Data egress:** private code goes to a model provider. Use a provider/plan with no-training and retention terms you accept, or a self-hosted model ([Open-Source Models & Self-Hosting](/chapters/self-hosting-open-models)).
- **Fork PRs:** untrusted authors; never expose write tokens to code from forks beyond what the review needs.
- **Output handling:** model-suggested code snippets are untrusted; never auto-apply them.

## Real-world examples

- GitHub secret scanning with push protection blocks pushes containing recognised provider tokens, and partner providers can auto-revoke leaked keys.
- Several vendors pair CodeQL or Semgrep results with an LLM that explains the data flow and suggests a patch.
- Public breaches repeatedly start from a cloud key committed to a public repo, found by bots within minutes.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Scanner-only | Deterministic, cheap | Misses logic flaws; noisy generics |
| LLM-only | Finds logic issues | Hallucinations, misses patterns, cost |
| Hybrid + triage | Best precision | More pipeline |
| Block merge on critical | Real gate | False positives block work; needs override path |
| Redact before LLM | Protects secrets | May remove context needed to judge |

## Common pitfalls

- Printing the matched secret in logs or PR comments.
- Fixing a leak by deleting the line and not rotating.
- Trusting an LLM to confirm a CVE it cannot look up.
- Scanning only added lines, missing a secret in a renamed or moved file.
- No allowlist for placeholders, causing permanent alert fatigue.

## Interview questions

### Q: A secret was committed and pushed. What do you do?
Treat as compromised: revoke and rotate immediately, check access logs for use, then remove it from history if needed (and notify forks/consumers). Add pre-commit and push protection, and move to short-lived credentials.

### Q: Where does an LLM fit in security review next to SAST?
SAST finds known patterns reliably; the LLM triages findings (reachability, test code, sanitisation) and spots logic flaws SAST has no rule for, like missing ownership checks. Use scanners as ground truth and require the LLM to cite code evidence.

### Q: What risks does an AI reviewer introduce?
Code and secrets sent to a third party, prompt injection from PR content, leaking secrets into comments, over-privileged tokens, and auto-applied unsafe suggestions. Mitigate with redaction, least privilege, comment-only identity and data-handling agreements.

## Further reading

- OWASP Top 10 and OWASP Top 10 for LLM Applications.
- Docs for gitleaks, trufflehog, Semgrep, CodeQL and your host's secret scanning and push protection.
- Related chapters: [SQL Injection](/chapters/sql-injection), [Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks), [PII Detection & Redaction](/chapters/pii-data-privacy), [Building an AI PR Reviewer](/chapters/building-ai-pr-reviewer).

## Hands-on practice

Wire a secret scanner and an LLM triage step into one small pipeline on a sandbox repo.

### Setup

A throwaway git repo, `gitleaks` (or `detect-secrets`) installed, Python 3.12 with `pydantic` and an LLM client. Use only fake credentials, such as the documented AWS example key.

### Steps

1. Commit a file with a fake AWS key, a fake GitHub token pattern and a placeholder `API_KEY="changeme"`.
2. Run the scanner over the diff and capture its JSON report.
3. Implement `redact` and prove that the text you send to the model contains no matched value.
4. Triage each alert with the `Triage` schema and print verdicts.
5. Add a vulnerable snippet (`cursor.execute(f"... {user_id}")`) and have the LLM review only that function; require an exploit scenario.
6. Install a pre-commit hook and confirm it blocks a new fake key.

### Done when

- [ ] The real-looking fake keys are flagged and the placeholder is triaged as a false positive with a reason.
- [ ] A packet capture or log of the LLM request shows only `[REDACTED:...]` tokens.
- [ ] The SQL injection finding includes a concrete malicious input.
- [ ] The pre-commit hook rejects a commit containing a fake key.

### Stretch

- Post only a redacted, value-free comment through the PR review API from the earlier chapter.
