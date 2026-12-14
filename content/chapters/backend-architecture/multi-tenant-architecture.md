---
title: Multi-Tenant Architecture
slug: multi-tenant-architecture
category: backend-architecture
order: 11
must: false
xp: 10
summary: Serving many customers (tenants) from one system while keeping their data isolated, covering database-per-tenant, schema-per-tenant and shared tables with row-level isolation, plus noisy neighbours.
readingMinutes: 12
exercises: []
---

## TL;DR

- **Multi-tenancy** means one running software system serves many customers (**tenants**), each seeing only their own data and configuration. It is the economic basis of SaaS: shared infrastructure lowers cost per customer.
- The central design choice is the **data isolation model**: **database per tenant** (strongest isolation, highest cost), **schema per tenant** (middle), or **shared schema with a `tenant_id` column** (cheapest, weakest isolation, scales to many tenants). Many products use a **hybrid**: pooled for small tenants, dedicated for large or regulated ones.
- Three recurring hard problems: **tenant isolation** (never leak data across tenants), **noisy neighbours** (one tenant's load degrading others), and **operations** (migrations, backups and per-tenant restore across thousands of tenants).
- Enforce isolation in **layers**: tenant resolution at the edge, tenant context propagated through the request, a data layer that always filters by tenant, and ideally the database itself (PostgreSQL **row-level security**) as a backstop.
- Interview framing: tenant isolation is a **security** problem first, a **performance fairness** problem second, and a **cost** problem third.

## What a tenant is

A tenant is a group of users sharing a common access scope: a company on a SaaS product, a workspace in Slack, an organisation on GitHub. Users belong to a tenant; data belongs to a tenant. Single-tenant means each customer gets a dedicated deployment (their own stack). Multi-tenant means the stack is shared, at least in part.

The spectrum is really per layer: you can share the application servers but separate the databases, or share everything.

## The three data models

```mermaid
flowchart TD
    subgraph A["1. Database per tenant"]
        APP1["App"] --> DB1[("DB tenant A")]
        APP1 --> DB2[("DB tenant B")]
        APP1 --> DB3[("DB tenant C")]
    end
    subgraph B["2. Schema per tenant"]
        APP2["App"] --> SDB[("One database")]
        SDB --- S1["schema a: users, orders"]
        SDB --- S2["schema b: users, orders"]
    end
    subgraph C["3. Shared schema"]
        APP3["App"] --> CDB[("One database")]
        CDB --- T["orders(tenant_id, id, ...)<br/>users(tenant_id, id, ...)"]
    end
```

| | Database per tenant | Schema per tenant | Shared schema (`tenant_id`) |
|---|---|---|---|
| Isolation | Strongest (separate credentials, files) | Good (separate namespace, shared server) | Weakest, depends on every query filtering |
| Cost per tenant | Highest | Medium | Lowest |
| Tenant count it suits | Tens to low thousands | Hundreds to few thousands | Thousands to millions |
| Noisy-neighbour risk | Low (can move DBs) | Medium (shared instance) | High |
| Per-tenant backup and restore | Easy | Moderate (dump a schema) | Hard (extract rows) |
| Per-tenant customisation (extra columns) | Easy | Possible | Awkward (JSONB, EAV) |
| Migrations | N migrations to roll out and track | N migrations, same server | One migration |
| Cross-tenant analytics | Hard (fan out) | Hard | Easy |
| Connection management | One pool per DB is costly | `SET search_path` per request | One pool |
| Data residency (EU tenant in EU) | Easy | Hard | Hard |

Practical limits: PostgreSQL copes badly with tens of thousands of schemas (catalog bloat, slow `pg_dump`, migration time). Many connection pools, one per tenant database, exhaust connection limits, so a proxy or per-request connection switching is needed.

### Shared schema in practice

Every tenant-owned table carries `tenant_id`, and it should be the **leading column of indexes and part of primary or unique keys** so queries are efficient and uniqueness is per tenant (a `slug` unique per tenant, not globally). Foreign keys should include tenant id too (`(tenant_id, customer_id)` references `customers(tenant_id, id)`), so a row can never point at another tenant's row.

```sql
CREATE TABLE orders (
  tenant_id   uuid NOT NULL,
  id          bigint GENERATED ALWAYS AS IDENTITY,
  customer_id bigint NOT NULL,
  total_cents bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE INDEX ON orders (tenant_id, created_at);
```

## Enforcing isolation: defence in depth

A single forgotten `WHERE tenant_id = ?` is a data breach. Do not rely on developer discipline alone.

```mermaid
sequenceDiagram
    participant C as Client
    participant E as Edge / auth middleware
    participant A as App handler
    participant D as Data layer
    participant P as PostgreSQL (RLS)
    C->>E: request + token or subdomain acme.app.com
    E->>E: resolve tenant = acme (from verified JWT claim)
    E->>A: request with ctx.tenantId
    A->>D: repo.listOrders()
    D->>P: BEGIN, then SET LOCAL app.tenant_id to the tenant uuid
    D->>P: SELECT * FROM orders
    P-->>D: only rows where tenant_id = current setting
    D-->>A: rows
    A-->>C: response
```

1. **Resolve the tenant from a trusted source.** A subdomain, a custom domain mapping, or best of all a claim in a signed token ([JWT](/chapters/session-vs-jwt)). Never trust a `tenantId` field in the request body or a header the client can set for authorisation purposes.
2. **Propagate it as request context.** In Node.js, `AsyncLocalStorage` carries the tenant through async calls without passing it everywhere.
3. **Make the data layer tenant-aware.** A repository base class or ORM scope that injects the filter, and tests that fail if a query lacks it.
4. **Use database enforcement.** PostgreSQL **row-level security** applies a policy to every query, even buggy ones.

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;  -- applies to the table owner too
CREATE POLICY tenant_isolation ON orders
  USING (tenant_id = current_setting('app.tenant_id')::uuid);
```

The application role must not be a superuser or have `BYPASSRLS`, otherwise policies are skipped.

```js
const { AsyncLocalStorage } = require('node:async_hooks');
const tenantStore = new AsyncLocalStorage();

function tenantMiddleware(req, res, next) {
  const tenantId = req.auth.tenantId;            // from verified token, not from the body
  if (!tenantId) return res.status(403).end();
  tenantStore.run({ tenantId }, next);
}

async function withTenant(pool, fn) {
  const { tenantId } = tenantStore.getStore();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // set_config(..., true) is transaction-local, so it cannot leak to the next borrower of the connection
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
```

Note the use of transaction-local settings. With a [connection pool](/chapters/connection-pooling), a session-level `SET` would leak one tenant's id to the next request that reuses the connection, and with transaction-mode pgBouncer session settings are unsafe anyway.

Other places where isolation leaks and must be tenant-scoped: **cache keys** (`tenant:42:orders`, see [caching strategies](/chapters/caching-strategies)), **search indexes**, **object storage paths**, **queues and background jobs** (carry the tenant id in the job payload and re-establish context), **logs and metrics** (tag by tenant), **file exports**, and **unique constraints**.

## Noisy neighbours and fairness

In shared infrastructure one tenant can monopolise CPU, database connections or I/O. Mitigations:

- **Per-tenant [rate limits](/chapters/rate-limiting)** and quotas, typically tiered by plan.
- **Per-tenant concurrency caps and queues** ([bulkhead](/chapters/bulkhead-pattern)), so a tenant's bulk import cannot exhaust the worker pool. Use fair scheduling, for example separate queues or per-tenant round robin.
- **Query guardrails**: statement timeouts, row limits, pagination required.
- **Tiering and placement**: move heavy tenants to dedicated databases or shards ("cells"), keep small ones pooled.
- **Per-tenant observability**: you cannot manage what you cannot see; tag metrics and traces with tenant id (watch label cardinality in metrics systems and prefer traces and logs for per-tenant detail).

## Scaling out: tenant as the shard key

Tenant id is a near-perfect [shard key](/chapters/sharding-partitioning): almost all queries are single-tenant, so a directory table maps `tenant_id` to a shard or cell, and the app routes to the right database.

```mermaid
flowchart LR
    R["Request"] --> T["Tenant resolver"]
    T --> DIR[("Tenant directory: tenant to shard")]
    T --> S1[("Shard 1: small pooled tenants")]
    T --> S2[("Shard 2: small pooled tenants")]
    T --> S3[("Dedicated DB: large or regulated tenant")]
```

A **cell-based architecture** takes it further: complete, independent copies of the whole stack, each serving a subset of tenants, which also bounds the blast radius of an outage or bad deploy.

Rebalancing means moving a tenant between shards: copy, [change data capture](/chapters/change-data-capture) to catch up, flip the directory entry. A directory approach beats hashing here because it lets you move individual tenants.

## Operations

- **Migrations**: shared schema is one migration, but a long lock affects everyone. Per-tenant databases need a migration runner that tracks the version per tenant, tolerates partial rollout and runs in batches. Use backward-compatible, expand-then-contract changes ([database migrations](/chapters/database-migrations)) because the fleet is briefly on mixed versions.
- **Onboarding**: automate provisioning (create schema or database, seed, register in directory).
- **Backup and restore**: restoring one tenant from a shared database backup is hard; plan for it (logical per-tenant exports, or choose isolation that makes it easy for tenants that need it).
- **Offboarding and compliance**: deletion on request ("right to erasure") must reach every store, including backups by policy, caches, search and analytics.
- **Customisation**: feature flags per tenant ([feature flags](/chapters/feature-flags)), configuration tables, JSONB custom fields. Avoid forking code per tenant.
- **Identity**: users may belong to several tenants (one login, many workspaces), so keep identity separate from membership, and put tenant and role into the token ([RBAC](/chapters/rbac)).

## Real-world examples

- **Slack, Shopify, Atlassian, Salesforce** are multi-tenant SaaS. Salesforce is the canonical example of a shared-schema, metadata-driven multi-tenant platform.
- **Shopify** documented pod-based architecture: independent "pods" each hold a subset of shops with their own database, a cell-style approach limiting blast radius and enabling moving shops between pods.
- **GitHub and Notion** shard by organisation or workspace so most queries touch one shard.
- **AWS** publishes SaaS tenant isolation guidance and the "pool, bridge, silo" vocabulary: pool is shared resources, silo is dedicated resources, bridge is a mix.
- **Enterprise tiers** often offer a dedicated database or region as a paid upgrade, a hybrid model driven by compliance (data residency, HIPAA).

## Trade-offs

| Choose | When | Cost |
|---|---|---|
| Shared schema | Many small tenants, self-serve, cost sensitive | Isolation depends on code and RLS; noisy neighbours; hard per-tenant restore |
| Schema per tenant | Hundreds of mid-size tenants, need namespace isolation | Catalog bloat at scale; migration orchestration |
| Database per tenant | Few large or regulated tenants, residency, per-tenant SLAs | Cost, connection overhead, operational fleet management |
| Hybrid | Wide range of tenant sizes | Two or more code paths and the tooling to move tenants between tiers |

Single-tenant deployment per customer gives maximum isolation and customisation but linear operational and cost growth, so it fits a small number of very large customers.

## Common pitfalls

1. **Missing tenant filter** in one query, especially in raw SQL, reports, admin tools and background jobs. Use RLS or a mandatory-scope layer.
2. **Trusting a client-supplied tenant id** (insecure direct object reference across tenants). Always check that the resource's tenant matches the authenticated tenant, and return 404 rather than 403 to avoid confirming existence.
3. **Global unique constraints** (email, slug) that either leak existence across tenants or block legitimate duplicates. Scope uniqueness by tenant where intended.
4. **Session-level DB settings with pooled connections** leaking tenant context. Use transaction-local settings.
5. **Unscoped caches and queues**: `cache.get('orders')` returning another tenant's data.
6. **Tenant id not in the index**, so a shared table gets slow as the tenant count grows.
7. **Ignoring noisy neighbours** until a large customer's import takes the platform down.
8. **No exit plan**: sharding by tenant with no directory makes moving a hot tenant a rewrite.
9. **Per-tenant code forks** instead of configuration, which multiplies maintenance.
10. **Superuser application role** silently bypassing row-level security.

## Interview questions

### Q: What are the main approaches to multi-tenant data storage and how do you choose?

Database per tenant, schema per tenant, or shared tables with a tenant id. Choose along isolation versus cost: shared tables scale to millions of tenants cheaply but isolation depends on every query and on RLS; database per tenant isolates strongly and supports per-tenant restore and residency but is costly and operationally heavy. Many systems are hybrid: pooled for small tenants, dedicated for large or regulated ones.

### Q: How do you guarantee one tenant cannot see another's data?

In layers: derive the tenant from a verified token, not user input; carry it in request context; make the data layer add the filter automatically; enforce in the database with row-level security using a non-superuser role and transaction-local settings; scope caches, queues and storage paths; and write tests that attempt cross-tenant access, including through background jobs.

### Q: What is the noisy-neighbour problem and how do you handle it?

One tenant consuming a disproportionate share of shared resources and degrading others. Handle with per-tenant rate limits and quotas, per-tenant concurrency limits or queues, query timeouts, observability per tenant, and moving heavy tenants to dedicated resources or their own shard or cell.

### Q: How would you shard a multi-tenant system?

Use tenant id as the shard key, because queries are almost always tenant-scoped. Keep a directory mapping tenants to shards rather than pure hashing, so you can rebalance one tenant by copying its data, catching up with change capture and flipping the mapping. Cross-tenant analytics go to a separate warehouse.

### Q: How do you run schema migrations across thousands of tenant databases?

Track the schema version per tenant, run migrations from an orchestrator in controlled batches with retries and metrics, make every migration backward compatible (expand, migrate, contract) because tenants are on mixed versions during rollout, and let the application work against both versions in that window. Canary the migration on a few tenants first.

### Q: Why is `tenant_id` often the first column of an index?

Nearly every query filters by tenant, so a leading `tenant_id` lets the B-tree narrow to one tenant's rows, keeping each tenant's data contiguous and queries fast regardless of total table size. Combined with the next column (for example `created_at`) it also serves ordered lookups within the tenant.

### Q: How is row-level security different from adding a WHERE clause in code?

RLS is enforced by the database for every query on the table, including ones from forgotten code paths, ad-hoc scripts or an ORM bug. A code-level filter is only as reliable as every developer. RLS has pitfalls (superusers and table owners bypass unless forced, policies add planning overhead, and the tenant setting must be set per transaction) so it is a backstop, not a replacement for scoping in the application.

## Further reading

- AWS Whitepaper, "SaaS Tenant Isolation Strategies" and "SaaS Lens" of the Well-Architected Framework.
- PostgreSQL documentation, "Row Security Policies".
- Microsoft Azure Architecture Center, "Multitenant SaaS database tenancy patterns" and "Architect multitenant solutions on Azure".
- Shopify Engineering, "A Pods Architecture To Allow Shopify To Scale" (2018).
- Martin Kleppmann, *Designing Data-Intensive Applications* (2017), chapter on partitioning.

## Hands-on practice

Prove tenant isolation with Postgres Row-Level Security. Build a shared-schema multi-tenant table, show a cross-tenant leak from a buggy query, then close it with an RLS policy driven by a per-request tenant setting.

### Setup

```bash
docker run -d --name pg-mt -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg-mt psql -U postgres
```

For the Node part: `mkdir mt-lab && cd mt-lab && npm init -y && npm i pg`.

### Steps

1. Create the table and data:
   ```sql
   CREATE TABLE invoices (id serial PRIMARY KEY, tenant_id int NOT NULL, amount int NOT NULL);
   INSERT INTO invoices (tenant_id, amount) VALUES (1,100),(1,200),(2,999);
   ```
2. Create a non-superuser role `app` (`CREATE ROLE app LOGIN PASSWORD 'pw';` plus `GRANT` on the table and sequence). Superusers bypass RLS, so test as `app`.
3. Show the bug: `SELECT * FROM invoices;` as `app` returns every tenant's rows.
4. Enable RLS: `ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;` and `CREATE POLICY tenant_isolation ON invoices USING (tenant_id = current_setting('app.tenant_id')::int);`.
5. In psql as `app`, run `SET app.tenant_id = 1;` then the same select. Confirm only tenant 1 rows appear, and that an `INSERT` for tenant 2 is rejected (add `WITH CHECK`).
6. In Node, write `withTenant(tenantId, fn)` that takes a pool client, runs `BEGIN`, `SELECT set_config('app.tenant_id', $1, true)`, calls `fn(client)`, then `COMMIT` and releases the client.
7. Run two concurrent `withTenant` calls for different tenants against the same pool and check there is no leakage between them.

### Done when

- [ ] Before RLS, `app` sees all rows; after, only its tenant's rows.
- [ ] An insert with a foreign `tenant_id` fails.
- [ ] `withTenant` uses transaction-local settings, so a reused pooled connection never carries over a previous tenant.
- [ ] A query with no tenant set returns an error or zero rows, never everything.

### Stretch

- Add a composite index `(tenant_id, id)` and compare `EXPLAIN` with and without it.
- Add a per-tenant rate limiter to contain a noisy neighbour.
