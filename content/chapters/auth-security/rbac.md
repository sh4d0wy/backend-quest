---
title: Role-Based Access Control (RBAC)
slug: rbac
category: auth-security
order: 5
must: true
xp: 20
summary: Grant permissions to roles and roles to users, so access is managed by job function; and know where RBAC runs out and ABAC or ReBAC take over.
readingMinutes: 18
exercises: []
---

## TL;DR

- **RBAC** assigns **permissions to roles** and **roles to users**. A check asks "does any of this user's roles grant permission P?", not "is user U allowed P?".
- Core model: users, roles, permissions (an action on a resource type, e.g. `invoice:refund`), and the two many-to-many links. Variants add **role hierarchies** (admin inherits editor inherits viewer), **constraints** (separation of duties) and **scoped roles** (role per tenant or project).
- Benefits: auditable ("who can refund?"), easy onboarding (assign a role), least privilege by design. Limits: **role explosion**, and no way to express "only *your own* orders" or "only during business hours" on its own.
- Check **permissions** in code, not role names: `can(user, "invoice:refund")`, never `user.role === "finance"`. Then role changes need no deploys.
- RBAC covers function-level access; **object-level** rules (ownership, tenant) still need explicit checks, or ABAC/ReBAC (see [Authentication vs Authorization](/chapters/authentication-vs-authorization)).
- Deny by default, enforce on the server, and cache permissions carefully (stale roles are a revocation problem, see [Session vs JWT](/chapters/session-vs-jwt)).

## The model

```mermaid
erDiagram
    USER ||--o{ USER_ROLE : has
    ROLE ||--o{ USER_ROLE : assigned_to
    ROLE ||--o{ ROLE_PERMISSION : grants
    PERMISSION ||--o{ ROLE_PERMISSION : granted_by
    ROLE ||--o{ ROLE : inherits
    USER_ROLE {
      int user_id
      int role_id
      string scope "tenant, project or global"
    }
    PERMISSION {
      string name "invoice:refund"
    }
```
*Figure: RBAC as a relational schema. The scope column on the assignment turns global roles into per-tenant or per-project roles.*

Terms from the NIST RBAC standard:

- **Core RBAC**: users, roles, permissions, sessions, many-to-many assignment.
- **Hierarchical RBAC**: roles inherit permissions from other roles.
- **Constrained RBAC**: static separation of duty (nobody may hold both `payment:create` and `payment:approve`) and dynamic separation (not both in one session).

### Schema and lookup

```sql
CREATE TABLE roles (id serial PRIMARY KEY, name text UNIQUE NOT NULL);
CREATE TABLE permissions (id serial PRIMARY KEY, name text UNIQUE NOT NULL);       -- 'invoice:refund'
CREATE TABLE role_permissions (role_id int REFERENCES roles, permission_id int REFERENCES permissions,
                               PRIMARY KEY (role_id, permission_id));
CREATE TABLE user_roles (user_id int, role_id int REFERENCES roles, tenant_id int,
                         PRIMARY KEY (user_id, role_id, tenant_id));

-- Effective permissions of user 7 in tenant 3
SELECT DISTINCT p.name
FROM user_roles ur
JOIN role_permissions rp ON rp.role_id = ur.role_id
JOIN permissions p ON p.id = rp.permission_id
WHERE ur.user_id = 7 AND ur.tenant_id = 3;
```

### Enforcement in Node.js

```js
// Roles are data; code checks permissions.
const ROLE_PERMS = {
  viewer: ["invoice:read"],
  editor: ["invoice:read", "invoice:update"],
  finance: ["invoice:read", "invoice:refund"],
  admin: ["*"],
};

const can = (principal, perm) =>
  principal.roles.some((r) => ROLE_PERMS[r]?.includes("*") || ROLE_PERMS[r]?.includes(perm));

const requirePermission = (perm) => (req, res, next) =>
  can(req.principal, perm) ? next() : res.status(403).json({ error: "forbidden" });

app.post("/invoices/:id/refund", requirePermission("invoice:refund"), async (req, res) => {
  // RBAC answered "may this kind of user refund?". The object check is still ours:
  const inv = await db.oneOrNone(
    "SELECT * FROM invoices WHERE id = $1 AND tenant_id = $2", [req.params.id, req.principal.tenantId]
  );
  if (!inv) return res.status(404).end();
  // ...
});
```

The two layers matter: the middleware is RBAC; the tenant-scoped query is the object-level rule RBAC cannot express.

## Where RBAC works and where it strains

```mermaid
flowchart LR
    Q{What does the rule depend on?}
    Q -- job function --> RBAC[RBAC<br/>role grants permission]
    Q -- attributes: amount, time, department, device --> ABAC[ABAC / policy engine<br/>OPA, Cedar]
    Q -- relationships: owner, member, parent folder --> ReBAC[ReBAC<br/>Zanzibar, OpenFGA, SpiceDB]
    RBAC -. combine .-> ABAC
    RBAC -. combine .-> ReBAC
```
*Figure: pick the model by what the rule depends on. Most systems layer RBAC for function-level access with ownership or attribute checks on top.*

### Role explosion

You start with `admin`, `editor`, `viewer`. Then "editor but only for EU", "editor who can also export", "viewer of project X". Roles multiply by the cross product of departments, regions and exceptions until nobody knows what `eu-editor-export-v2` means. Remedies: separate **roles** (what you do) from **scopes** (where: tenant, project, region), use hierarchies sparingly, grant a few **direct permissions** as exceptions, and move conditional rules to attributes.

### Multi-tenancy

In SaaS a user is "admin in tenant A" and "viewer in tenant B". Store role assignments with a scope and always evaluate within the active tenant (see [Multi-Tenant Architecture](/chapters/multi-tenant-architecture)). A global flag `isAdmin` on the user is a classic cross-tenant breach.

### Where do roles live at request time?

| Strategy | Pros | Cons |
|----------|------|------|
| Load from DB per request (cached briefly) | always fresh | a query or cache hit per request |
| Roles in the JWT claims | no lookup | stale until expiry; token bloat |
| Central policy service (OPA, Cedar, OpenFGA) | consistent, auditable, testable | latency, a dependency |
| Database row-level security | enforced even for buggy app code | policy logic in SQL, tooling is harder |

## Design guidance

1. **Least privilege**: start roles minimal; make elevated roles time-boxed (just-in-time access).
2. **Name permissions as `resource:action`** and keep them stable; roles are bundles that may change.
3. **Separate admin planes**: managing roles needs its own permission (`role:assign`), and users must not be able to grant themselves more than they hold.
4. **Audit**: log every role assignment and every denied or sensitive allowed decision.
5. **Review access periodically** and remove dormant assignments.
6. **Test the matrix**: automated tests that for each role and endpoint assert allow or deny, including the "no role" case.
7. **Deny by default**; unknown role or permission means no.

## Worked example: a support-desk app

Suppose a SaaS with roles `viewer`, `agent`, `lead`, `billing`, `admin`, per tenant.

| Permission | viewer | agent | lead | billing | admin |
|------------|:------:|:-----:|:----:|:-------:|:-----:|
| `ticket:read` | x | x | x | | x |
| `ticket:reply` | | x | x | | x |
| `ticket:reassign` | | | x | | x |
| `invoice:read` | | | | x | x |
| `invoice:refund` | | | | x | x |
| `role:assign` | | | | | x |

Observations an interviewer will probe:

- `lead` inherits `agent` (a hierarchy), so the table can be generated rather than hand-maintained.
- An agent may reply only to tickets *in their queue*: that is not RBAC. It is an attribute or relationship check layered on top (`ticket.queue_id IN user.queues`).
- `role:assign` must itself be constrained: an admin of tenant A must never assign roles in tenant B, and nobody should be able to grant a role with more permissions than they hold.
- A refund above a limit needs a second approver: separation of duties, enforced at action time, not by roles alone.

### Testing the matrix

Authorization regressions are silent, so test them exhaustively. Generate a table-driven test from the same role map the app uses:

```js
import test from "node:test";
import assert from "node:assert/strict";

const cases = [
  ["viewer", "ticket:read", true],
  ["viewer", "ticket:reply", false],
  ["agent", "invoice:refund", false],
  ["billing", "invoice:refund", true],
  ["nobody", "ticket:read", false], // unknown role: deny by default
];

for (const [role, perm, expected] of cases) {
  test(`${role} ${expected ? "can" : "cannot"} ${perm}`, () => {
    assert.equal(can({ roles: [role] }, perm), expected);
  });
}
```

Add integration tests that call every route with no token (expect `401`), a token with no roles (expect `403`) and another tenant's token (expect `404`).

## Migrating from ad-hoc checks to RBAC

Most real codebases start with `if (user.isAdmin)`. A safe migration path:

1. Inventory every protected action and name it `resource:action`.
2. Introduce `can(principal, permission)` and make the old `isAdmin` map to a role granting everything it used to.
3. Replace role-name checks route by route; add the deny-by-default middleware last so nothing breaks midway.
4. Move the role-to-permission map into the database or a policy file so changes are data, not deploys, and log every change.
5. Only then split coarse roles into finer ones, guided by audit logs of what people actually use.

## Real-world examples

- **AWS IAM** is policy-based (ABAC-like conditions) but is commonly managed through roles; `AdministratorAccess` versus read-only managed policies are role-like bundles.
- **Kubernetes RBAC**: `Role`/`ClusterRole` list verbs on resources, `RoleBinding`/`ClusterRoleBinding` attach them to users or service accounts, namespace-scoped by design.
- **GitHub organizations**: owner, member, billing manager, plus repository roles (read, triage, write, maintain, admin).
- **Slack and Google Workspace**: owner, admin, member, guest tiers.
- **PostgreSQL**: database roles with `GRANT`, plus row-level security for object-level rules.
- **Apache Kafka ACLs, Grafana, Jira**: all expose role bundles over permissions.

## Trade-offs

- **Simplicity vs expressiveness.** RBAC is easy to explain and audit but cannot say "own records only"; ABAC is expressive but harder to reason about and verify.
- **Coarse vs fine roles.** Few roles are easy to manage but over-grant; many are precise but unmanageable.
- **Static assignment vs dynamic context.** Static roles go stale (people change teams); dynamic rules need attribute data to be accurate.
- **Central policy vs in-code checks.** A central engine gives one source of truth; in-code checks are faster and simpler to start.
- **Cached roles vs freshness.** Caching or tokens save lookups but delay revocation.

## Common pitfalls

1. Checking role names in code (`if (role === "admin")`) rather than permissions, scattering policy across hundreds of files.
2. Treating RBAC as object-level authorization: any "editor" can edit *any* record (IDOR/BOLA).
3. Global admin flags in multi-tenant systems.
4. Role explosion and nobody owning the role catalogue.
5. Letting users assign roles at or above their own level (privilege escalation).
6. Trusting a role field supplied by the client or mass-assigned in an update body.
7. Stale roles in long-lived tokens after demotion.
8. Default allow when a route lacks a declared permission.
9. Forgetting service accounts and API keys (see [API Keys](/chapters/api-keys)); they need roles and least privilege too.
10. No audit trail of who granted what.

## Interview questions

### Q: What is RBAC and why use it?

Users get roles, roles get permissions, and checks ask whether the user's roles grant the needed permission. It aligns access with job functions, makes onboarding and offboarding a matter of role assignment, centralizes policy so it can be audited ("who can issue refunds?") and supports least privilege and separation of duties.

### Q: What are the limitations of RBAC?

It cannot express conditions on the resource or context: "only your own orders", "amounts under $1,000", "during business hours". It also suffers role explosion as exceptions multiply. The fix is to combine it with ownership checks, ABAC attributes or relationship-based models, keeping roles for coarse function-level access.

### Q: RBAC vs ABAC vs ACL vs ReBAC?

ACL: per-object lists of who may do what, good for sharing individual items. RBAC: access by role, good for organizational functions. ABAC: policy over attributes of subject, resource and environment, most flexible. ReBAC: access derived from relationships in a graph (owner, member, folder parent), as in Google Drive's Zanzibar. Real systems mix them.

### Q: How would you model roles in a multi-tenant SaaS?

Assignments carry a tenant scope: `(user_id, role_id, tenant_id)`. The request resolves the active tenant, loads that user's roles in it, and every query is tenant-scoped. There is no global admin except a separately protected platform-operator role. Tests assert that tenant A's admin gets 404 on tenant B's objects.

### Q: How do you handle role changes with JWTs?

Claims go stale until the token expires. Keep access tokens short (5 to 15 minutes), refresh them from the current role data (see [Refresh Tokens](/chapters/refresh-tokens)), or fetch roles from a cache on each request for sensitive operations. For immediate revocation, add a denylist or per-user version check.

### Q: What is role explosion and how do you prevent it?

Roles created per combination of department, region, and exception grow multiplicatively. Prevent it by separating role from scope, using a hierarchy for obvious supersets, allowing a few direct permission grants, moving conditions into attribute policies, and reviewing the role catalogue regularly.

### Q: What is separation of duties?

A constraint that no single person can complete a risky process alone, such as creating and approving the same payment. In RBAC it is enforced by mutually exclusive roles (static SoD) or by rules checked at action time (the approver must differ from the creator).

### Q: How do you implement RBAC in an Express or Nest app?

Authenticate first to get a principal with roles, then use middleware or decorators (`requirePermission("invoice:refund")`) that map roles to permissions and return `403` otherwise. Make the permission map data-driven, apply the middleware globally with an explicit opt-out for public routes, and do object-level checks in the data layer.

## Further reading

- NIST, *The NIST Model for Role-Based Access Control* (Sandhu, Ferraiolo, Kuhn); ANSI INCITS 359-2004.
- NIST SP 800-162, *Guide to Attribute Based Access Control (ABAC)*.
- Kubernetes docs, "Using RBAC Authorization"; PostgreSQL docs, "Row Security Policies".
- Open Policy Agent, AWS Cedar and OpenFGA documentation; the Google Zanzibar paper.
- OWASP Authorization Cheat Sheet.

## Hands-on practice

You will build a role-based authorization layer for a small `node:http` API: roles map to permissions, routes declare the permission they need, and a table-driven `node:test` suite proves the matrix.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `rbac.js` exporting `ROLES = { viewer: [...], editor: [...], admin: [...] }` as permission strings like `article:read`, `article:write`, `user:manage`.
2. Export `can(user, permission)`; a user may have several roles, and permissions are the union of them.
3. Write `requirePermission(permission)` as a handler wrapper: 401 if there is no user, 403 if `can` is false.
4. Create `server.js` with routes `GET /articles`, `POST /articles`, `DELETE /users/:id`, each protected, and identify the caller by an `X-User` header mapped to a hard-coded user list (fine for a lab only).
5. Create `rbac.test.js` with `node:test` and a table of `[user, permission, expected]` rows covering every role against every permission, plus a user with two roles and an unknown role.
6. Run `node --test` and make it pass. Then add a new role `auditor` (read-only plus `audit:read`) by editing only the role table, and extend the tests.

### Done when

- [ ] `node --test` passes with the full role-by-permission matrix.
- [ ] Adding `auditor` required no change to route handlers.
- [ ] An unknown role grants nothing rather than throwing.
- [ ] Unauthenticated requests get 401 and authenticated-but-forbidden ones get 403.

### Stretch

- Add an ownership rule so editors can only delete their own articles, and note why this is outside plain RBAC.
- Add role inheritance (`admin` includes `editor`) with a cycle check.
