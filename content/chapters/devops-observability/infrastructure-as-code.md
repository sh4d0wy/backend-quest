---
title: Infrastructure as Code
slug: infrastructure-as-code
category: devops-observability
order: 10
must: false
xp: 10
summary: Define servers, networks and databases in versioned code and apply it with tools, so environments are reproducible, reviewable and recoverable.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Infrastructure as Code (IaC)** means describing infrastructure (networks, VMs, databases, queues, DNS, IAM) in text files kept in version control, and having a tool create and change it from those files instead of people clicking in a console.
- Benefits: **reproducibility** (the same code builds dev, staging and prod), **review** (pull requests for infra changes), **audit** (git history), **speed**, and **disaster recovery** (rebuild from code).
- Two styles: **declarative** (you state the desired end state, the tool computes the steps; Terraform/OpenTofu, CloudFormation, Pulumi, Kubernetes manifests) and **imperative** (you script the steps; shell scripts, SDK calls).
- The central concept is **state**: the tool records what it created, diffs desired versus actual, and shows a **plan** before an **apply**. State must be stored remotely, locked and protected, because it can contain secrets and corrupting it is painful.
- The enemies are **drift** (reality diverges from code through manual changes), **blast radius** (one bad apply deleting a database), and secrets in code. See [secrets management](/chapters/secrets-management).

## From ClickOps to code

The old way: an engineer logs into a console, creates a server, installs packages by hand, tweaks a config. Nobody remembers exactly what was done. The result is a **snowflake server**: unique, fragile, impossible to recreate. Staging differs from production in ways nobody can list, so "works in staging" means little, and recovering from a lost region means days of archaeology.

IaC treats infrastructure like software: write it, review it, test it, version it, and deploy it through a [pipeline](/chapters/ci-cd-pipelines). It is also what makes [blue-green](/chapters/blue-green-deployment) environments identical and [multi-region deployments](/chapters/multi-region-deployment) practical, because a second region is the same code with different parameters.

## Declarative versus imperative

| | Declarative | Imperative |
|---|---|---|
| You write | The desired end state ("3 instances, this DB, this load balancer") | The steps to run ("create instance, then attach volume") |
| Tool does | Diffs desired vs current, computes and orders the changes | Runs exactly what you scripted |
| Re-running | Safe: no diff means no change | Dangerous unless every step is written to be idempotent |
| Examples | Terraform/OpenTofu (HCL), CloudFormation, Kubernetes YAML, Pulumi, AWS CDK (which synthesises CloudFormation) | Bash with CLI calls, SDK scripts, some Ansible playbooks |
| Weakness | Less control over order and conditionals; the abstraction can surprise you | You own idempotency, error handling and cleanup |

Declarative tools get their power from **idempotency** (the same idea as in [idempotency](/chapters/idempotency)): applying the same configuration twice yields the same infrastructure. Pulumi and CDK let you write in a general-purpose language (TypeScript, Python) while still producing a declarative desired state, which gives loops, functions and types, with the risk that "too clever" code becomes hard to reason about.

A related distinction is **provisioning** (create the resources: Terraform, CloudFormation) versus **configuration management** (set up what runs inside a machine: Ansible, Chef, Puppet). With containers, much configuration moves into images ([Docker](/chapters/docker-containers)) and cluster manifests ([Kubernetes](/chapters/kubernetes-basics)), so the line is blurring toward "provision the platform with IaC, deploy apps with manifests or Helm, often via GitOps".

## The plan and apply cycle

```mermaid
flowchart LR
    C["Code in git: .tf files"] --> I["init: download providers, configure remote state"]
    I --> P["plan: read state and real infra, compute diff"]
    P --> R{"Human or policy review of the plan"}
    R -- "approved" --> A["apply: call cloud APIs in dependency order"]
    R -- "rejected" --> C
    A --> S[("Remote state updated and locked during apply")]
    S -. "next run compares against it" .-> P
```
*Figure: the plan is a preview of exactly what will be created, changed or destroyed. Reviewing it is the main safety mechanism.*

A small Terraform example:

```hcl
terraform {
  backend "s3" {
    bucket         = "acme-tf-state"
    key            = "prod/network/terraform.tfstate"
    region         = "eu-west-1"
    dynamodb_table = "tf-locks"   # state locking (newer versions also support S3-native locking)
    encrypt        = true
  }
}

variable "env" { type = string }

resource "aws_db_instance" "orders" {
  identifier          = "orders-${var.env}"
  engine              = "postgres"
  instance_class      = var.env == "prod" ? "db.r6g.xlarge" : "db.t4g.medium"
  allocated_storage   = 100
  multi_az            = var.env == "prod"
  deletion_protection = var.env == "prod"
  # password comes from a secret manager, never a literal
}
```

`terraform plan` prints `+ create`, `~ update in-place`, `-/+ destroy and recreate`, and `- destroy`. The dangerous symbol is `-/+` on a stateful resource: some attribute changes force replacement, which for a database means data loss unless you intended it.

Dependencies are inferred from references: the tool builds a **dependency graph**, creates independent resources in parallel, and destroys in reverse order.

## State: the heart and the hazard

State maps each resource in code to a real object ID and stores attributes. Without it the tool cannot know that `aws_db_instance.orders` is the database `orders-prod`.

- **Store it remotely** (S3 + locking, GCS, Azure Blob, Terraform Cloud/HCP, Spacelift), not on a laptop.
- **Lock it.** Two concurrent applies can corrupt state or race to create the same resource. Locking serialises them.
- **Protect it.** State can hold secrets in plaintext (database passwords, keys). Encrypt the bucket, restrict access, and never commit state to git.
- **Split it.** One giant state means a slow plan and a huge blast radius. Split by layer and lifecycle: network, data stores, compute, per environment, per team. Reference outputs between stacks via remote state or data sources.
- **Recover it.** Know the commands: `import` (adopt an existing resource into state), `state mv` (rename without recreating), `state rm` (forget without deleting). Enable bucket versioning.

```mermaid
flowchart TD
    subgraph Stacks["Separate states, separate blast radius"]
        N["network: VPC, subnets"] --> D["data: databases, caches"]
        N --> K["platform: Kubernetes cluster"]
        D --> APP["app: services, queues, DNS"]
        K --> APP
    end
```
*Figure: stacks ordered by how rarely they change. A bad apply on the app stack cannot touch the network or databases.*

## Drift

**Drift** is when the real infrastructure differs from the code, usually because someone fixed an incident by hand in the console. The next apply may revert the hotfix, or fail, or worse, silently keep a difference nobody knows about.

Countermeasures:

1. Scheduled `plan` runs that alert on a non-empty diff (drift detection).
2. Restrict console write access in production; make code the only path (break-glass roles for emergencies, followed by codifying the change).
3. GitOps controllers (Argo CD, Flux) continuously reconcile Kubernetes to match git, reverting manual edits.
4. Immutable infrastructure: never modify a running server; replace it with a new image. Drift cannot accumulate on machines that live for hours.

## Modules, environments and reuse

Write a **module** once (a "service with a database and an alarm") and instantiate it per environment and region with different inputs. Keep environment differences in variable files, not copy-pasted code.

```text
infra/
  modules/service/        # reusable building block
  envs/
    staging/main.tf       # module "orders" { source = "../../modules/service"  size = "small" }
    prod/main.tf          # module "orders" { source = "../../modules/service"  size = "large" }
```

Pin module and provider versions (lock file, version constraints) so an upstream release cannot change your plan unexpectedly. Prefer composition of small modules over one mega-module with fifty flags.

## IaC in the delivery pipeline

```mermaid
sequenceDiagram
    autonumber
    participant Dev as Engineer
    participant Git as Git host
    participant CI as CI pipeline
    participant Cloud as Cloud provider
    Dev->>Git: open pull request changing infra code
    Git->>CI: trigger checks
    CI->>CI: fmt, validate, lint, security scan, policy check
    CI->>Git: post terraform plan as PR comment
    Dev->>Git: reviewer approves, merge to main
    Git->>CI: trigger apply job
    CI->>Cloud: apply with a scoped, short-lived role
    Cloud-->>CI: resources updated
    CI->>Git: record result and update state
```
*Figure: plan on pull request, apply on merge. The pipeline, not a laptop, holds the credentials.*

Good practice:

- **Static checks**: `terraform validate`, tflint, and security scanners (Checkov, tfsec/Trivy) catch open security groups and unencrypted buckets before apply.
- **Policy as code**: OPA/Conftest or Sentinel to enforce rules such as "no public S3 buckets" or "production databases must have backups".
- **Testing**: `terraform test`, Terratest (ephemeral real infrastructure in a sandbox account), or contract tests on module outputs. Most teams rely on plan review plus a pre-production environment built from the same code.
- **Least privilege**: the pipeline role can only manage what its stack owns; use short-lived OIDC credentials instead of long-lived keys.
- **Environment promotion**: apply to staging first, then prod, with the same module versions.

A tiny Node.js example of the "desired state, diff, apply" idea, since the core of every declarative tool is a reconcile loop:

```js
// desired and actual are maps: name -> { size }
function plan(desired, actual) {
  const ops = [];
  for (const [name, spec] of Object.entries(desired)) {
    if (!(name in actual)) ops.push({ op: 'create', name, spec });
    else if (actual[name].size !== spec.size) ops.push({ op: 'update', name, spec });
  }
  for (const name of Object.keys(actual)) if (!(name in desired)) ops.push({ op: 'delete', name });
  return ops;                       // show this to a human before applying
}

console.log(plan({ web: { size: 'm' }, db: { size: 'l' } }, { web: { size: 's' }, old: { size: 's' } }));
// update web, create db, delete old
```

## Real-world examples

- **Terraform (HashiCorp) and OpenTofu**, the open-source fork created in 2023 after HashiCorp changed Terraform's licence, dominate multi-cloud provisioning. Providers exist for AWS, GCP, Azure, Kubernetes, Cloudflare, Datadog and hundreds more.
- **AWS CloudFormation and CDK** are native to AWS; stacks roll back automatically when a create or update fails, and change sets preview changes.
- **Pulumi** offers TypeScript, Python, Go and others for the same job.
- **Kubernetes manifests, Helm, Kustomize and GitOps** (Argo CD, Flux) apply the declarative reconciliation idea to workloads inside a cluster.
- **Ansible** configures servers over SSH, typically for VM-based estates.
- Many organisations treat a region as a parameter: the same modules deployed to `us-east-1` and `eu-west-1` give a consistent baseline for [disaster recovery](/chapters/disaster-recovery).

## Trade-offs

| Benefit | Cost |
|---|---|
| Reproducible, consistent environments | Up-front investment and a learning curve per tool |
| Reviewable and auditable through git | Plans for big changes are long and hard to review |
| Fast rebuilds and disaster recovery | State management is itself a risk (loss, corruption, secrets) |
| Enables automation, blue-green and multi-region | Abstractions leak: provider quirks, forced replacement, API limits |
| Drift detection and policy enforcement | Emergency manual fixes conflict with the code and need a re-sync process |
| Code reuse through modules | Over-engineered modules and "clever" code become their own maintenance burden |

For a single small app on a managed platform, hand-crafted IaC may be more effort than value; once you have more than one environment or more than one person touching infrastructure, it pays for itself.

## Common pitfalls

1. **Local or unlocked state.** Two people apply at once, or the laptop dies. Use a remote backend with locking and versioning.
2. **Secrets in code or state.** Passwords committed to git, or sitting in plaintext state. Fetch from a secret manager, mark values sensitive, encrypt and restrict state.
3. **Applying without reading the plan.** A `-/+` replacement on a database erases data. Review plans, enable deletion protection and `prevent_destroy` lifecycle rules on stateful resources.
4. **One giant state file.** Slow, risky, and any mistake touches everything. Split by lifecycle and ownership.
5. **Manual console changes.** They create drift. Restrict access, detect drift, codify hotfixes.
6. **Unpinned versions.** A provider or module update changes behaviour overnight. Pin and review upgrades.
7. **Copy-paste environments.** Staging and prod diverge. Use modules and variables.
8. **Over-privileged pipeline credentials.** A compromised CI job owns the account. Scope roles per stack and use short-lived credentials.
9. **Ignoring destroy ordering and dependencies on hidden resources.** Cross-stack references broken by a rename. Use explicit outputs and `moved` blocks or `state mv`.
10. **Treating IaC as only for cloud VMs.** DNS, alerts, dashboards, IAM and feature-flag definitions benefit equally.

## Interview questions

**1. What is Infrastructure as Code and why use it?**
Defining infrastructure in version-controlled files applied by tools. It gives reproducibility, peer review, audit history, fast recovery, consistency between environments, and automation in pipelines.

**2. Declarative versus imperative?**
Declarative states the desired end state and the tool computes the changes, so re-applying is safe. Imperative scripts the steps and you must make them idempotent yourself. Most mature tools are declarative.

**3. What is Terraform state and why is it important?**
A mapping and record of the real resources the configuration manages, used to compute diffs. It must be stored remotely, locked during changes, encrypted (it can contain secrets) and backed up. Losing it means the tool no longer knows what it owns.

**4. What is drift and how do you handle it?**
Reality diverging from code, typically via manual changes. Detect with scheduled plans or reconciling controllers, prevent by limiting console access, and fix by either reverting to code or importing the change into code.

**5. How do you avoid destroying a production database with a bad apply?**
Read the plan, require approval for production, use `prevent_destroy` or provider deletion protection, separate stateful resources into their own stack, keep backups, and use least-privilege credentials.

**6. How do you structure IaC for multiple environments and regions?**
Reusable modules plus per-environment variable sets and separate state, ideally one stack per environment, region and layer. Promote the same module version from staging to production.

**7. What is immutable infrastructure?**
Never patch running servers; build a new image or container and replace. It eliminates configuration drift and makes rollback a redeploy of the previous image.

**8. Terraform versus Ansible?**
Terraform provisions resources through provider APIs with a state-based plan. Ansible is agentless configuration management over SSH, procedural-leaning and stateless. They are often combined, though containers reduce the need for Ansible.

**9. How do you test infrastructure code?**
Formatting, validation, linting, security scanning and policy checks on every pull request, plan review, integration tests that create real resources in a sandbox account (Terratest, `terraform test`), and a production-like staging environment.

**10. What is GitOps?**
Git is the source of truth for desired state, and a controller in the cluster (Argo CD, Flux) continuously reconciles actual state to it, giving audit, rollback via git revert, and automatic drift correction.

## Further reading

- Kief Morris, *Infrastructure as Code* (O'Reilly, 2nd edition).
- Yevgeniy Brikman, *Terraform: Up and Running*.
- Terraform and OpenTofu documentation: state, backends, modules, `import`, `moved` blocks.
- AWS CloudFormation and CDK developer guides.
- Weaveworks / OpenGitOps principles; Argo CD and Flux documentation.
- Martin Fowler, "InfrastructureAsCode" and "ImmutableServer" bliki entries.

## Hands-on practice

Use Terraform (or OpenTofu) with the `local` provider to manage files declaratively, and practice the plan/apply cycle, state, drift and an import. No cloud account is needed, but every concept in the chapter shows up. This exercises the idea that infrastructure is described in code, planned before it changes, and tracked in state.

### Setup

Install one of Terraform or OpenTofu (for example `brew install opentofu` or `brew install terraform`), then:

```bash
tofu version   # or: terraform version
mkdir iac-lab && cd iac-lab
```

### Steps

1. Write `main.tf` with the `hashicorp/local` provider and a `variable "env"` (default `dev`). Add a `local_file` resource that writes `out/${var.env}/config.json` containing a port number.

```hcl
resource "local_file" "config" {
  filename = "out/${var.env}/config.json"
  content  = jsonencode({ port = 8080 })
}
```

2. Run `init`, then `plan`, and read the `+ create` output before running `apply`.
3. Run `plan` again and confirm "No changes". Change the port to 9090 and read the in-place update or replace marker in the plan.
4. Create drift: edit `out/dev/config.json` by hand, then run `plan` and observe that Terraform wants to revert it.
5. Use `-var env=prod` with a separate workspace (`workspace new prod`) so dev and prod have separate state. Check `ls terraform.tfstate.d`.
6. Create a file `out/legacy.txt` by hand and bring it under management with an `import` block or `import` command. Confirm `plan` shows no changes.
7. Remove a resource block, run `plan`, and read the `- destroy` line before applying. Add `lifecycle { prevent_destroy = true }` and see the plan fail.

### Done when

- [ ] A second `plan` with no code change reports no changes (idempotent).
- [ ] You can show drift in a plan and fix it with `apply`.
- [ ] Dev and prod each have a separate state file and output directory.
- [ ] You can explain why `terraform.tfstate` must not be committed and where you would store it for a team (remote backend with locking).

### Stretch

- Extract the file resource into a `modules/app-config` module and call it twice.
- Add `.gitignore` entries and a pre-commit step running `fmt -check` and `validate`.
