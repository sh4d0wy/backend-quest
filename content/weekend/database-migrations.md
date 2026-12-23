---
question: "You must add a NOT NULL column with an index to the events table on a busy database, with three app servers rolling out one at a time and no downtime. In which order do the migration and the code ship, which statements take which locks, what do you do about the index and the lock queue, and how do you know the migration is safe before you run it in production?"
---

You will replace `db/schema.sql` by migrations and ship one change the safe way, in small steps (expand, backfill, constrain, index), with a runner that is careful about locks. Read [Database Migrations](/chapters/database-migrations) first.

### What to build

**1. A migration runner.** `node src/migrate.js` applies the files `db/migrations/NNN_name.sql` that are not applied yet, in the order of their number, and prints `<n> applied` (`0 applied` when there is nothing to do). Set `DATABASE_URL`, `MIGRATIONS_DIR` (default `db/migrations`) and `MIGRATION_LOCK_TIMEOUT_MS` (default `2000`) to change where it works. The rules:

- A table `schema_migrations` records `version`, `name`, `checksum` (of the file) and `applied_at` of every applied file.
- Each file runs in its own transaction together with its row in `schema_migrations`: if any statement fails, nothing of that file stays and it is not recorded. The runner stops and exits with status `1`, and the message names the file.
- A file whose first line is `-- no-transaction` runs without a transaction (one statement in it), for the statements that cannot run in one, such as `CREATE INDEX CONCURRENTLY`.
- An applied file that was changed afterwards stops the runner with a message that says `checksum` and exit status `1`. Applied migrations are never edited.
- Before each file the runner sets `lock_timeout` to `MIGRATION_LOCK_TIMEOUT_MS`, so that a migration that cannot get its lock fails fast instead of queueing behind a long query and blocking everything behind it. The message says `lock timeout`. The setting does not leak into the connections the server uses.
- Two runners at the same time (two servers starting together) never run the same file twice: one waits for the other.

**2. From `schema.sql` to migrations.** `db/migrations/001_baseline.sql` is the schema you have now (move `db/schema.sql` there, without its `DROP SCHEMA` lines, and delete `db/schema.sql`). `RESET_DB=1` now drops the schema, runs all migrations and then the seed. A start without `RESET_DB` refuses to run when a migration is pending, and says which command to run.

**3. One real change in five files.** Events get a `status` (`draft`, `published` or `cancelled`), required, which the API shows. New events are `published`.

- `002_event_status_add.sql`: add the column as nullable (no default, no table rewrite).
- `003_event_status_backfill.sql`: give every existing event `published`.
- `004_event_status_check.sql`: only the `CHECK` (named `events_status_check`), added as `NOT VALID`. It must also prove the column is not null (`status IS NOT NULL AND status IN (...)`), because a check that lets NULL through cannot replace the scan of `SET NOT NULL`. The runner puts a file in one transaction, so the lock this statement takes is held until the end of the file: keep the file to this one statement.
- `005_event_status_validate.sql`: `VALIDATE CONSTRAINT events_status_check`, then `SET NOT NULL`. `VALIDATE` scans the table with a lock that lets reads and writes continue; after it, `SET NOT NULL` finds the proof in the constraint and does not scan.
- `006_event_status_index.sql`: `-- no-transaction`, then `CREATE INDEX CONCURRENTLY events_status_idx ON events (status)`.

The code that creates events sets `status`. Write in your notes file in which order the migration files and the code would ship to production, so that the old code and the new code both work against every intermediate state, and what each of the five files locks and for how long.

Earlier checks do not change, except that `RESET_DB=1` builds the database from the migrations.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`). The later checks use a scratch database `migtest`, so that they cannot hurt your data. The helper `mig` runs the runner against it and against a folder of test migrations, and `msql` runs a statement in it:

```bash
sql "DROP DATABASE IF EXISTS migtest"; sql "CREATE DATABASE migtest"
T=$(mktemp -d)
mig() { DATABASE_URL=postgres://postgres:pw@localhost:5440/migtest MIGRATIONS_DIR=$T node src/migrate.js "$@"; }
msql() { docker exec -i ticketing-pg psql -U postgres -d migtest -X -A -t -c "$1"; }
```

- [ ] The server built the database from six migrations, and the runner finds nothing to do. Expected: `6 6`, `0 applied`:

  ```bash
  sql "SELECT count(*)||' '||max(version) FROM schema_migrations"
  node src/migrate.js
  ```
- [ ] The status change is complete: the column is required, the check is validated, the index is valid, and a new event is `published`. Expected: `NO`, `t`, `t`, `published`:

  ```bash
  sql "SELECT is_nullable FROM information_schema.columns WHERE table_name='events' AND column_name='status'"
  sql "SELECT convalidated FROM pg_constraint WHERE conname='events_status_check'"
  sql "SELECT indisvalid FROM pg_index WHERE indexrelid='events_status_idx'::regclass"
  ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Status","category":"movie"}' | field status
  ```
- [ ] A file that fails leaves nothing behind, the runner names it and exits with `1`, and the first file stays applied. After the file is fixed it applies, and editing an applied file is refused. Expected: `exit 1`, `1`, `a||1`, `1 applied`, `exit 1`, `checksum`:

  ```bash
  printf 'CREATE TABLE a (x int);\n' > $T/001_a.sql
  printf 'CREATE TABLE b (x int);\nSELECT 1/0;\n' > $T/002_b.sql
  mig > out.txt 2>&1; echo "exit $?"
  grep -c 002_b.sql out.txt
  msql "SELECT to_regclass('a'), to_regclass('b'), (SELECT string_agg(version::text, ',') FROM schema_migrations)"
  printf 'CREATE TABLE b (x int);\n' > $T/002_b.sql
  mig
  printf 'CREATE TABLE a (x int, y int);\n' > $T/001_a.sql
  mig > out.txt 2>&1; echo "exit $?"
  grep -o checksum out.txt | head -1
  printf 'CREATE TABLE a (x int);\n' > $T/001_a.sql
  ```
- [ ] Statements that cannot wait or cannot run in a transaction are handled. With the marker the index is built, without it the runner fails and says why. A migration that cannot get its lock fails fast: a second session holds a lock on table `a` for 4 seconds, the migration fails with `lock timeout` and is not recorded, and once the lock is gone it applies. Expected: `1 applied`, `exit 1`, `transaction block`, `exit 1`, `lock timeout`, `1 applied`:

  ```bash
  printf -- '-- no-transaction\nCREATE INDEX CONCURRENTLY a_x ON a (x);\n' > $T/003_idx.sql
  mig
  printf 'CREATE INDEX CONCURRENTLY b_x ON b (x);\n' > $T/004_idx2.sql
  mig > out.txt 2>&1; echo "exit $?"
  grep -o 'transaction block' out.txt | head -1
  rm $T/004_idx2.sql; printf 'ALTER TABLE a ADD COLUMN z int;\n' > $T/005_alter.sql
  (msql "BEGIN; LOCK TABLE a IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(4); COMMIT" >/dev/null &); sleep 1
  MIGRATION_LOCK_TIMEOUT_MS=500 mig > out.txt 2>&1; echo "exit $?"
  grep -o 'lock timeout' out.txt | head -1
  sleep 4
  mig
  ```
- [ ] Two runners that start together apply a slow file once. One of them applies it and the other finds nothing to do. Expected: `0 applied`, `1 applied`:

  ```bash
  printf 'SELECT pg_sleep(2);\n' > $T/006_slow.sql
  { mig & mig & wait; } | sort
  ```
