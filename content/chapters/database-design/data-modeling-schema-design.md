---
title: Data Modeling & Schema Design
slug: data-modeling-schema-design
category: database-design
order: 2
must: false
xp: 10
summary: Turn a business domain into tables, keys, relationships and constraints that stay correct and evolvable as the product grows.
readingMinutes: 16
exercises: []
---

## TL;DR

- Data modeling goes **conceptual -> logical -> physical**: first the entities and relationships the business talks about, then tables and keys, then types, indexes and storage details.
- Start from **entities, relationships and invariants**, then check the design against your **access patterns**. A schema that is correct but needs a six-way join for the hottest page is a design bug.
- Let the **database enforce rules**: primary keys, `NOT NULL`, `UNIQUE`, `CHECK`, foreign keys. Application-level checks alone fail under concurrency and across services.
- Know the three relationship shapes (1:1, 1:N, M:N with a junction table) and the standard patterns for tricky cases: soft delete, audit history, polymorphic associations, hierarchies, multi-tenancy.
- Choose **primary keys** deliberately (surrogate vs natural, UUID vs bigint, time-ordered IDs) and plan for **schema evolution** from the start: additive, backward-compatible changes.

## From domain to schema

A common workflow:

1. **Gather requirements as questions and operations.** "Show a customer's last 20 orders." "Cancel an order if not shipped." "Report revenue per day per category."
2. **Identify entities** (nouns: customer, order, product) and **relationships** (a customer places many orders; an order contains many products).
3. **Pin down invariants**: an order total equals the sum of its lines; an email is unique; stock is never negative.
4. **Draw the logical model** (an ER diagram), normalize it ([Normalization vs Denormalization](/chapters/normalization-vs-denormalization)).
5. **Make it physical:** types, constraints, indexes ([Indexing](/chapters/indexing)), partitioning, then deliberately denormalize hot paths if measurements demand it.

```mermaid
erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ ORDER_ITEM : contains
    PRODUCT ||--o{ ORDER_ITEM : "appears in"
    CATEGORY ||--o{ PRODUCT : groups
    CUSTOMER {
        bigint id PK
        text email UK
        text name
        timestamptz created_at
    }
    ORDER {
        bigint id PK
        bigint customer_id FK
        text status
        timestamptz placed_at
    }
    ORDER_ITEM {
        bigint order_id PK
        bigint product_id PK
        int quantity
        int unit_price_cents
    }
    PRODUCT {
        bigint id PK
        text sku UK
        text name
        int price_cents
        bigint category_id FK
    }
    CATEGORY {
        bigint id PK
        text name
    }
```
*Figure: a small e-commerce model. `ORDER_ITEM` is the junction table for the many-to-many between orders and products, and it carries its own data (quantity, price at purchase).*

Note `unit_price_cents` on the order item: the price *at the time of purchase* is a historical fact and must not change when `products.price_cents` changes. This is intentional duplication; recognizing which values are snapshots versus references is one of the most important modeling skills.

## Relationships

- **One-to-one:** split rarely-used or sensitive columns into their own table sharing the primary key (`user_profile.user_id` PK and FK). Often the better answer is just more columns.
- **One-to-many:** put the foreign key on the "many" side (`orders.customer_id`). Index the foreign key; Postgres does not do it for you.
- **Many-to-many:** a **junction table** with a composite primary key `(order_id, product_id)` and any attributes of the relationship. Never store a comma-separated list or an array of ids when you need to query or enforce integrity on both sides.

## Keys

### Primary keys

| Choice | Pros | Cons |
|--------|------|------|
| **Natural key** (email, ISBN) | Meaningful, no extra column | Real-world identifiers change, are reused or turn out not to be unique; every foreign key copies the change |
| **Auto-increment `bigint`** | Small, fast, ordered inserts (good for B-tree locality) | Leaks volume and is guessable; awkward across shards and multi-primary |
| **Random UUID v4** | Generated anywhere, unguessable | 16 bytes; random inserts scatter across the index causing page splits and cache misses |
| **Time-ordered ID** (UUID v7, ULID, Snowflake) | Globally unique **and** roughly sorted, so index-friendly | Reveals creation time; needs a clock discipline |

A pragmatic default: a surrogate `bigint` or UUIDv7 primary key, plus a `UNIQUE` constraint on the natural key. See [Unique ID Generation](/chapters/unique-id-generation) for the distributed case. Never use floating-point for money: store integer minor units (`price_cents`) or `NUMERIC`.

### Constraints are the schema's safety net

```sql
CREATE TABLE orders (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id  bigint NOT NULL REFERENCES customers(id),
  status       text   NOT NULL CHECK (status IN ('pending','paid','shipped','cancelled')),
  total_cents  int    NOT NULL CHECK (total_cents >= 0),
  placed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_customer_placed ON orders (customer_id, placed_at DESC);
```

Application code will have bugs, and several services may write to the same table. A `CHECK` or `UNIQUE` constraint is the only guard that holds under concurrent requests: "check if email exists, then insert" races, while a `UNIQUE` index does not.

## Modeling patterns you will meet

### Soft delete and audit history

Soft delete adds `deleted_at timestamptz NULL`. It keeps history and allows undo, but every query must filter it and uniqueness gets tricky (use a **partial unique index**: `CREATE UNIQUE INDEX ... ON users(email) WHERE deleted_at IS NULL`). Hard-delete and archive instead if compliance (GDPR erasure) matters. For a full history, either an `*_history` table fed by triggers, **temporal tables**, or an append-only event log ([Event Sourcing](/chapters/event-sourcing)).

### Status and state machines

Store the state in a column with a `CHECK` or enum, and record transitions (`order_status_events(order_id, from, to, at, actor)`) if you need to know *when* and *who*. Enforce legal transitions with a conditional update (`UPDATE orders SET status='shipped' WHERE id=$1 AND status='paid'`) and check the affected row count.

### Hierarchies (categories, org charts, comments)

| Pattern | Idea | Good for |
|---------|------|----------|
| Adjacency list | `parent_id` column | Simple; use recursive CTEs to traverse |
| Materialized path | `path = '/1/4/9/'` | Subtree queries with `LIKE 'prefix%'` |
| Closure table | All ancestor-descendant pairs | Fast arbitrary subtree/ancestor queries, more storage |
| Nested sets | left/right numbers | Read-heavy trees, expensive writes |

Adjacency list with `WITH RECURSIVE` is the right default in Postgres.

### Polymorphic associations

"A comment can belong to a post OR a photo." The tempting `(target_type, target_id)` pair cannot carry a real foreign key. Better: separate nullable FK columns with a `CHECK` that exactly one is set, or one comments table per parent type, or a shared supertype table that both parents reference.

### Multi-tenancy

Put `tenant_id` in every table and in every unique constraint and index prefix; enforce isolation with Postgres row-level security. The alternatives are schema-per-tenant and database-per-tenant, trading isolation for operational cost. See [Multi-Tenant Architecture](/chapters/multi-tenant-architecture).

### Flexible attributes

Entity-attribute-value (EAV) tables (`entity_id, key, value`) give maximum flexibility and terrible queries and integrity. Prefer a `jsonb` column for the long tail, with real columns for anything you filter, join or constrain on.

## Modeling for the access pattern

Relational modeling starts from the data and then checks queries; document and wide-column modeling start from the queries. Even in SQL, check each hot query:

- Does it hit an index on its filter and sort columns?
- Does it need to join more than 3 or 4 tables? Consider a denormalized column or summary table.
- Does it read a lot of rarely used wide columns (large `text`, `jsonb`) on every row? Move them to a side table, since Postgres TOASTs big values but still pays for width in scans.
- Are there unbounded lists (a user's activity feed)? Plan pagination ([Pagination](/chapters/pagination)) and partitioning by time.

```js
// Optimistic check at the application level + a constraint as the real guard.
async function createUser(pool, email, name) {
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id',
      [email.toLowerCase(), name]
    );
    return rows[0].id;
  } catch (err) {
    if (err.code === '23505') throw new Error('EMAIL_TAKEN'); // unique_violation
    throw err;
  }
}
```

Let the database reject the duplicate and translate the error; do not "SELECT first".

## Schema evolution

Schemas outlive code. Rules of thumb:

- **Additive first:** add nullable columns or columns with defaults; add new tables; never rename or drop in a single step while old code is running.
- Use **expand/contract**: add the new column, dual-write, backfill, switch reads, then drop the old one. See [Database Migrations](/chapters/database-migrations).
- Avoid encoding business meaning in magic numbers or overloaded columns.
- Version your documents if you use a document store.

## Real-world examples

- **Stripe** models money as integer amounts in the smallest currency unit plus a currency code, and gives every object a prefixed id (`ch_...`, `cus_...`); immutable events record state changes. Good illustration of snapshots vs references.
- **GitHub** keeps issues, comments and PRs in MySQL with a polymorphic-ish "issue-like" shared structure; they have written about shifting to partitioned tables as volume grew.
- **Slack's** multi-tenant design keyed everything by workspace id, which later made sharding by workspace natural. A tenant-aware key chosen early paid off years later.
- **E-commerce catalogs** commonly use fixed columns for core fields (sku, price) and `jsonb`/attribute tables for category-specific attributes (shoe size, screen resolution).

## Trade-offs

| Decision | Option A | Option B |
|----------|----------|----------|
| Keys | Surrogate id (stable, small) | Natural key (meaningful but mutable) |
| Delete | Soft delete (history, undo; filter everywhere) | Hard delete (simple; archive separately) |
| Flexibility | `jsonb`/EAV (easy change, weak integrity) | Real columns (rigid, enforced, indexable) |
| Integrity | DB constraints/FKs (safe; cost on writes and on sharding) | App-level only (fast, fragile) |
| History | Snapshot columns / history tables | Recompute from current data (wrong when prices change) |

## Common pitfalls

- Missing **foreign key indexes**, so deleting a parent or joining children scans the whole child table.
- **Storing money in floats**, or times without time zone. Use `timestamptz` and store UTC.
- **Arrays of ids or comma-separated strings** where a junction table was needed.
- **No constraints**, "we validate in the app." Eventually a script, a migration or a second service writes bad rows.
- **Soft delete without partial unique indexes**, which blocks re-registering a deleted email.
- **Enums that cannot evolve.** Native database enums are hard to change in some engines; a lookup table or `CHECK` is easier.
- **Using the production schema as the analytics schema.** Reporting queries want a star schema or warehouse; do not bend OLTP tables for it.
- **God tables** with 80 columns, half of them null, mixing unrelated concerns.

## Interview questions

### Q: How do you model a many-to-many relationship, such as students and courses?

With a junction (associative) table `enrollments(student_id, course_id, enrolled_at, grade)` with a composite primary key on the two foreign keys. Attributes that belong to the relationship (grade, date) live there. Add an index on `(course_id, student_id)` as well if you query from the course side.

### Q: Surrogate key or natural key?

Prefer a surrogate primary key because natural keys change (emails, phone numbers) and every foreign key would need to cascade. Keep the natural key as a `UNIQUE` constraint so uniqueness is still enforced. Choose bigint for simplicity or a time-ordered UUID if ids are generated in many places or must not be guessable.

### Q: How would you store the price of a product in an order?

Copy the unit price (and currency) into the order line at purchase time. The product's current price is a mutable reference; the order line's price is a historical fact. The same applies to tax rate, shipping address and product name.

### Q: How do you represent a tree such as nested comment threads or categories?

Adjacency list (`parent_id`) with recursive CTEs by default; materialized path or closure table if subtree/ancestor queries are hot and trees are deep. Nested sets suit rarely changing, read-heavy trees. Always consider a depth limit for user-generated trees.

### Q: Where should validation live: application or database?

Both, for different reasons. The application gives good error messages and early rejection; the database enforces invariants under concurrency, from every client and script. Anything that must *never* be violated (uniqueness, referential integrity, non-negative balance) belongs in a constraint.

### Q: How do you change a schema with no downtime?

Expand/contract: make additive changes that old and new code both tolerate, deploy code that writes both, backfill in batches, move reads, then remove the old structure in a later release. Avoid long table locks (use `CREATE INDEX CONCURRENTLY`, add `NOT NULL` via a `CHECK ... NOT VALID` then `VALIDATE`).

### Q: How do you model multi-tenant data?

A `tenant_id` column on every table, included in composite unique keys and index prefixes, enforced with row-level security or an ORM filter. It keeps one schema to migrate and makes sharding by tenant straightforward; very large or regulated tenants can be moved to dedicated databases.

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapters 2 and 3.
- Markus Winand, *SQL Performance Explained* and use-the-index-luke.com.
- Bill Karwin, *SQL Antipatterns* (EAV, polymorphic associations, naive trees, "Jaywalking").
- PostgreSQL documentation, "Constraints" and "Row Security Policies".
- Vlad Mihalcea's blog on primary key choices and UUID performance.

## Hands-on practice

Design and implement a schema for a small marketplace (users, products, orders, order items) and let the database itself reject bad data using keys and constraints.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker exec -it pg psql -U postgres
```

### Steps

1. First write the entities and relationships (1:N, M:N) in a short `design.md` list, with the access patterns you must serve (e.g. "orders for a user, newest first").
2. Write `schema.sql` with primary keys, foreign keys (decide `ON DELETE` per relation), `NOT NULL`, `UNIQUE(email)`, and `CHECK (price_cents >= 0)`; store money as integers.
3. Model order items as a join table with a composite key `(order_id, product_id)` and a copy of `unit_price_cents` at purchase time.
4. Try to violate each constraint with a bad `INSERT` and record the error messages.
5. Add indexes for your listed access patterns (foreign keys are not indexed automatically) and confirm with `EXPLAIN`.
6. Add a status column using a `CHECK` or enum and attempt an invalid transition value.

### Done when

- [ ] Each of PK, FK, UNIQUE, CHECK and NOT NULL has a demonstrated rejected insert.
- [ ] Prices at purchase time survive a later product price change.
- [ ] Each access pattern in `design.md` uses an index in `EXPLAIN`.
- [ ] You can justify every `ON DELETE` choice in one sentence.

### Stretch

- Add soft delete with a partial unique index so a deleted email can be reused.
