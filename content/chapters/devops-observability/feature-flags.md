---
title: Feature Flags
slug: feature-flags
category: devops-observability
order: 10
must: false
xp: 10
summary: Wrap new behaviour in runtime switches so you can deploy code without releasing it, ramp it gradually, and turn it off instantly.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **feature flag** (feature toggle) is a conditional in code whose value is decided at runtime from configuration, not at build or deploy time: `if (flags.isEnabled('new-checkout', user)) { ... } else { ... }`.
- Flags **decouple deployment from release**. Code ships to production dark, and product or engineering turns it on later, for some users first, with a kill switch if it misbehaves.
- They enable **trunk-based development** (merge unfinished work behind an off flag), **progressive rollout** (1%, 10%, 100%), **experiments** (A/B tests), **entitlements** (paid plans) and **operational controls** (shed load, disable an expensive feature).
- Flags are **temporary debt** unless deliberately permanent. Stale flags multiply code paths, hide bugs and cause outages. Every release flag needs an owner and a removal date.
- Evaluation must be **fast, local and fail-safe**: cache rules in memory, stream updates, and have a safe default if the flag service is down.

## Why flags exist

Before flags, "deploy" and "release" were the same event. A feature lived on a long-lived branch until finished, then a risky merge and a risky deploy happened together. If it broke, the only remedy was rollback of everything in the release.

Flags split the two events:

```mermaid
flowchart LR
    subgraph Dev["Engineering"]
        M["Merge small changes to main daily"] --> D["Deploy to production, flag OFF"]
    end
    subgraph Rel["Release, controlled by product or ops"]
        D --> E1["Enable for staff"]
        E1 --> E2["Enable for 5% of users"]
        E2 --> E3["Ramp to 100%"]
        E3 --> C["Cleanup: delete flag and old path"]
        E2 -- "metrics bad" --> K["Kill switch: OFF in seconds, no redeploy"]
    end
```
*Figure: code reaches production long before users see it, and the release is a gradual config change that can be reversed without a deploy.*

This pairs with [canary releases](/chapters/canary-releases) and [blue-green deployment](/chapters/blue-green-deployment): those protect the *deployment* of a build, flags protect the *behaviour* inside it. Pete Hodgson's article on feature toggles on martinfowler.com is the standard taxonomy.

## Kinds of flags

Flags differ in lifetime and who changes them. Treating them all alike is the root of most flag problems.

| Kind | Purpose | Lifetime | Changed by | Example |
|---|---|---|---|---|
| **Release toggle** | Hide unfinished or risky work, ramp up | Days to weeks | Engineers, product | `new-checkout-flow` |
| **Experiment toggle** | A/B test with consistent assignment per user | Weeks, until a result | Product, data | `pricing-page-variant` |
| **Ops toggle (kill switch)** | Degrade or disable a feature under stress | Long, sometimes permanent | Ops, on-call | `disable-recommendations` ([graceful degradation](/chapters/graceful-degradation)) |
| **Permission toggle** | Entitlement per plan, tenant or user | Permanent | Product, billing | `sso-enabled` for enterprise ([multi-tenant](/chapters/multi-tenant-architecture)) |

Release and experiment flags should be removed. Ops and permission flags are long-lived by design and deserve proper configuration management.

## How evaluation works

A flag has a **key**, a **default**, and **targeting rules** evaluated against a **context** (user ID, plan, country, app version, environment).

```mermaid
sequenceDiagram
    autonumber
    participant App as Service
    participant SDK as Flag SDK (in-process)
    participant Svc as Flag service
    App->>SDK: isEnabled("new-checkout", {userId, plan})
    SDK->>SDK: evaluate rules against cached ruleset
    SDK-->>App: true or false (microseconds, no network)
    Svc-->>SDK: stream or poll rule updates in the background
    Note over SDK,Svc: If the service is down, keep the last known rules, else use the code default
```
*Figure: evaluation happens locally against a cached ruleset; the network is only used to sync rules, so a flag outage does not become a request outage.*

Design points:

- **Local evaluation.** Calling a remote service per check adds latency and a new failure mode on the hot path. SDKs download rules and evaluate in-process; they update via streaming (SSE, WebSocket) or polling.
- **Safe defaults.** Every check supplies a default used when the flag is missing or the service has never been reachable. The default should be the *safe* state, usually "off" for new features and "on" for kill switches protecting stable behaviour.
- **Deterministic bucketing.** Percentage rollout hashes `flagKey + userId` into a bucket, so the same user gets the same answer on every request and every server, and raising 10% to 20% keeps the original 10%.
- **Context quality.** Targeting is only as good as the attributes you pass. Evaluate on the server where possible; client-side flags are visible and tamperable, so never put secrets or security decisions behind them.
- **Consistency within a request.** Evaluate once per request and pass the result along, or the flag can change midway and produce an inconsistent response.

A minimal in-process implementation:

```js
const crypto = require('node:crypto');

function bucket(flagKey, userId) {
  const h = crypto.createHash('sha1').update(`${flagKey}:${userId}`).digest();
  return h.readUInt32BE(0) % 10000 / 100;       // 0.00 .. 99.99
}

function isEnabled(flag, ctx, fallback = false) {
  if (!flag || flag.killed) return fallback;
  if (flag.allowUsers?.includes(ctx.userId)) return true;           // explicit overrides first
  if (flag.plans && !flag.plans.includes(ctx.plan)) return false;   // targeting rule
  return bucket(flag.key, ctx.userId) < (flag.percent ?? 0);        // gradual rollout
}

// usage
const flag = { key: 'new-checkout', percent: 10, plans: ['pro', 'team'], allowUsers: ['u_staff1'] };
if (isEnabled(flag, { userId: 'u_42', plan: 'pro' })) { /* new path */ } else { /* old path */ }
```

In production you would use a library or service rather than build this: **OpenFeature** (a CNCF vendor-neutral API and SDKs, including Node.js) over providers such as LaunchDarkly, Unleash, Flagsmith, Split, GrowthBook, or a homegrown config store. Simple needs can be met by environment variables or a database table plus a short-TTL cache.

## Flags in practice

**Keep the toggle point small.** Put the decision at one seam (a strategy or factory) instead of scattering `if` checks:

```js
const pricing = flags.on('tiered-pricing', ctx) ? tieredPricing : legacyPricing;
const total = pricing.calculate(cart);
```

**Branch by abstraction for big changes.** To replace a data layer or library, introduce an interface, implement the new one, route via a flag, migrate gradually, then delete the old. This is how large rewrites ship without a long-lived branch, similar to the strangler approach in [monolith vs microservices](/chapters/monolith-vs-microservices).

**Dark launches and shadow reads.** Run the new code path alongside the old on real requests, compare results, log differences, return the old result. Useful when moving to a new database or algorithm. Gate it with a flag so you can sample 1% and switch it off if it adds load.

**Flags with schema changes.** A flag can switch reads from an old column to a new one during expand/contract ([database migrations](/chapters/database-migrations)), so rollback is a flag flip rather than a deploy.

**Operational kill switches.** Under load, disable non-essential features (recommendations, heavy search facets) from a dashboard. Combine with [load shedding](/chapters/load-shedding) and [graceful degradation](/chapters/graceful-degradation). Test the switch: an untested kill switch is a wish.

**Experimentation.** A/B tests need consistent assignment, enough sample size and a defined metric before starting. Flag platforms provide assignment and exposure logging; the statistics (power, sequential testing, guard-rail metrics) are the hard part.

## Flag lifecycle and hygiene

```mermaid
flowchart LR
    C["Create: owner, ticket, expiry date, default"] --> D["Dev: off in prod, on in test"]
    D --> R["Rollout: staff, 1%, 10%, 100%"]
    R --> F["Fully on for N days"]
    F --> X["Remove: delete flag, dead branch, tests"]
    R -- "abandoned" --> X
```
*Figure: every release flag should end in removal; put the expiry in the flag metadata and alert on overdue flags.*

- Name flags by what they do and give them an **owner and expiry**.
- Track flags in code and in the flag system; alert or fail CI on expired ones. Tools: Piranha (Uber) automates stale-flag code removal; many vendors show "stale" status.
- Test **both** values. With N independent flags there are 2^N combinations; you cannot test all, so keep flags independent and short-lived, and test the production configuration plus the one about to ship.
- **Audit and permissions.** Flag changes are production changes: require roles, keep an audit log with who and when, ideally with approvals for production, and show recent flag changes on incident dashboards, since "someone flipped a flag" is a frequent root cause.
- **Observability.** Attach the flag state to logs, traces and metrics so you can slice errors by variant ([logging, metrics and tracing](/chapters/logging-metrics-tracing)).

## Real-world examples

- **Knight Capital (2012).** A deployment reused an old flag name that repurposed dormant, obsolete trading code on one of eight servers. In 45 minutes the firm lost roughly 440 million dollars. The usual lessons: dead code behind flags is dangerous, flags need cleanup, and deployments need to be consistent and verified.
- **Facebook** uses Gatekeeper to control who sees features, and rolls code out via gradual percentages and employee-only stages.
- **GitHub** has described shipping most features behind flags and using staff-only exposure first; **Flickr** popularised "deploy many times a day, flags decide visibility" in its early continuous deployment talks.
- **LaunchDarkly, Unleash, Split, Flagsmith, GrowthBook** are commercial or open-source platforms; **OpenFeature** is the vendor-neutral standard API.
- **Mobile apps** use remote config and flags to disable a broken feature without waiting for store review, one of the few ways to fix server-driven behaviour quickly.

## Trade-offs

| Benefit | Cost |
|---|---|
| Decouples deploy from release, enabling trunk-based development | Every flag adds a branch; complexity grows with flag count |
| Instant mitigation (kill switch) without redeploy or rollback | Flag state is hidden production configuration, a new source of incidents |
| Gradual rollout, targeting and A/B tests | Needs targeting data, bucketing, and metrics to be meaningful |
| Safer big-change migrations (branch by abstraction) | Test matrix growth, flag debt, stale code |
| Non-engineers can release | Governance, permissions and audit needed |
| Works alongside canary and blue-green | Another dependency; needs fail-safe defaults and caching |

## Common pitfalls

1. **Flags never removed.** Old branches rot, and an accidental flip resurrects ancient behaviour (the Knight Capital pattern). Set expiries and delete code with the flag.
2. **Remote call on the hot path with no fallback.** A flag-service blip becomes a site outage. Evaluate locally, cache, default safely.
3. **Unsafe default.** The default state after a failed fetch should keep the system safe; decide per flag.
4. **Inconsistent evaluation.** Two services (or two checks in one request) disagree because of different contexts or timing. Evaluate once, propagate, use the same bucketing key.
5. **Non-sticky rollout.** Random per-request evaluation flips users between old and new experiences. Hash a stable ID.
6. **Using flags for security.** Client-side flags are inspectable; hiding a button is not authorization ([RBAC](/chapters/rbac)). Enforce on the server.
7. **Coupled flags.** Flag B only works if flag A is on, and nobody remembers. Document dependencies or avoid them.
8. **Untested off or on path.** Only the "on" path is tested, and the kill switch path is broken the day you need it. Test both.
9. **Flag explosion in a single function.** Nested conditionals become unreadable. Toggle at a seam and keep the branches thin.
10. **No audit trail.** An incident begins at 14:03 and nobody knows a flag was changed at 14:02.

## Interview questions

**1. What is a feature flag, and what does it decouple?**
A runtime conditional controlled by configuration. It decouples deployment (code on servers) from release (users seeing behaviour), allowing dark launches, gradual rollout and instant kill switches without redeploying.

**2. What types of flags exist, and how do their lifecycles differ?**
Release toggles and experiment toggles are short-lived and must be removed; ops toggles (kill switches) and permission toggles (entitlements) are long-lived. Managing them differently, with owners and expiries for the short-lived ones, prevents debt.

**3. How would you implement a percentage rollout?**
Hash a stable identifier with the flag key into a bucket from 0 to 99.99 and enable when bucket is below the percentage. It is deterministic, so a user always gets the same result, and raising the percentage keeps those already enabled. Salting with the flag key decorrelates rollouts across flags.

**4. How do you keep a flag system from taking your service down?**
Evaluate in-process against a cached ruleset, sync in the background, keep the last known rules if the flag service fails, supply a safe default for each check, and never block requests on a remote call.

**5. What are the downsides of feature flags?**
Added complexity, the combinatorial test matrix, stale code, hidden configuration that causes incidents, and the governance needed. Mitigate with short lifetimes, owners, tests for both states, audit logs, and cleanup tooling.

**6. How do flags relate to canary releases?**
Canary controls which *build* a fraction of traffic reaches; flags control which *behaviour* a user sees inside any build. A common pattern is to canary the deployment, then ramp the flag. Flags give finer targeting and instant reversal without redeployment.

**7. How would you run an A/B test with flags?**
Assign users consistently to variants via hashing, log exposure at the time the variant is shown, define a primary metric and guard-rail metrics in advance, size the sample to detect the expected effect, and avoid peeking without a sequential method.

**8. A flag was flipped and production broke. How do you prevent a repeat?**
Add audit logs and approvals for production flag changes, display flag changes on the incident timeline, canary flag changes (ramp, don't jump to 100%), and add automated guard-rail alerts that revert or alert on regressions.

**9. Why is a client-side flag not a security control?**
The client can read and modify its own state. Enforce authorization on the server and use flags only to control presentation.

## Further reading

- Pete Hodgson, "Feature Toggles (aka Feature Flags)" (martinfowler.com).
- Martin Fowler, "BranchByAbstraction" and "FeatureToggle" bliki entries.
- OpenFeature specification and Node.js SDK documentation (openfeature.dev).
- Unleash and LaunchDarkly documentation on architecture, SDK evaluation and flag lifecycle.
- Uber Engineering, "Piranha: Reducing Feature Flag Debt at Uber".
- SEC filing and write-ups on the Knight Capital incident (for example Doug Seven's "Knightmare: A DevOps Cautionary Tale").
- Jez Humble and David Farley, *Continuous Delivery* (deployment pipeline and release strategies).

## Hands-on practice

Implement a small feature-flag evaluator in Node.js with percentage rollout, user targeting and a kill switch, driven by a JSON file that reloads without a restart. This exercises the chapter's core idea: deploy code dark, then control exposure at runtime with deterministic evaluation.

### Setup

```bash
node --version   # v24.x
mkdir flags-lab && cd flags-lab && npm init -y
```

### Steps

1. Create `flags.json` with a flag `new-checkout`: `{ "enabled": true, "rollout": 20, "allow": ["user-qa-1"], "deny": [] }` and a flag `fast-search` with `rollout: 100`.
2. Write `flags.js` exporting `isEnabled(flagName, userId)`. Order of checks: missing flag returns `false`, `enabled: false` (kill switch) returns `false`, `deny` returns `false`, `allow` returns `true`, then the rollout.
3. For the rollout compute `bucket = hash(flagName + ":" + userId) % 100` using `node:crypto` (for example the first 4 bytes of a sha1 digest) and return `bucket < rollout`. Including the flag name keeps buckets independent between flags.
4. Use `fs.watch` (or poll every 2 seconds) to reload `flags.json`. Keep the old config if the new file fails to parse.
5. Write `check.js` that evaluates 10,000 synthetic user ids and prints the enabled percentage per flag.
6. Raise the rollout from 20 to 40 while a loop evaluates one user id. Confirm that users enabled at 20% stay enabled at 40%.
7. Flip `enabled` to `false` and confirm all evaluations change within your reload interval.

### Done when

- [ ] The measured share at `rollout: 20` is within about 1.5 points of 20%.
- [ ] A given user always gets the same answer for the same config, and raising the percentage never switches an enabled user off.
- [ ] A malformed `flags.json` is logged and ignored instead of crashing or disabling every flag.
- [ ] The kill switch takes effect without a process restart.

### Stretch

- Log every evaluation as a structured line including flag, user and reason, then sample it to 1%.
- Add a `removeAfter` date to each flag and a script that fails CI when a flag is overdue.
