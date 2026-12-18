---
title: Tool & Permission Sandboxing for Agents
slug: agent-sandboxing-permissions
category: ai-guardrails
order: 5
must: false
xp: 10
summary: Limit what a tricked or mistaken agent can do by scoping tools, credentials and network access, isolating code execution, and requiring approval for risky actions, enforced in code rather than in prompts.
readingMinutes: 13
exercises: []
---

## TL;DR

- Assume the model **will** be manipulated ([Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks)) or simply make mistakes. Safety must come from **what the agent is able to do**, enforced **outside the model**.
- Principles: **least privilege** (smallest tool set and scopes), **the user's authority, not the agent's** (act with the end user's permissions), **default deny**, **defense in depth**, and **human approval for irreversible or external actions**.
- Isolate **code execution and file/network access** in sandboxes (containers, gVisor, Firecracker microVMs, WebAssembly, or managed sandbox services) with no ambient credentials, resource limits and an egress allow-list.
- Validate every tool call's **arguments** with schemas and business rules; treat the model's output as untrusted input, like a user's form field.
- Log and audit every action; add **budgets** (steps, tokens, spend, time) as a safety control.

## Threat model

```mermaid
flowchart LR
    A["Attacker content or model error"] --> M["Agent / model"]
    M --> TC["Tool call (name + args)"]
    TC --> PL{"Policy layer in code"}
    PL -->|"denied"| X["Rejected + logged"]
    PL -->|"needs approval"| H["Human confirms exact action"]
    PL -->|"allowed"| EXE["Executor with scoped credentials"]
    EXE --> SB["Sandbox: filesystem, network, CPU, memory limits"]
```

*Figure: every tool call passes through a code-level policy layer and runs in a constrained executor.*

Harms to prevent: data exfiltration, destructive actions (delete, overwrite, drop), unauthorized spending, privilege escalation, lateral movement (reaching internal services), resource exhaustion, and persistence.

## Layers of control

### 1. Tool design

- Prefer **narrow, purpose-built tools** (`refund_order(order_id, reason)`) over broad ones (`run_sql(query)`, `shell(cmd)`, `http_get(url)`). A powerful generic tool needs strong sandboxing; a narrow tool limits damage by construction.
- Make **read and write tools separate**; give many agents read-only.
- Make tools **idempotent and reversible** when possible (soft delete, drafts instead of sends, dry-run mode).
- Return only the data the model needs ([PII & Data Privacy](/chapters/pii-data-privacy)).

### 2. Authorization in code

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Principal:
    user_id: str
    scopes: frozenset[str]

POLICY = {
    "get_order":    {"scope": "orders:read",  "approval": False},
    "refund_order": {"scope": "orders:write", "approval": True},
    "send_email":   {"scope": "email:send",   "approval": True},
}

def authorize(principal: Principal, tool: str, args: dict, confirm) -> None:
    rule = POLICY.get(tool)
    if rule is None:
        raise PermissionError(f"tool {tool!r} not allowed")           # default deny
    if rule["scope"] not in principal.scopes:
        raise PermissionError(f"missing scope {rule['scope']}")
    if tool == "refund_order" and not order_belongs_to(principal.user_id, args["order_id"]):
        raise PermissionError("order belongs to another user")        # object-level check
    if rule["approval"] and not confirm(tool, args):                   # show exact action to a human
        raise PermissionError("not approved")

def order_belongs_to(user_id: str, order_id: str) -> bool:
    ...  # query your database; never trust the model's claim about ownership
```

Key points: the **principal comes from your auth session, not from model output**; check **object-level ownership** (BOLA/IDOR applies to agents too, see [Authentication vs Authorization](/chapters/authentication-vs-authorization)); validate arguments with Pydantic or JSON Schema before executing; apply allow-lists for domains, paths and commands.

### 3. Credentials

Do not give the agent a long-lived powerful key. Use **short-lived, scoped tokens** minted per user or per task (OAuth scopes, STS-style credentials), keep secrets out of the model context, and make the executor, not the model, attach credentials. For MCP servers see [MCP Security & Auth](/chapters/mcp-security-auth).

### 4. Execution sandbox

Code interpreters, shell tools and browser agents execute untrusted, model-generated actions.

| Isolation | Strength | Notes |
|-----------|----------|-------|
| Plain subprocess | Very weak | Same user, filesystem and network: avoid |
| Container with dropped capabilities, read-only root FS, non-root, seccomp | Moderate | Shares host kernel; container escapes exist |
| gVisor (user-space kernel) | Stronger | Syscall interception, some overhead |
| Firecracker / microVM | Strong | Separate kernel per sandbox; used by many managed services |
| WebAssembly runtime | Strong for supported code | Limited language and library support |

Whatever the technology:

```bash
# Example: constrained container for running generated Python (illustrative flags; harden further for production)
docker run --rm --network none --read-only --tmpfs /tmp:size=64m \
  --cpus 1 --memory 256m --pids-limit 64 --cap-drop ALL \
  --security-opt no-new-privileges --user 65534:65534 \
  -v "$PWD/job:/job:ro" python:3.12-slim python /job/main.py
```

- **No network by default**; if needed, an **egress allow-list** via a proxy. Block link-local and metadata addresses (for example `169.254.169.254`) and internal ranges to prevent SSRF (server-side request forgery).
- **No ambient secrets**: no cloud credentials or environment variables in the sandbox.
- **Resource limits**: CPU, memory, processes, disk, wall-clock timeout.
- **Ephemeral**: new sandbox per task or session; copy out results; destroy after.
- **Filesystem scope**: mount only the files the task needs, read-only where possible.

### 5. Human approval and budgets

Approve actions that are **irreversible, external, costly, or privilege-changing**, showing the exact tool and arguments (not the model's summary of them), because summaries can be manipulated. Avoid approval fatigue by keeping the approval set small and batching low-risk reads. Cap steps, tokens, spend and runtime per task ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)).

### 6. Audit and detection

Log principal, tool, arguments, result, approval, and a trace id. Alert on unusual patterns (many writes, new destinations, denied-call spikes). Keep logs tamper-resistant and redacted.

## Real-world examples

- A coding agent runs each task in a fresh microVM with a repository copy, no credentials, outbound traffic only to a package mirror, and a diff returned for human review rather than direct pushes.
- A finance assistant can read transactions but its only write tool creates a **draft** payment that a human must approve in the banking UI, with the amount and payee shown from the system of record.
- A browser agent is restricted to an allow-list of domains and cannot access the user's password manager or saved sessions; cookies for sensitive sites are not loaded into its profile.

## Trade-offs

- Strong isolation costs startup time, money and engineering effort; use stronger isolation for code execution and multi-tenant settings.
- Approval prompts protect users but slow workflows and cause fatigue; reserve for high-impact steps.
- Narrow tools are safer but mean more tools and less flexible agents; sometimes a generic tool inside a good sandbox is the right trade.
- Per-user scoped credentials add auth plumbing but are the cleanest way to bound blast radius.

## Common pitfalls

- Enforcing permissions in the system prompt ("never delete data") instead of in code.
- A single service account with broad access shared by all users.
- Trusting model-provided user ids, tenant ids or file paths.
- Sandboxes with network access and cloud metadata reachable.
- Path traversal via tool arguments (`../../etc/passwd`); canonicalize and check paths.
- Approval dialogs that show a model-written description instead of raw arguments.
- No limits on loops or spend.

## Interview questions

### Q: How do you secure an LLM agent that can call tools?
Least-privilege narrow tools, authorization in code using the end user's identity and object-level checks, validated arguments, scoped short-lived credentials, sandboxed execution with no network or secrets by default, human approval for risky actions, budgets and audit logs. The model is treated as untrusted.

### Q: Why can't you rely on the system prompt for permissions?
The model can be manipulated by injected content or can err, and prompts are not enforced. Permissions must be enforced by deterministic code on every call.

### Q: Container vs microVM for running model-generated code?
Containers share the host kernel and are lighter but weaker; microVMs (Firecracker) or user-space kernels (gVisor) give stronger isolation at higher overhead. For untrusted multi-tenant code choose the stronger option plus network and resource limits.

### Q: What is excessive agency?
An OWASP LLM risk where the system grants the model more functionality, permissions or autonomy than needed, so errors or attacks have large impact. Mitigate by minimizing tools, scopes and autonomy.

## Further reading

- OWASP Top 10 for LLM Applications (Excessive Agency); OWASP guidance on agentic AI security.
- gVisor and Firecracker documentation.
- Related chapters: [MCP Security & Auth](/chapters/mcp-security-auth), [Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks), [Authentication vs Authorization](/chapters/authentication-vs-authorization).

## Hands-on practice

Add a policy layer and a container sandbox around a toy agent and prove that malicious tool calls are stopped by code.

### Setup

Python 3.12+, Docker. A toy agent that returns scripted tool calls is enough (no LLM needed).

### Steps

1. Implement tools `get_order`, `refund_order`, `read_file(path)` over a small dict and a `workspace/` directory.
2. Implement `authorize` with default deny, scopes, object-level ownership and an approval callback; write tests where a scripted "agent" attempts: an unknown tool, another user's order, and a refund without approval.
3. Make `read_file` safe: resolve the path with `pathlib.Path.resolve()` and reject anything outside `workspace/` (test `../secret.txt` and a symlink).
4. Add a `run_python(code)` tool that executes inside the `docker run` command above; test that network access, writing outside `/tmp`, and an infinite loop (timeout) all fail.
5. Add a step budget of 10 and a spend counter, and test that a looping scripted agent is stopped.
6. Log every decision as JSON lines.

### Done when

- [ ] Every attack in step 2 and 3 is rejected by code and logged.
- [ ] The sandbox has no network, no secrets, and enforces CPU and time limits.
- [ ] Approval prompts display raw arguments.
- [ ] The looping agent stops at the budget.

### Stretch

- Run the sandbox with gVisor (`--runtime=runsc`) if available and compare startup time.
