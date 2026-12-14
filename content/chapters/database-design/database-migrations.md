---
title: Database Migrations
slug: database-migrations
category: database-design
order: 14
must: false
xp: 10
summary: Version your schema changes as ordered scripts and apply them to a live database without downtime using expand and contract.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **migration** is a versioned, ordered script that changes the database schema (or data). Applying the same set of migrations to any environment yields the same schema, and the migration history lives in version control next to the code.
- A tool (Drizzle Kit, Prisma Migrate, Flyway, Liquibase, Knex, Alembic, Rails migrations) records which migrations have run in a table and applies the pending ones in order, usually inside a transaction.
- On a live system the hard part is **zero-downtime** change: old and new application versions run side by side during a deploy, so every schema change must be **backward compatible** with the code that is still running. The recipe is **expand and contract** (parallel change).
- Dangerous operations: adding a column with a volatile default on old databases, adding an index without `CONCURRENTLY`, adding `NOT NULL` or foreign keys that scan the table, renames, type changes, and long-running `ALTER TABLE` waiting on locks.
- Treat applied migrations as **immutable**; fix mistakes with a new migration. Prefer forward-only migrations plus a tested backup/restore story over relying on `down` scripts.

## Why migrations

The schema is part of your application's code, and it changes constantly. Without migrations, schema changes are manual `ALTER TABLE` commands run by someone on production, forgotten in staging, and impossible to review or reproduce. Migrations give you:

- **Reproducibility**: a fresh database can be built from zero (CI, local dev, disaster recovery drills).
- **Reviewability**: schema changes go through pull requests.
- **Ordering and idempotent application**: each migration runs exactly once per database.
- **Team coordination**: two branches adding migrations conflict visibly rather than silently.

```mermaid
flowchart LR
    A["Developer writes migration 0007_add_status.sql"] --> B["PR review + CI applies all migrations to an empty DB"]
    B --> C["Deploy pipeline runs migrate step"]
    C --> D{"Is 0007 in the migrations table?"}
    D -- "no" --> E["BEGIN; run SQL; record 0007; COMMIT"]
    D -- "yes" --> F["Skip"]
    E --> G["Roll out new application version"]
    F --> G
```
*Figure: a migration tool applies only the pending files, in order, and records each one.*

## How migration tools work

A migrations directory with sequential or timestamped files, and a bookkeeping table in the database:

```
migrations/
  0001_create_users.sql
  0002_create_orders.sql
  0003_add_orders_status.sql
```

```sql
-- the tool's bookkeeping table (names vary: _prisma_migrations, flyway_schema_history, __drizzle_migrations, alembic_version)
CREATE TABLE schema_migrations (
  version    text PRIMARY KEY,
  checksum   text NOT NULL,        -- detects edits to an already-applied file
  applied_at timestamptz NOT NULL DEFAULT now()
);
```

A tiny runner shows the whole idea:

```js
import fs from "node:fs/promises";
import crypto from "node:crypto";

async function migrate(pool, dir) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations
    (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727274)"); // one migrator at a time across instances
    for (const f of files) {
      const sql = await fs.readFile(`${dir}/${f}`, "utf8");
      const sum = crypto.createHash("sha256").update(sql).digest("hex");
      const { rows } = await client.query("SELECT checksum FROM schema_migrations WHERE version = $1", [f]);
      if (rows.length) {
        if (rows[0].checksum !== sum) throw new Error(`Applied migration ${f} was modified`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [f, sum]);
        await client.query("COMMIT");
      } catch (e) { await client.query("ROLLBACK"); throw new Error(`Migration ${f} failed: ${e.message}`); }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    client.release();
  }
}
```

Points to notice: the **advisory lock** so concurrently started instances do not race; the **checksum** that catches edits to applied files; running DDL **in a transaction** (Postgres supports transactional DDL, so a failed migration leaves nothing half-applied; MySQL commits DDL implicitly, so a failure can leave partial changes and you need smaller, individually safe steps). Some statements cannot run inside a transaction at all in Postgres, notably `CREATE INDEX CONCURRENTLY`; tools offer a per-migration "no transaction" option.

Two styles of migration tool:

- **Migration-file based** (Flyway, Liquibase, Rails, Alembic, Knex, Drizzle Kit): you (or a generator diffing your models) write explicit scripts.
- **Declarative/state-based** (Atlas, some Terraform-like tools): you declare the desired schema and the tool computes a plan; review the generated plan, since it cannot infer intent such as rename vs drop-and-add.

## The deploy problem: old and new code coexist

During a rolling deploy, or between "run migration" and "all pods restarted", **both versions of the application run against the same schema**. If you rename `users.name` to `users.full_name` in one step:

- Migrate first: old code still running reads `name` and crashes.
- Deploy first: new code reads `full_name` that does not exist yet.

There is no ordering that works, so a breaking change must be **split into backward-compatible steps**.

## Expand and contract (parallel change)

```mermaid
flowchart TD
    A["1. EXPAND: add new column full_name (nullable), compatible with old code"] --> B["2. Deploy code that writes BOTH name and full_name, reads old"]
    B --> C["3. BACKFILL: copy name to full_name in small batches"]
    C --> D["4. Deploy code that reads full_name, still writes both"]
    D --> E["5. Deploy code that uses only full_name"]
    E --> F["6. CONTRACT: drop column name in a later migration"]
```
*Figure: renaming a column safely takes several deploys; each step works with both the previous and the next code version.*

Each step can be deployed and rolled back independently. The same pattern covers changing a column type, splitting a table, or moving data to a new table.

### Common operations and how to do them safely (PostgreSQL)

| Change | Naive version | Safer approach |
|--------|---------------|----------------|
| Add nullable column | `ALTER TABLE t ADD COLUMN c int` | Fast (metadata only). Fine. |
| Add column with constant default | Used to rewrite the table | Postgres 11+ stores the default in the catalog: instant. Older versions and volatile defaults (`random()`) rewrite. |
| Add `NOT NULL` | `SET NOT NULL` scans the whole table under a strong lock | Add `CHECK (c IS NOT NULL) NOT VALID`, then `VALIDATE CONSTRAINT` (weaker lock), then `SET NOT NULL` (PG 12+ uses the validated check to skip the scan), drop the check. |
| Add index | `CREATE INDEX` blocks writes | `CREATE INDEX CONCURRENTLY` (slower, cannot run in a transaction; check for `INVALID` indexes after a failure). See [indexing](/chapters/indexing). |
| Add foreign key | Locks and validates | `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT`. |
| Rename column/table | Breaks old code instantly | Expand and contract (or a view/compat alias during transition). |
| Change column type | Rewrites table under `ACCESS EXCLUSIVE` | New column, dual write, backfill, switch, drop. Some casts (e.g. `varchar(n)` widening) are metadata-only. |
| Drop column | Breaks old code still referencing it | First deploy code that stops using it; then drop. |
| Big backfill | One giant `UPDATE` | Batches (for instance 1,000-10,000 rows by primary-key range), commit each, sleep between to limit replication lag and bloat. |

```sql
-- Backfill in batches: repeat until 0 rows are updated.
UPDATE users SET full_name = name
WHERE id IN (
  SELECT id FROM users WHERE full_name IS NULL ORDER BY id LIMIT 5000
);
```

### Locks: the silent outage

Most DDL takes a lock on the table. `ALTER TABLE` needs `ACCESS EXCLUSIVE` for many forms, which conflicts with **every** other lock, including plain `SELECT`s. The trap: if a long-running query holds a conflicting lock, your `ALTER` **queues**, and every query arriving after it queues **behind your ALTER**. A migration that "would only take 5 ms" can stall the whole table for minutes.

Defenses:

- `SET lock_timeout = '3s'` in the migration, so it fails fast and can be retried instead of blocking traffic.
- Set `statement_timeout` for the migration.
- Run schema changes in quiet periods, retry on lock timeout.
- Watch for long transactions (see [connection pooling](/chapters/connection-pooling) and `idle in transaction`).
- On MySQL, use online DDL (`ALGORITHM=INPLACE, LOCK=NONE` where supported) or tools like **gh-ost** / **pt-online-schema-change**, which build a shadow table, copy rows in batches, replay changes, and swap.

## Data migrations and rollbacks

- **Schema vs data migrations**: keep them in separate files; data backfills can be long and need batching, retry and monitoring. Large ones are often run as application jobs, not in the deploy migration step.
- **Rollback**: `down` scripts are tempting but frequently untested and cannot restore dropped data. Production practice is to **roll forward** (fix with a new migration), keep each step backward compatible so the application can roll back independently of the schema, and rely on backups/PITR for disasters.
- **Never edit an applied migration.** Checksums catch it; teammates' databases and production already ran the old version.
- **Idempotent guards** (`IF NOT EXISTS`) help re-runs but can hide drift; do not use them as a substitute for ordering.
- **Seed/reference data** that the app requires (roles, enum rows) belongs in migrations; fake dev data does not.

## When to run migrations

- **As a separate deploy step before the new code** (the usual choice): a single job runs migrations once; the new version rolls out after it succeeds. This is why backward-compatible "expand" changes come *first*.
- **On application startup**: simple, but N instances race (use a lock), a slow migration delays readiness probes, and a failing migration crash-loops the fleet. Acceptable for small apps and single-instance deployments.
- **In [serverless](/chapters/serverless) or ephemeral environments**: run from CI/CD against a direct (not pooled) connection.

## Real-world examples

- **GitHub** built `gh-ost` to alter huge MySQL tables without triggers or blocking; **Percona's `pt-online-schema-change`** and Facebook's OSC are earlier tools.
- **Stripe** documents "online migrations at scale": dual-write, backfill, switch reads, then remove the old path, the expand-and-contract pattern applied to a huge payments dataset.
- **Rails** ships migrations with the framework; the `strong_migrations` gem flags unsafe operations (non-concurrent indexes, column renames) and suggests the safe variant.
- **Flyway/Liquibase** dominate in JVM shops, with versioned SQL files and checksums; **Alembic** for SQLAlchemy; **Prisma Migrate** and **Drizzle Kit** in the TypeScript world generate SQL from schema diffs which you should review before applying.
- **Schema registries and [CDC](/chapters/change-data-capture)** consumers add another compatibility surface: a column rename also breaks downstream event consumers.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Generated migrations (ORM diff) | Fast, matches models | Cannot express intent (rename vs drop+add); may emit unsafe DDL; always review |
| Handwritten SQL | Full control over lock behavior | More effort, easier to make mistakes without review |
| Expand and contract | Zero downtime, reversible steps | Several deploys, temporary duplicate columns and dual-write code |
| Single-step breaking change | Simple | Requires downtime or a maintenance window |
| Run on startup | No separate pipeline step | Races, slow startup, risky failure mode |
| Forward-only | Honest about irreversibility | Needs good backups and small steps |

## Common pitfalls

- Editing a migration that has already been applied elsewhere.
- Renaming or dropping columns in the same release as the code change.
- `CREATE INDEX` without `CONCURRENTLY` on a hot table.
- Adding `NOT NULL` or a foreign key to a big table in one blocking step.
- No `lock_timeout`, so a DDL waits behind a long query and blocks everything behind it.
- One huge backfill `UPDATE` that bloats the table, floods the WAL and spikes [replica](/chapters/replication) lag.
- Migrating through a transaction-mode pooler or with a connection that has session-level locks and settings behaving unexpectedly; use a direct connection.
- Two branches creating migrations with the same number or conflicting timestamps; resolve at merge time.
- Not testing migrations on a production-sized copy of the data (a migration fast on 1,000 rows may take hours on 500 million).
- Treating `down` migrations as a safety net without ever running them.

## Interview questions

### Q: What is a database migration and why use a tool for it?

A versioned, ordered change to the schema (or data), stored in source control and applied exactly once per environment with a bookkeeping table. It makes schemas reproducible, reviewable and consistent across dev, CI and production, and detects drift or edits through checksums.

### Q: How would you rename a column with zero downtime?

Expand and contract: add the new column; deploy code that writes both; backfill old rows in batches; switch reads to the new column; stop writing the old one; finally drop it in a later migration. Each step is compatible with the code running before and after it, because during a rolling deploy two application versions share the schema.

### Q: Why is adding an index to a large Postgres table risky, and what do you do?

A plain `CREATE INDEX` blocks writes for the duration of the build. Use `CREATE INDEX CONCURRENTLY`, which allows writes but takes longer, cannot run in a transaction, and can leave an `INVALID` index on failure that must be dropped and retried.

### Q: A migration "that takes milliseconds" caused a production outage. How?

`ALTER TABLE` needs a strong lock; a long-running transaction held a conflicting lock, so the `ALTER` waited, and every subsequent query on the table queued behind it. Prevent with `lock_timeout`, retry logic, and checking for long transactions before running DDL.

### Q: Should you write down migrations?

They are useful in development, but in production rollbacks of schema changes are risky (dropped data cannot return, and they are rarely tested). Prefer backward-compatible, forward-only steps so the application can roll back independently, with backups and point-in-time recovery for disasters.

### Q: How do you backfill a billion-row column safely?

Do it outside the blocking deploy path: batches by primary-key range, each in its own short transaction, with throttling to limit replication lag and vacuum pressure, idempotent and resumable (track progress), and monitored. Write the new column in application code first so no new rows are missed.

### Q: Run migrations at app startup or as a deploy step?

A separate step run once before the rollout is more robust: no races between instances, failures stop the deploy instead of crash-looping, and the schema is ready before new code runs. If you run at startup, guard with an advisory lock and keep migrations quick.

## Further reading

- PostgreSQL docs: `ALTER TABLE` (lock levels), `CREATE INDEX CONCURRENTLY`, `lock_timeout`.
- Martin Fowler and Pramod Sadalage, "Evolutionary Database Design"; Danilo Sato, "Parallel Change" (expand and contract).
- Stripe Engineering, "Online migrations at scale".
- GitHub Engineering, "Introducing gh-ost"; `strong_migrations` README (catalog of unsafe operations and fixes).
- Flyway, Liquibase, Drizzle Kit and Prisma Migrate documentation.

## Hands-on practice

Run a zero-downtime migration using expand and contract on a live table: rename a column while a Node.js writer keeps inserting, without ever failing a request.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
mkdir mig && cd mig && npm init -y && npm i pg
```

### Steps

1. Create `users(id serial primary key, fullname text)` and seed 200k rows with `generate_series`.
2. Write `writer.mjs` that inserts a row every 20 ms using `fullname` and logs any error.
3. Naively run `ALTER TABLE users RENAME COLUMN fullname TO name;` and see the writer fail immediately.
4. Redo with expand and contract: add nullable `name`; update the writer to write both columns; backfill in batches of 10k (`UPDATE ... WHERE id BETWEEN ...`).
5. Add `CREATE INDEX CONCURRENTLY` on `name` and a `NOT NULL` via `CHECK (name IS NOT NULL) NOT VALID` then `VALIDATE CONSTRAINT`.
6. Switch the writer to `name` only, then drop `fullname`. Keep the writer running throughout.
7. Set `SET lock_timeout = '2s'` before the DDL and show it failing fast when you hold a conflicting lock in another session.

### Done when

- [ ] The naive rename produces writer errors.
- [ ] The staged migration finishes with zero writer errors.
- [ ] All rows have `name` populated and a valid constraint.
- [ ] You can list which step is the expand and which is the contract.

### Stretch

- Write each step as numbered `.sql` files with a tiny runner that records applied versions in a table.
