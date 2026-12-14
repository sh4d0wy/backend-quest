---
title: SQL vs NoSQL
slug: sql-vs-nosql
category: database-design
order: 1
must: true
xp: 20
summary: Relational and non-relational databases make different trade-offs on data model, consistency, querying and scaling; learn to pick by access pattern, not by hype.
readingMinutes: 22
exercises: []
---

## TL;DR

- **SQL (relational)** databases store data in tables with a fixed schema, relate rows with keys, query with a declarative language, and give you multi-row **ACID transactions** and joins. PostgreSQL, MySQL, SQL Server and Oracle are the usual names.
- **NoSQL** is not one thing. It is four or five families that each give up some relational feature in return for a specific strength: **key-value** (Redis, DynamoDB), **document** (MongoDB, Firestore), **wide-column** (Cassandra, HBase, Bigtable), **graph** (Neo4j) and often **search / time-series** engines.
- The decision is driven by **access patterns, consistency needs and scale**, not by "structured vs unstructured". Ask: what are my queries, do I need multi-entity transactions, how big will this get, and how much will the shape of the data change?
- **Default to a relational database** (Postgres is a fine default) until you can name a concrete requirement it cannot meet. It scales much further than people assume, and a relational model keeps ad-hoc questions cheap.
- Modern lines have blurred: Postgres has `jsonb`, MongoDB has multi-document transactions, DynamoDB has transactions, and "NewSQL" systems (CockroachDB, Spanner, TiDB) offer SQL plus horizontal scale. **Polyglot persistence**, using several stores each for what it does best, is normal in larger systems.

## What "relational" actually buys you

A relational database is built on three ideas:

1. **Schema on write.** Every table has declared columns and types. The database rejects data that does not fit (`NOT NULL`, `CHECK`, `FOREIGN KEY`, `UNIQUE`). The schema is a contract enforced in one place instead of in every service.
2. **Declarative queries.** You say *what* you want (`SELECT ... JOIN ... WHERE ... GROUP BY`); the query planner chooses *how* (which index, which join algorithm). New questions need no new data structure, only a new query.
3. **Transactions.** Several statements across several rows and tables commit or roll back together, with isolation from concurrent work. See [ACID & Transactions](/chapters/acid-transactions) and [Isolation Levels](/chapters/isolation-levels).

```sql
-- Move money between accounts: one atomic unit across two rows.
BEGIN;
UPDATE accounts SET balance = balance - 100 WHERE id = 1 AND balance >= 100;
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
INSERT INTO transfers (from_id, to_id, amount) VALUES (1, 2, 100);
COMMIT;
```

The cost of those features is that they are harder to scale **horizontally**. A single-node relational database scales **vertically** very well (a large Postgres instance handles tens of thousands of transactions per second), and reads scale out with [replicas](/chapters/replication). Scaling *writes* beyond one machine needs [sharding](/chapters/sharding-partitioning), which breaks cross-shard joins and transactions unless the database does it for you.

## The NoSQL families

"NoSQL" originally meant "not only SQL": systems built from around 2005 to 2010 by companies (Amazon Dynamo, Google Bigtable) whose scale or availability needs outgrew a single relational node. Each family optimizes a different access pattern.

```mermaid
flowchart TD
    A[Data stores] --> R[Relational<br/>tables, joins, ACID]
    A --> N[NoSQL]
    N --> KV[Key-value<br/>get/put by key<br/>Redis, DynamoDB]
    N --> D[Document<br/>nested JSON by id<br/>MongoDB, Firestore]
    N --> W[Wide-column<br/>partition key + sorted columns<br/>Cassandra, Bigtable]
    N --> G[Graph<br/>nodes and edges<br/>Neo4j]
    N --> S[Search / time-series<br/>Elasticsearch, InfluxDB]
```
*Figure: the main database families. NoSQL is a grab-bag, so "should we use NoSQL?" is not a well-formed question.*

| Family | Data model | Strong at | Weak at | Typical use |
|--------|------------|-----------|---------|-------------|
| Key-value | Opaque value per key | Lookups by key at very low latency, trivial horizontal scaling | Any query that is not by key | Sessions, caches, feature flags, shopping carts. See [Redis Basics](/chapters/redis-basics) |
| Document | JSON-like documents, nested | Reading/writing one aggregate (an order with its line items) in one operation; flexible shape | Many-to-many relations, cross-document joins and transactions (improving) | Catalogs, content, user profiles |
| Wide-column | Rows by partition key, columns sorted within the partition | Massive write throughput, time-ordered data, multi-region availability | Ad-hoc queries; you must design tables per query | Event logs, messaging, IoT telemetry |
| Graph | Nodes, edges, properties | Multi-hop traversals ("friends of friends who bought X") | Bulk analytics, simple tabular workloads | Social graphs, fraud rings, recommendations |
| Search / time-series | Inverted index / time-partitioned data | Full-text, aggregations, metrics over time | Being a system of record | Search boxes, logs, monitoring |

### A closer look at the two you will be asked about

**Document stores** keep an aggregate together. An order looks like this:

```json
{
  "_id": "ord_981",
  "customerId": "c_42",
  "status": "paid",
  "items": [
    { "sku": "kb-01", "qty": 1, "price": 4900 },
    { "sku": "ms-07", "qty": 2, "price": 1500 }
  ],
  "shipTo": { "city": "Pune", "zip": "411001" }
}
```

One read fetches the whole order: no join, one disk seek. That is the document model's best argument: **data that is read together is stored together** (locality). The price is duplication (the product name copied into each order) and awkward queries across aggregates ("revenue per product category last month").

**Wide-column stores** (Cassandra) are really *partitioned, sorted maps*. You pick a **partition key** (decides which node) and **clustering columns** (sort order within the partition). Queries must supply the partition key. You model one table *per query*, duplicating data freely:

```sql
-- CQL: all messages of a chat room, newest first, one partition read.
CREATE TABLE messages_by_room (
  room_id uuid, sent_at timeuuid, sender text, body text,
  PRIMARY KEY ((room_id), sent_at)
) WITH CLUSTERING ORDER BY (sent_at DESC);
```

## Comparing the two worlds along the axes that matter

### 1. Data model and schema

- **SQL:** schema on write, normalized. A change means a migration ([Database Migrations](/chapters/database-migrations)) but the database guarantees every row matches.
- **NoSQL:** usually **schema on read**. The database accepts any document; the *application* interprets it. That is flexible during rapid iteration but moves the integrity burden into code: old documents with old shapes live forever unless you backfill. "Schemaless" really means "the schema is implicit and enforced by your code", so you need versioned documents and careful reads.

### 2. Query flexibility

SQL wins for **unknown future queries**. With joins, aggregations and ad-hoc `WHERE`, product and analytics teams can ask new questions without engineering. NoSQL stores that are designed around **known access patterns** (DynamoDB, Cassandra) are fast and cheap for the queries you designed, and painful or impossible for others. In DynamoDB you design the key schema and secondary indexes *after* listing your queries; changing the access pattern later can mean a table redesign and backfill.

### 3. Consistency and transactions

Relational databases give strong consistency and multi-row ACID by default. Many NoSQL systems default to **eventual consistency** in exchange for availability and latency, per the [CAP theorem](/chapters/cap-theorem) and PACELC trade-offs. Examples:

- Cassandra and DynamoDB (default reads) let you choose per query: `ONE`, `QUORUM`, `ALL` ([Quorum](/chapters/quorum)), trading latency against freshness.
- MongoDB offers multi-document transactions since 4.0 and DynamoDB offers `TransactWriteItems`, but they carry limits and performance costs; the data model is supposed to make them rare.

Note that "NoSQL = no ACID" is out of date. Single-document or single-partition atomicity is nearly universal; the real difference is *cross-entity* guarantees and how much they cost. For more on the spectrum see [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency).

### 4. Scaling

```mermaid
flowchart LR
    subgraph SQL["Single-node relational"]
        P[(Primary)] --> R1[(Replica)]
        P --> R2[(Replica)]
    end
    subgraph NS["Natively distributed NoSQL"]
        C1[(Node A<br/>keys 0-33)]
        C2[(Node B<br/>keys 34-66)]
        C3[(Node C<br/>keys 67-99)]
    end
    App1[Reads] --> R1
    App1 --> R2
    App2[Writes] --> P
    App3[Reads and writes by key] --> C1
    App3 --> C2
    App3 --> C3
```
*Figure: a relational primary scales reads with replicas but writes only vertically; a Dynamo-style store partitions writes across nodes from day one.*

- Relational: scale up first, add read replicas, add caching, and only then [shard](/chapters/sharding-partitioning). Sharding a relational database yourself costs you cross-shard joins, global unique constraints and distributed transactions.
- Dynamo/Cassandra-style: built to partition by key using [consistent hashing](/chapters/consistent-hashing); adding nodes is routine. The trade-off is the restricted query model.
- NewSQL (Spanner, CockroachDB, YugabyteDB, TiDB): distributed SQL with transactions. You get both, paying in write latency (consensus across replicas, see [Leader Election & Consensus](/chapters/leader-election-consensus)) and operational complexity.

Be careful with "NoSQL scales, SQL doesn't". Most companies never exceed what one well-run Postgres plus replicas handle. Instagram, Shopify and GitHub ran on sharded MySQL/Postgres at enormous scale.

## How to choose: a decision walk-through

```mermaid
flowchart TD
    Q1{Need multi-row transactions<br/>or strong invariants<br/>e.g. money, inventory?} -->|yes| SQL[Relational DB]
    Q1 -->|no| Q2{Queries are known,<br/>mostly by key,<br/>and volume is huge?}
    Q2 -->|yes| Q3{Data is nested aggregates<br/>or time-ordered events?}
    Q3 -->|aggregates| DOC[Document or key-value store]
    Q3 -->|events, write-heavy| WC[Wide-column store]
    Q2 -->|no| Q4{Relationships are the query<br/>multi-hop traversals?}
    Q4 -->|yes| GR[Graph database]
    Q4 -->|no| SQL
```
*Figure: a rough heuristic. When in doubt, you land on the relational database, which is the point.*

A useful checklist:

1. **List the top 10 queries and writes** with their frequency and latency targets.
2. **Identify invariants** that span entities (balance never negative, unique username, stock never below zero). These are far easier in SQL.
3. **Estimate size and growth.** Terabytes with a single-key access pattern points toward key-value/wide-column. Gigabytes to a few TB points to relational.
4. **Consider the team.** Operating Cassandra well is a specialty. Managed services (RDS, Aurora, DynamoDB, Atlas) shift but do not remove this.
5. **Think about change.** If the shape of data and queries will keep changing, relational flexibility beats a store tied to today's access patterns.

### Using Postgres `jsonb` as a middle path

Often the answer to "some of our data is semi-structured" is a relational table with a `jsonb` column:

```js
// Node.js with node-postgres: relational core + flexible attributes.
await pool.query(
  `INSERT INTO products (sku, name, attrs) VALUES ($1, $2, $3)`,
  ['kb-01', 'Keyboard', JSON.stringify({ switch: 'brown', layout: 'ISO', wireless: true })]
);

// GIN index makes containment queries fast.
await pool.query(`CREATE INDEX IF NOT EXISTS products_attrs_gin ON products USING GIN (attrs)`);
const { rows } = await pool.query(`SELECT sku FROM products WHERE attrs @> $1`, [JSON.stringify({ wireless: true })]);
```

You keep ACID, joins and constraints for the stable columns and flexibility for the long tail.

## Real-world examples

- **Amazon and the Dynamo paper (2007).** The shopping cart had to accept writes even during network partitions. Dynamo chose availability and eventual consistency, with vector clocks and application-level conflict resolution ("merge the carts"). DynamoDB is its managed descendant. The lesson: pick the store whose consistency model matches the business cost of being wrong or unavailable.
- **Discord's messages.** Started on MongoDB, moved to Cassandra for the append-heavy, partition-by-channel, time-ordered access pattern, and later migrated to ScyllaDB to reduce latency spikes from compaction and garbage collection. Their workload (read recent messages of one channel) is textbook wide-column.
- **Shopify, GitHub, Instagram.** Core business data stays in sharded MySQL/Postgres. They chose relational for correctness and a flexible query model, then added sharding, replicas and caches around it.
- **Uber's Schemaless and later Docstore.** Built a key-value/document layer on top of sharded MySQL to get NoSQL ergonomics with an operationally familiar storage engine. The line between SQL and NoSQL is an implementation detail in many large systems.
- **Typical polyglot e-commerce stack:** Postgres for orders and payments (ACID), Redis for sessions and carts cache, Elasticsearch for product search, a document store or `jsonb` for the catalog, an object store for images, Kafka for events between them (see [Message Queues & Kafka Basics](/chapters/message-queues-kafka-basics)). Keeping the stores in sync is then your problem; see [Change Data Capture](/chapters/change-data-capture).

## Trade-offs

| Dimension | Relational | NoSQL (generalized) |
|-----------|------------|---------------------|
| Ad-hoc queries, joins, reporting | Excellent | Limited or by design; often needs a separate analytics store |
| Multi-entity transactions | Native | Limited scope or absent |
| Schema evolution | Explicit migrations, strict | Easy to start, implicit versions to manage |
| Horizontal write scaling | Hard (manual sharding or NewSQL) | Designed in (for Dynamo-style systems) |
| Latency at huge scale for key lookups | Good, needs caching/tuning | Often single-digit ms predictably |
| Data duplication | Minimal (normalized) | Intentional (denormalized per query) |
| Operational maturity, tooling, talent | Very high | Varies by product |
| Cost model | Provisioned instance | Often per-request (DynamoDB) which can surprise at scale |

## Common pitfalls

- **Choosing NoSQL "because it scales" at 50 GB.** You swap a solved problem for self-inflicted data-modeling pain.
- **Choosing NoSQL "because we have no schema yet".** Schemaless data still has a schema, scattered across application code. Six months later you have five document shapes and no migration tooling.
- **Using a document store as a relational one.** Modeling many-to-many with references and doing joins in application code gives you the downsides of both. If your data is highly relational, use a relational database.
- **Hot partitions.** In key-value and wide-column stores, a skewed partition key (a celebrity user, a timestamp prefix, a single tenant) concentrates traffic on one node. See [Hot Keys](/chapters/hot-keys).
- **Forgetting access patterns change.** A DynamoDB table designed for today's queries can require a full redesign for tomorrow's. Plan for exports into a warehouse for analytics.
- **Assuming "NoSQL has no transactions" or "SQL cannot store JSON".** Both are outdated; check the specific product and version.
- **Dual-writing to two stores** without a mechanism for consistency. Prefer one source of truth and derive others via [CDC](/chapters/change-data-capture) or the [transactional outbox](/chapters/transactional-outbox).
- **Ignoring consistency defaults.** Reading from a DynamoDB or Cassandra replica at low consistency level and being surprised by stale data.

## Interview questions

### Q: When would you choose NoSQL over SQL?

When a concrete requirement favors it: (1) the access pattern is known and key-based and volume or write throughput exceeds what a single relational primary can handle (event ingestion, messaging, sessions); (2) the data is naturally an aggregate read and written as a unit (documents); (3) you need multi-region active-active availability with tunable consistency; (4) the workload is a graph traversal or full-text search that relational engines do poorly. Absent those, I default to a relational database and add specialized stores where a measured need appears.

### Q: Does NoSQL mean no schema and no ACID?

No. Document stores have no *enforced* schema by default, but the application still assumes one; many offer optional validation (MongoDB JSON Schema). Atomicity within one document or partition is nearly universal, and several NoSQL systems now provide multi-item transactions (MongoDB, DynamoDB, FoundationDB). The real differences are scope and cost of those guarantees, and whether the query model supports joins.

### Q: How would you model a social feed or e-commerce order in a document store versus a relational one?

An order is a good aggregate: embed line items and the shipping address in the order document, since they are always read with it and have no independent life. Reference customers and products by id because they are shared and change independently (or copy the price and name at purchase time, which you want anyway as a historical record). In relational form, `orders`, `order_items`, `products`, `customers` are separate normalized tables and a join assembles the order. The document gives one-read locality; relational gives flexible reporting and guarantees. See [Data Modeling & Schema Design](/chapters/data-modeling-schema-design).

### Q: Relational databases do not scale horizontally. Is that true?

Partly. A single node scales vertically a long way, reads scale with replicas, and writes scale by sharding. What is hard is *transparent* horizontal write scaling with cross-shard transactions; sharding by hand loses joins and foreign keys across shards. NewSQL systems (Spanner, CockroachDB) provide it with consensus-based replication at a latency cost. So the accurate statement: classic single-primary relational databases scale writes vertically.

### Q: What is polyglot persistence and what is its downside?

Using different stores for different workloads (Postgres for orders, Redis for cache, Elasticsearch for search). The upside is that each workload gets a fitting engine. The downside is operational load (more systems to run, secure, back up and monitor) and consistency between copies of the data. The mitigation is one source of truth with derived stores fed via CDC or an outbox, and accepting that derived stores are eventually consistent.

### Q: A team wants MongoDB because their data model keeps changing. What do you ask them?

What the queries are, whether there are cross-document invariants, and what "changing" means. If it is new optional attributes, `jsonb` in Postgres might cover it. If it is a flexible aggregate with simple key lookups, MongoDB is reasonable but they need document versioning and validation. If relationships are growing (users, teams, permissions, billing), that is a signal that the relational model will serve them better.

### Q: How does the CAP theorem relate to the SQL vs NoSQL choice?

CAP says that during a network partition you must choose consistency or availability. Many Dynamo-style systems choose availability (AP) with eventual consistency and let you tune it per query; classic single-primary SQL databases effectively choose consistency (CP) for writes during a partition (the primary on the minority side stops accepting writes after failover). It is a spectrum, and CAP only concerns partitions; in normal operation the trade-off is latency vs consistency (PACELC).

## Further reading

- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 2 (Data Models and Query Languages) and chapter 5-6 (replication, partitioning).
- DeCandia et al., "Dynamo: Amazon's Highly Available Key-value Store" (SOSP 2007).
- Chang et al., "Bigtable: A Distributed Storage System for Structured Data" (OSDI 2006).
- Alex DeBrie, *The DynamoDB Book*, for access-pattern-first modeling.
- PostgreSQL documentation, "JSON Types" and "GIN indexes".
- Discord engineering blog, "How Discord Stores Trillions of Messages".

## Hands-on practice

Model the same small feature (a shopping cart and order history) in Postgres and as a document store, run the same three queries on both, and write down which model made each query easier or harder.

### Setup

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
docker run -d --name mongo -p 27017:27017 mongo:8
docker exec -it mongo mongosh
```

### Steps

1. Write the three access patterns first in `queries.md`: (a) fetch one order with its lines, (b) total revenue per product, (c) find all orders containing a product.
2. In Postgres model `orders` and `order_lines` with FKs; load 50k orders; write the three queries and add indexes as needed.
3. In MongoDB model one `orders` document with embedded `lines`; load the same data; write the three queries (aggregation pipeline for b) and index `lines.product_id`.
4. Time each query on both with `EXPLAIN ANALYZE` / `.explain("executionStats")`.
5. Change a product's name or price and see what each model requires you to update, and what happens to history.
6. Try an ad-hoc new query ("top 10 customers by total spend last 30 days") and note the effort on each side.
7. Write a one-page recommendation: when you would pick each for this feature.

### Done when

- [ ] Same dataset and the same three queries run on both stores.
- [ ] You have timing and index notes for each.
- [ ] You identified one operation that was clearly harder in each model.
- [ ] Your recommendation cites measured results, not slogans.

### Stretch

- Try Postgres `jsonb` with a GIN index for the document model and compare to Mongo.
