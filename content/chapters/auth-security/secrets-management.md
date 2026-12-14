---
title: Secrets Management
slug: secrets-management
category: auth-security
order: 12
must: false
xp: 10
summary: Keep passwords, API keys and private keys out of code and images, deliver them at runtime from a dedicated store, and rotate and audit them.
readingMinutes: 13
exercises: []
---

## TL;DR

- A **secret** is any value that grants access: database passwords, API keys, OAuth client secrets, signing keys, TLS private keys, webhook secrets, session-cookie secrets. Configuration like a log level is not a secret.
- **Never commit secrets to Git, bake them into container images, or print them to logs.** Git history is forever; a secret that was ever pushed must be treated as compromised and **rotated**, not just deleted.
- Deliver secrets **at runtime** from a dedicated store (cloud secret manager, HashiCorp Vault, Kubernetes Secrets with encryption, or a platform's encrypted env settings), scoped by least privilege, and audit every read.
- Prefer **short-lived, dynamically issued credentials** and **workload identity** (IAM roles, OIDC) over long-lived static keys. The best secret is one that does not exist.
- Design for **rotation** from day one: two valid versions at once, no restart-the-world, automated schedules.
- Detect leaks early with pre-commit and CI **secret scanning**, and have an incident runbook.

## Where secrets go wrong

```mermaid
flowchart TD
    S[Secret value] --> G["Committed to Git (even once)"]
    S --> I["Baked into Docker image layer"]
    S --> L["Printed in logs or error reports"]
    S --> C["Shared in chat, tickets or email"]
    S --> F["Frontend bundle or mobile app binary"]
    S --> P["Same secret in dev, staging and prod"]
    G --> X[Attacker finds it: scanners watch public repos within minutes]
    I --> X
    L --> X
    C --> X
    F --> X
    P --> X
```
*Figure: the usual leak paths. Bots scan public GitHub pushes continuously, and leaked cloud keys are abused within minutes.*

- **Source control.** Deleting a file in a later commit leaves the secret in history, forks and clones. Cleaning history (git filter-repo) is not enough once pushed: assume it was copied.
- **Images.** `ENV API_KEY=...` or `COPY .env .` writes the secret into an image layer; anyone who can pull the image can read it, even if a later layer deletes the file. See [Docker & Containers](/chapters/docker-containers).
- **Client-side code.** Anything shipped to a browser or mobile app is public. A "secret" in a JavaScript bundle is not a secret; keep real secrets on your server and expose a narrowly scoped, restricted key (for example domain-restricted maps keys) if the client needs one.
- **Logs and APM.** Request dumps, `console.log(process.env)`, and stack traces with connection strings leak widely, to people and systems that were never meant to hold them. See [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing).

## The maturity ladder

| Level | Practice | Problem |
|-------|----------|---------|
| 0 | Hard-coded in source | Public to everyone with repo access, forever |
| 1 | `.env` file on laptop, not committed (`.gitignore`) | Fine for local dev only; copied around by hand in prod |
| 2 | Environment variables injected by the platform (CI, PaaS, container orchestrator) | Visible to anything in the process, `/proc`, crash dumps, child processes; rotation requires redeploy |
| 3 | Dedicated secret store, app fetches at start or on demand | Needs bootstrapping identity; adds a dependency |
| 4 | Dynamic, short-lived credentials via workload identity | More infrastructure, but a leaked credential expires on its own |

Most teams should aim for level 3 in production and level 1 in development.

### The "secret zero" problem

To read from a secret store, the app must authenticate, and that credential is itself a secret. Break the loop with **identity the platform vouches for**, not a stored password: an AWS IAM role attached to the instance or pod, GCP service account via workload identity, Azure managed identity, Kubernetes service account tokens exchanged through OIDC, or SPIFFE identities. The platform proves who the workload is; no long-lived key is stored anywhere.

## Delivery patterns

```mermaid
sequenceDiagram
    autonumber
    participant App as App (pod or instance)
    participant IdP as Platform identity (IAM role / OIDC / service account)
    participant SM as Secret manager (Vault, AWS Secrets Manager, GCP Secret Manager)
    participant DB as Database
    App->>IdP: Request short-lived identity token
    IdP-->>App: Token proving workload identity
    App->>SM: Get secret "prod/db" (authenticated, policy checked, audited)
    SM-->>App: Credentials (optionally dynamic: new DB user with a 1h lease)
    App->>DB: Connect with those credentials
    Note over SM,DB: Lease expires or is revoked, so a stolen credential dies on its own
```
*Figure: workload identity replaces a stored password; the secret manager issues and audits access.*

Common ways to deliver the value:

1. **Environment variables** from the orchestrator: simple, 12-factor friendly ([CI/CD Pipelines](/chapters/ci-cd-pipelines) typically inject them). Weakness: broad visibility inside the process and tooling.
2. **Mounted files** (Kubernetes Secret volumes, Docker/Swarm secrets, the Secrets Store CSI driver): not in `process.env`, file permissions apply, and files can be updated without restart.
3. **SDK fetch at startup or on demand**: the app calls the secret manager directly and caches in memory with a TTL.
4. **Sidecar or agent** (Vault Agent, External Secrets Operator): fetches, renders and refreshes secrets outside the app code.

Remember that Kubernetes `Secret` objects are only base64-encoded by default; enable **encryption at rest** for etcd ([Encryption at Rest](/chapters/encryption-at-rest)), restrict RBAC on them, and prefer an external manager synced in.

```js
// Fetch at startup from a secret manager (AWS SDK v3 shown), fail fast if missing
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');

async function loadDbConfig() {
  const client = new SecretsManagerClient({}); // credentials come from the IAM role, not code
  const out = await client.send(new GetSecretValueCommand({ SecretId: 'prod/db' }));
  if (!out.SecretString) throw new Error('prod/db secret is empty');
  return JSON.parse(out.SecretString); // { username, password, host }
}
```

```js
// Config validation: crash early with a clear (secret-free) message
function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required config: ${name}`); // never print the value
  return v;
}
const jwtSecret = required('JWT_SIGNING_KEY');
```

Do not log configuration objects wholesale. Redact fields named `password`, `token`, `secret`, `authorization`, `apiKey` in your logger.

## Rotation

Credentials leak slowly and silently. **Rotation** limits how long a leaked value stays useful and forces you to prove that replacing it is routine.

```mermaid
flowchart LR
    A["Current secret v1 (in use)"] --> B["Create v2 in the target system, now v1 and v2 both valid"]
    B --> C[Store v2 in secret manager]
    C --> D["Apps pick up v2 (refresh or rolling restart)"]
    D --> E{All consumers on v2?}
    E -->|yes| F[Revoke v1]
    E -->|no| D
```
*Figure: zero-downtime rotation needs an overlap window where both versions are valid.*

- **Two-key overlap.** Support old and new simultaneously (two API keys, two signing keys). For JWT signing keys, publish multiple keys by `kid` and keep verifying with the old one until tokens signed with it expire ([Session vs JWT Authentication](/chapters/session-vs-jwt)).
- **Automate.** AWS Secrets Manager rotation Lambdas, Vault dynamic secrets, cert-manager for certificates ([HTTPS & TLS](/chapters/https-tls)).
- **Apps must reload** secrets or tolerate reconnecting with new credentials (connection pools need to re-authenticate; see [Connection Pooling](/chapters/connection-pooling)).
- **Rotate on events**: employee departure, suspected leak, vendor breach, and on a schedule (90 days is a common default; shorter if automated).
- **Dynamic secrets** go further: Vault creates a unique database user per application instance with a TTL of an hour, and revokes it afterward. Leaks are limited in both scope and time, and each credential traces to one consumer.

## Access control and auditing

- **Least privilege**: each service reads only its own secrets (path-scoped policies like `prod/orders-service/*`), not the whole store. Developers get no prod secret access by default; use break-glass with approval and logging.
- **Separate environments**: dev, staging and prod use different secrets and ideally different accounts, so a leaked dev key cannot touch prod.
- **Audit logs** for every read and change, with alerts on unusual reads (new IP, off-hours bulk access). Treat the secret store as a crown-jewel system: MFA, no shared admin accounts.
- **Per-consumer secrets**: one API key per service or partner so you can revoke individually and see who used it. See [API Keys](/chapters/api-keys).
- **Encrypt and wrap**: secret stores themselves use [envelope encryption](/chapters/encryption-at-rest) with a master key in an HSM or KMS; know where the root of trust is, and how it is unsealed and recovered (Vault's seal/unseal, auto-unseal via cloud KMS).

## Detecting and responding to leaks

**Prevent:**

- `.gitignore` for `.env`, key files, and local config; commit a `.env.example` with fake values.
- **Pre-commit hooks and CI scanning**: gitleaks, trufflehog, detect-secrets. GitHub secret scanning and push protection block known token formats and notify providers, who often auto-revoke.
- **Review** Dockerfiles, build args and CI logs. Use BuildKit `--mount=type=secret` for build-time secrets instead of `ARG`/`ENV`.
- Use **secret masking** in CI so values print as `***`, and avoid `set -x` in scripts handling secrets.

**Respond** (a leaked secret is a compromised secret):

1. **Revoke or rotate immediately.** Do this before any cleanup or investigation, because the value may already be in use.
2. **Assess exposure**: check the provider's audit logs (CloudTrail, API usage) for what the key did since the leak time.
3. **Remove from history** (filter-repo, BFG) and invalidate forks/caches, as hygiene, never as the fix.
4. Find the root cause, add a scanner rule, and record the incident.

## Real-world examples

- **Uber (2016 breach)**: engineers committed AWS credentials to a private GitHub repo; attackers obtained them and accessed an S3 bucket holding data on about 57 million users and drivers. A private repo is not a safe place for secrets.
- **Codecov (2021)**: attackers modified a CI uploader script and harvested environment variables, including customers' tokens and keys, from CI runs for months. Secrets in env vars are exposed to anything running in the same job, which is why short-lived credentials and minimal CI permissions matter.
- **CircleCI (2023)**: malware on an employee laptop stole a session that reached internal systems, and customers were told to rotate every secret stored in CircleCI. The recovery cost depended on how quickly teams could rotate, so rotation automation paid off.
- **Cloud key leaks on public GitHub** are exploited quickly for crypto-mining; AWS and others scan public repos and quarantine detected keys, and GitHub push protection blocks many tokens at push time.
- **HashiCorp Vault, AWS Secrets Manager, Google Secret Manager, Azure Key Vault, Doppler, 1Password Secrets Automation** are the common products; Kubernetes shops often add External Secrets Operator or Sealed Secrets (encrypted secrets that are safe to commit to Git).

## Trade-offs

| Option | Pros | Cons | Use when |
|--------|------|------|----------|
| Environment variables | Simple, portable, universal | Wide visibility, restart to rotate, easy to leak via dumps | Small apps, with a platform that injects them securely |
| Mounted secret files | No `process.env` exposure, live updates | File permission and volume setup | Kubernetes and Docker secrets |
| Cloud secret manager | Managed, audited, IAM-integrated, rotation support | Per-call cost, cloud lock-in, runtime dependency | Default in the cloud |
| HashiCorp Vault | Dynamic secrets, multi-cloud, rich policies | You operate it (HA, unseal, upgrades) | Many environments, dynamic DB credentials |
| Encrypted secrets in Git (SOPS, Sealed Secrets) | GitOps-friendly, versioned | Key management for the encryption key; mistakes leak | Infrastructure-as-code workflows |
| Static long-lived keys | Easy | A leak is useful forever | Avoid; only where nothing better exists |
| Short-lived dynamic credentials | Small blast radius, per-consumer audit | Complexity, dependency on issuer availability | Databases, cloud access, service-to-service |

Availability: the secret manager becomes a dependency at startup (and at refresh). Cache secrets in memory, retry with backoff, and decide whether your app can start or keep serving when the store is down ([Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers)).

## Common pitfalls

1. **Committing `.env`** or credentials "temporarily", including to private repos.
2. **Deleting the file but not rotating the secret.** History and clones still contain it.
3. **`ENV`/`ARG` secrets in Dockerfiles**, visible through `docker history` and image layers.
4. **Same secret across environments**, so a dev leak is a prod breach.
5. **Secrets in logs**: debug logging of request headers, `process.env`, or full connection strings.
6. **Secrets in front-end bundles** (`NEXT_PUBLIC_*`, `REACT_APP_*` variables are public by design).
7. **Never rotating**, or having no way to rotate without downtime, so nobody dares.
8. **Shared human accounts and shared keys** across services, so you cannot attribute or revoke.
9. **Over-broad IAM**: every service can read every secret, or developers hold prod keys on laptops.
10. **Secrets in URLs** (`?api_key=`), which land in access logs, browser history and Referer headers.
11. **Weak or guessable generated secrets** (`Math.random()`, short strings). Use `crypto.randomBytes(32)` and enough length.
12. **Treating base64 as protection**, as in Kubernetes Secret manifests committed to Git.

## Interview questions

### Q: How should an application get its database password in production?

From a secret store at runtime, using a workload identity (IAM role, service account) so the app holds no long-lived credential to bootstrap with. The store enforces per-service access policy and audits reads; ideally it issues dynamic credentials with a short TTL. Environment variables or mounted files injected by the platform are an acceptable simpler route, while hard-coding or committing to Git is not.

### Q: A developer pushed an AWS key to GitHub and deleted it in the next commit. What do you do?

Treat the key as compromised: revoke or rotate it immediately, before anything else. Review CloudTrail for activity from the time of the push, and check for resources created by an attacker. Optionally rewrite history to remove it and tell GitHub to purge caches, but that does not undo exposure. Then add push protection, scanning in CI and move to short-lived credentials.

### Q: What is the "secret zero" problem?

Fetching secrets requires authenticating to the secret store, which requires a credential, which is itself a secret. The solution is to rely on an identity asserted by the platform: instance profiles, pod service accounts exchanged via OIDC, managed identities, or SPIFFE. The platform attests to the workload, so no static bootstrap secret is stored.

### Q: How do you rotate a secret with zero downtime?

Support two valid versions simultaneously. Create the new secret in the target system, publish it to the store, let consumers pick it up (refresh or rolling deploy), verify none still use the old one, then revoke the old. For signing keys, identify keys by `kid` and keep verifying with the old key until tokens it signed have expired.

### Q: Are environment variables a safe place for secrets?

They are common and acceptable if the platform injects them securely, but they have weaknesses: they are inherited by child processes, appear in crash dumps, debug endpoints and `/proc/<pid>/environ`, are often accidentally logged, and rotation requires a restart. Mounted files or direct secret-manager fetches reduce exposure. They are a step above code, below a managed store with dynamic credentials.

### Q: What are dynamic secrets?

Credentials generated on demand for each consumer with a limited lifetime, for example Vault creating a database user valid for an hour for one app instance and revoking it afterward. A leak is limited in time and scope, every credential identifies its consumer for audit, and revocation is automatic.

### Q: Can a mobile or single-page app keep an API secret?

No. Anything shipped to the client can be extracted. Keep the secret on your backend and have the client call your API (authenticated as the user), or use a restricted public key (referrer, package or IP restricted) that is safe to expose, and design the third-party service's scope accordingly. Public clients using OAuth should use PKCE rather than a client secret ([OAuth 2.0 & OpenID Connect](/chapters/oauth2-openid-connect)).

### Q: How do you stop secrets being committed in the first place?

Layered controls: `.gitignore` plus `.env.example`, pre-commit scanning (gitleaks, detect-secrets), CI scanning, and platform push protection; training and code review; and architecture that gives developers no production secrets to leak. Prevention is never perfect, so combine it with fast rotation.

## Further reading

- OWASP Cheat Sheet Series: "Secrets Management Cheat Sheet".
- The Twelve-Factor App, factor III: Config.
- HashiCorp Vault documentation: dynamic secrets and auth methods; AWS Secrets Manager rotation guide.
- Kubernetes docs: "Good practices for Kubernetes Secrets" and encryption at rest.
- GitHub docs: "About secret scanning" and "push protection".

## Hands-on practice

You will find and remove hardcoded secrets: build a small scanner for leaked keys, refactor an app to load secrets from the environment with startup validation, and implement zero-downtime rotation by accepting two keys.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `app/` with a `config.js` containing a hardcoded `const STRIPE_KEY = 'sk_live_abc123...'` and a `server.js` that uses it. Run `git init` and commit it to see how easily it ends up in history.
2. Write `scan.js` that walks the directory with `node:fs` and flags lines matching regexes such as `sk_live_[A-Za-z0-9]{10,}`, `AKIA[0-9A-Z]{16}` and `password\s*=\s*['"]`. Run it and confirm it finds the leak.
3. Refactor `config.js` to read `process.env.STRIPE_KEY` and crash at startup with a clear message listing every missing variable (not just the first).
4. Run with `STRIPE_KEY=... node --env-file=.env server.js` and add `.env` to `.gitignore`. Make sure the config never logs secret values (log only names or the last 4 characters).
5. Implement rotation: accept `API_SECRET_CURRENT` and `API_SECRET_PREVIOUS` when verifying an HMAC signature on incoming requests, and sign with current only. Show a request signed with the previous key still passes, then remove it and see it fail.
6. Run `scan.js` again and confirm it is clean (except the git history, which you note needs rotating the key, not just deleting the line).

### Done when

- [ ] `scan.js` flags the original hardcoded secret and passes on the refactored code.
- [ ] Starting without env vars fails fast and lists all missing names.
- [ ] Signatures made with the previous key verify during rotation, and fail after it is removed.
- [ ] Logs and error output contain no full secret values.

### Stretch

- Add a pre-commit hook that runs `scan.js` on staged files.
- Load secrets from a file mounted at `/run/secrets/name` as Docker does and compare with env vars.
