---
title: SQL Injection
slug: sql-injection
category: auth-security
order: 10
must: true
xp: 20
summary: How untrusted input that is concatenated into SQL becomes code, and how parameterized queries, allow-lists and least privilege shut it down.
readingMinutes: 20
exercises: []
---

## TL;DR

- **SQL injection (SQLi)** happens when untrusted input is concatenated into a SQL string, so the database parses the input as **code** instead of **data**. It has been in the OWASP Top 10 for two decades (now under "Injection").
- Impact ranges from reading every row (data breach), to bypassing login, modifying or deleting data, and in bad setups running commands on the database host.
- **The fix is structural: parameterized queries (prepared statements).** The SQL text and the values travel separately, so a value can never change the query's structure. Escaping by hand is fragile and not the primary defense.
- Parameters cannot stand in for **identifiers** (table or column names), `ORDER BY` direction or keywords. For those use a strict **allow-list**.
- Defense in depth: **least-privilege database accounts**, input validation, no verbose SQL errors to clients, a WAF as a safety net, and tests and scanners in CI.
- ORMs and query builders are safe by default, but every one has a "raw" escape hatch where the same bug reappears.

## What the vulnerability looks like

The vulnerable pattern, shown here so you can recognize it in code review:

```js
// VULNERABLE: never build SQL by string concatenation or template literals
app.get('/users', async (req, res) => {
  const sql = `SELECT id, name FROM users WHERE email = '${req.query.email}'`;
  const { rows } = await pool.query(sql);
  res.json(rows);
});
```

If `email` is `alice@example.com`, the query is fine. If an attacker sends `' OR '1'='1`, the SQL text becomes:

```sql
SELECT id, name FROM users WHERE email = '' OR '1'='1'
```

The condition is always true, so every user is returned. The input escaped out of the string literal (the `'`) and added its own logic. The root cause is mixing the **control plane** (SQL syntax) and the **data plane** (user values) in one string.

```mermaid
flowchart LR
    U["Attacker input: ' OR '1'='1"] --> A[App builds SQL string by concatenation]
    A --> Q["SELECT ... WHERE email = '' OR '1'='1'"]
    Q --> P[Database parser: input is now part of the code]
    P --> R[All rows returned]
```
*Figure: concatenation lets input cross from data into code before the database parses the statement.*

### Classic login bypass

```sql
-- query built from: WHERE username = '$u' AND password = '$p'
-- username input:  admin' --
SELECT * FROM users WHERE username = 'admin' --' AND password = '...'
```

`--` starts a comment, so the password check disappears. (This also shows why passwords must never be compared in SQL as plaintext; see [Password Hashing](/chapters/password-hashing).)

## Types of SQL injection

| Type | How the attacker gets data | Example idea |
|------|----------------------------|--------------|
| **In-band, error-based** | The app returns database error messages that contain data or schema info | Force a type-conversion error that embeds a value in the message |
| **In-band, UNION-based** | Append `UNION SELECT` to join extra rows into the legitimate result | `' UNION SELECT username, password FROM users --` |
| **Blind, boolean-based** | The page changes (true or false) depending on a condition the attacker controls | `AND SUBSTRING(secret,1,1)='a'` and watch the response |
| **Blind, time-based** | A conditional delay reveals the answer when the page output never changes | `AND IF(cond, SLEEP(5), 0)` |
| **Out-of-band** | The database makes a DNS or HTTP request carrying the data | Needs specific DB features and network egress |
| **Second-order (stored)** | Malicious input is stored safely, then later used unsafely in another query | Username `x' OR '1'='1` saved with a bound parameter, later concatenated by an admin report |

Blind attacks are slow by hand but trivial to automate (tools like sqlmap), so "the page doesn't show errors" is never a defense. Stacked queries (`; DROP TABLE users`) depend on the driver allowing several statements per call; many Node drivers do not by default, but UNION and blind techniques work regardless.

```mermaid
sequenceDiagram
    autonumber
    participant A as Attacker
    participant W as Web app
    participant D as Database
    A->>W: GET /search?q=x' UNION SELECT username,password FROM users--
    W->>D: SELECT name FROM products WHERE name LIKE '%x' UNION SELECT username,password FROM users--%'
    D-->>W: product rows + every credential row
    W-->>A: HTML page listing usernames and password hashes
    Note over A: Offline cracking begins. See password hashing.
```
*Figure: a UNION-based extraction turns a search box into a data export.*

## The fix: parameterized queries

With a prepared statement, the query text contains placeholders and the values are sent separately. The database parses the statement into a plan **before** it sees any value, so the value can only ever be a literal.

```mermaid
flowchart LR
    subgraph Unsafe
      S1["SQL text + value merged in app"] --> PA1[DB parses everything as SQL]
    end
    subgraph Safe
      S2["SQL text with $1 placeholder"] --> PA2[DB parses structure]
      V2["Values sent separately"] --> B2[Bound as data into the parsed plan]
      PA2 --> B2
    end
```
*Figure: the parameterized path keeps structure and values apart end to end.*

### node-postgres (`pg`)

```js
const { rows } = await pool.query(
  'SELECT id, name FROM users WHERE email = $1',
  [req.query.email] // any text, including quotes, is just a string value
);
```

### mysql2

```js
const [rows] = await pool.execute(
  'SELECT id, name FROM users WHERE email = ? AND status = ?',
  [email, 'active']
);
```

`pool.execute` uses real server-side prepared statements; `pool.query` with `?` placeholders escapes on the client, which is generally safe but is not the same mechanism. Be consistent.

### Query builders and ORMs

```js
// Knex: values are bound, never concatenated
const users = await knex('users').where({ email }).select('id', 'name');

// Prisma: tagged template: interpolations become bound parameters
const users = await prisma.$queryRaw`SELECT id, name FROM users WHERE email = ${email}`;

// Sequelize with replacements / bind
await sequelize.query('SELECT * FROM users WHERE email = :email', {
  replacements: { email },
  type: QueryTypes.SELECT,
});
```

Know the escape hatches that bring the bug back: Prisma's `$queryRawUnsafe(string)`, Sequelize `query()` with a template literal, Knex `whereRaw(\`email = '${email}'\`)`, TypeORM `createQueryBuilder().where(\`name = '${name}'\`)`. An ORM only protects values that pass through its parameter mechanism.

### Things parameters cannot do

Placeholders bind **values** only. These need other handling:

```js
// Dynamic sort column and direction: allow-list, never interpolate raw input
const SORTABLE = { name: 'name', created: 'created_at', price: 'price' };
const col = SORTABLE[req.query.sort] ?? 'created_at';
const dir = req.query.dir === 'desc' ? 'DESC' : 'ASC';
const { rows } = await pool.query(
  `SELECT id, name FROM products WHERE category = $1 ORDER BY ${col} ${dir} LIMIT $2`,
  [category, limit]
);
```

- **Identifiers** (table, column names): map user choices to a fixed set of known identifiers, or quote with the driver's helper (`pg-format`'s `%I`, `mysql.escapeId`, Knex `??`). An allow-list is better.
- **`LIKE` patterns**: bind the whole pattern as a parameter (`'%' + term + '%'`); remember `%` and `_` inside the term are still wildcards, so escape them if that matters.
- **`IN (...)` lists**: generate the right number of placeholders (`$1,$2,$3`) or use `= ANY($1)` with an array in PostgreSQL.
- **`LIMIT`/`OFFSET`**: bind them, after parsing and bounding them to integers.

```js
// IN list with Postgres
await pool.query('SELECT * FROM users WHERE id = ANY($1::int[])', [ids]);
```

### Stored procedures

Procedures are safe only if they use parameters internally. A procedure that builds dynamic SQL with `EXEC('...' + @input)` is just as injectable, and "we use stored procedures" is not a defense by itself.

## Defense in depth

Parameterization is the primary control. Add layers so that a mistake does not become a breach:

1. **Least privilege.** The app's database user should have only the `SELECT/INSERT/UPDATE/DELETE` it needs on specific tables. No `DROP`, no `CREATE`, no superuser, no file or command-execution privileges (`xp_cmdshell`, `COPY ... PROGRAM`, `LOAD_FILE`). Use separate accounts for migrations and for the running app, and a read-only user for reporting. Consider row-level security in PostgreSQL for multi-tenant data (see [RBAC](/chapters/rbac)).
2. **Input validation.** Check type, length, format and range (is `id` an integer? is `status` one of three values?). Validation reduces attack surface and catches bugs, but it is not a substitute for parameters: names like `O'Brien` must remain valid input. See [Request Validation & Error Handling](/chapters/request-validation-error-handling).
3. **Safe errors.** Log the full database error server-side; return a generic message and request ID to clients, so error-based extraction fails.
4. **Do not rely on blacklists** ("remove `'`, `--`, `UNION`"). Attackers bypass them with encodings, comments, case changes and different quoting.
5. **WAF and monitoring.** A web application firewall or RASP can block commodity payloads and alert, but is a speed bump; determined attackers evade signature rules.
6. **Secrets and credentials.** Keep DB credentials out of code and rotate them ([Secrets Management](/chapters/secrets-management)). A successful injection plus transparent [encryption at rest](/chapters/encryption-at-rest) still returns plaintext, so protect the most sensitive columns separately.
7. **Testing.** Static analysis (Semgrep, CodeQL, ESLint security plugins) to flag string-built queries; dynamic scanning (OWASP ZAP, sqlmap in a test environment); and unit tests that submit payloads such as `' OR 1=1 --` and expect the query to return nothing.

### A simple automated check

```js
// Test idea: hostile input must be treated as a literal
test('email lookup is not injectable', async () => {
  const rows = await findUserByEmail("' OR '1'='1");
  assert.deepEqual(rows, []);
});
```

## Beyond relational databases

Injection is a class of bugs, not a SQL-only bug: wherever input becomes part of an interpreted command, the same pattern appears. **NoSQL injection** in MongoDB happens when request bodies reach the query as objects: `{ "email": "a", "password": { "$ne": null } }` bypasses a password check if you pass `req.body` straight into `find()`. Defend by validating that fields are strings (schema validation), and using `$eq` or sanitizer middleware. Likewise **OS command injection** (`exec('ping ' + host)`; use `execFile` with an argument array), **LDAP**, **GraphQL** and **template injection**. The shared remedy: keep data separate from code, and validate at the boundary ([GraphQL](/chapters/graphql) APIs also need depth limits and input validation).

## Real-world examples

- **Heartland Payment Systems (2008)**: SQL injection on a web form was the entry point of an intrusion that exposed around 130 million card numbers, one of the largest card breaches at the time.
- **TalkTalk (2015)**: a UK telecom's website was breached through SQL injection in legacy pages; data of about 157,000 customers was taken and the company was fined £400,000 by the regulator.
- **Sony Pictures (2011)** and **LinkedIn-era credential leaks**: injection and weakly hashed passwords have repeatedly combined, which is why hashing strength ([Password Hashing](/chapters/password-hashing)) matters even in an "injection" story.
- **MOVEit Transfer (2023)**: a SQL injection zero-day in a widely deployed file-transfer product was exploited at large scale (by the Cl0p group), affecting hundreds of organizations and tens of millions of people.
- **Bobby Tables** (xkcd 327) is the classic illustration: a student name that ends the statement and drops the `Students` table. Funny, and exactly the stacked-query pattern.

## Trade-offs

| Approach | Pros | Cons | Verdict |
|----------|------|------|---------|
| Parameterized queries | Eliminates the bug class for values; fast (plan reuse) | Doesn't cover identifiers; needs discipline in raw code | Always, the default |
| ORM / query builder | Safe defaults, less raw SQL | Raw escape hatches; N+1 and other costs ([N+1 problem](/chapters/n-plus-one-query-problem)) | Good default, review every raw call |
| Escaping functions | Works when parameters are impossible | Encoding and context quirks, easy to forget | Last resort, with driver-provided helpers only |
| Allow-lists for identifiers | Fully deterministic | Must be maintained | Use for sort, filter and column names |
| Input validation / blacklist | Catches junk, reduces surface | Blacklists are bypassable and break valid input | Validate, but never rely on it alone |
| Stored procedures | Can limit app privileges to `EXECUTE` | Injectable if they build dynamic SQL | Only with parameters inside |
| WAF | Quick virtual patch, visibility | False positives and negatives | Safety net, not the fix |
| Least-privilege DB user | Limits blast radius | Needs separate roles and migration accounts | Always |

Performance note: prepared statements parse once and reuse the plan, which can reduce CPU for repeated queries. In PostgreSQL, behind a transaction-mode pooler such as PgBouncer, protocol-level prepared statements historically needed care; check your pooler's support ([Connection Pooling](/chapters/connection-pooling)). Parameterization remains the right choice either way.

## Common pitfalls

1. **Template literals in `query()`**: `` `... WHERE id = ${id}` `` looks modern and is injectable.
2. **Trusting numeric-looking values.** `req.query.id` is a string; `"1 OR 1=1"` concatenated into `WHERE id = ${id}` has no quotes to escape, so quote-stripping defenses do not help. Parse with `Number()`/`parseInt` and bind it.
3. **Sanitizing instead of parameterizing**, such as replacing `'` with `''` while ignoring backslashes, encodings or other contexts.
4. **Dynamic `ORDER BY`, table and column names** from user input.
5. **Second-order injection**: trusting data because it came from your own database.
6. **Raw escape hatches in ORMs** (`$queryRawUnsafe`, `whereRaw` with interpolation).
7. **Admin and internal tools** assumed safe, because "only staff use it". Credentials get stolen.
8. **Detailed SQL errors** returned to the client.
9. **Over-privileged DB accounts**, so an injection becomes `DROP TABLE` or file access.
10. **Passing `req.body` objects straight into Mongo filters.**
11. **Logging or "fixing" with regex WAF rules** and then skipping the code fix.
12. **Parameter count mismatches handled by string building**, such as building `IN (...)` lists by joining raw values.

## Interview questions

### Q: What is SQL injection and why does it work?

It is an attack where user input changes the structure of a SQL statement. It works because the application builds the statement by concatenating strings, so the database cannot distinguish developer-written SQL from attacker-supplied text. Input like `' OR '1'='1` closes a string literal and adds new logic. The cure is to keep code and data separate.

### Q: How do prepared statements prevent it?

The statement text with placeholders is sent to the database and parsed into an execution plan first. The values are then bound separately as typed data, so even if a value contains quotes or SQL keywords, it can never be reinterpreted as syntax. The structure is fixed before any untrusted data arrives.

### Q: Parameters don't work for column names or `ORDER BY`. How do you handle a user-selectable sort column?

Map the user's choice through a hard-coded allow-list (an object from public name to real column) and fall back to a default. Validate the direction to be exactly `ASC` or `DESC`. Never interpolate the raw request value, and do not rely on escaping.

### Q: Is escaping input an acceptable alternative?

It can be correct when done by the driver's own function in the right context, but it is fragile: different quoting rules, character sets, numeric contexts without quotes, and forgotten call sites. Parameterization removes the class of error, so use escaping only for the cases parameters cannot handle (identifiers), preferably with allow-lists.

### Q: What is blind SQL injection?

The application does not return query results or errors, but the attacker infers data from behavior: boolean (the page differs for true or false conditions) or time-based (conditional delay). By asking one yes-or-no question per request, tools can extract full tables automatically. Hiding errors does not stop it, only the fix does.

### Q: We use an ORM. Are we safe?

Mostly, for the queries that go through the ORM's parameter binding. The risk returns in raw queries built with string interpolation, in dynamic identifiers, and in features like `whereRaw` or `$queryRawUnsafe`. I would grep for raw-query APIs in review, ban unsafe variants by lint rule, and use tagged-template or bind-parameter forms.

### Q: Describe second-order SQL injection.

The payload is stored first (safely, via a parameterized insert), then a different code path later reads it and concatenates it into SQL. The injection fires on use, not on input, so input-time sanitization misses it. The remedy is to treat every value as untrusted at every query, regardless of origin.

### Q: Your service was found vulnerable. How do you respond?

Contain: patch or disable the endpoint, rotate database credentials, review logs for exploitation (unusual UNIONs, long-running or error-heavy queries, large reads). Fix the root cause with parameterization and add a regression test. Reduce DB privileges, assess what data was exposed and notify as required, and scan the rest of the code for the same pattern. If passwords were exposed, rely on strong hashing and force resets as needed.

### Q: How does least privilege help if injection is already possible?

It limits what the attacker can do with the query. A user with only DML rights on certain tables cannot drop schema, read other schemas, call administrative functions or read files. Combined with row-level security and separate read-only accounts, a bug leaks a slice of data rather than the whole database.

## Further reading

- OWASP, "SQL Injection Prevention Cheat Sheet" and "Query Parameterization Cheat Sheet".
- OWASP Top 10, A03: Injection; OWASP Web Security Testing Guide, "Testing for SQL Injection".
- PortSwigger Web Security Academy, "SQL injection" labs (hands-on, free).
- node-postgres docs, "Queries" (parameterized queries); mysql2 docs on prepared statements.
- Use The Index, Luke, "Bind parameters" (performance and security).

## Hands-on practice

You will attack your own deliberately vulnerable login endpoint against a local Postgres, exploit it with a classic payload, then fix it with parameterized queries and confirm the attack fails.

### Setup

Node.js 24, Docker, and the `pg` package.

```bash
docker run -d --name pg -e POSTGRES_PASSWORD=pw -p 5432:5432 postgres:17
mkdir sqli-lab && cd sqli-lab && npm init -y && npm i pg
docker exec -i pg psql -U postgres -c "CREATE TABLE users(id serial primary key, name text, password text); INSERT INTO users(name,password) VALUES ('alice','s3cret'),('bob','hunter2');"
```

### Steps

1. Write `vuln.js` with `node:http` and `pg`. Implement `GET /login?name=&password=` that builds the SQL by string concatenation: `` `SELECT * FROM users WHERE name='${name}' AND password='${password}'` ``.
2. Confirm normal behavior: a correct login returns the user and a wrong one returns nothing.
3. Exploit it with curl, URL-encoding the payload `' OR '1'='1' --` in `name`:

```bash
curl -G 'localhost:3000/login' --data-urlencode "name=alice' --" --data-urlencode 'password=x'
```
4. Try a UNION payload to dump the whole `users` table in the response.
5. Copy to `safe.js` and rewrite with `client.query('SELECT * FROM users WHERE name = $1 AND password = $2', [name, password])`.
6. Replay every payload against `safe.js` and confirm none returns rows.
7. Add a `GET /users?sort=` endpoint to `safe.js` and handle the column name with an allow list, since identifiers cannot be parameterized.

### Done when

- [ ] The vulnerable endpoint logs in as alice without her password.
- [ ] The UNION payload returns data from the table through your own endpoint.
- [ ] The same payloads against `safe.js` return no rows.
- [ ] `sort=name; DROP TABLE users` is rejected by the allow list.

### Stretch

- Connect as a restricted Postgres role with only `SELECT` on `users` and show the damage a successful injection can do is reduced.
- Log the queries and spot the attack in the logs.
