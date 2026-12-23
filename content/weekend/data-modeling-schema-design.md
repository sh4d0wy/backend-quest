---
question: "A seat is identified by a show and a seat label, a booking holds several seats, and a customer may be a person or a partner API key. How do you model this in tables? Which rules should the database enforce and which the application? What would you change if events could be recurring or one venue had several halls, and how would you ship that change with no downtime?"
---

You will move the platform's storage from memory to PostgreSQL, behind the repositories you already have. Read [Data Modeling & Schema Design](/chapters/data-modeling-schema-design) first. From this task on, the project needs Docker and one npm package, `pg`.

### Run Postgres

One container, one port that does not clash with a Postgres you may already run on `5432`. The wal setting is not needed yet. A later task uses it, and it costs nothing now:

```bash
docker network create ticketing-net
docker run -d --name ticketing-pg --network ticketing-net -p 5440:5432 -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=ticketing postgres:17 -c wal_level=logical
until docker exec ticketing-pg pg_isready -h localhost -U postgres -d ticketing -q; do sleep 1; done
npm i pg
```

The container stays stopped after a reboot or `docker stop`, and pasting the block again fails (the network and the name exist). To bring it back, start it and wait for it. To throw it all away, remove the container and the network (this deletes the data):

```bash
docker start ticketing-pg
until docker exec ticketing-pg pg_isready -h localhost -U postgres -d ticketing -q; do sleep 1; done
```

```sh
docker rm -f -v ticketing-pg; docker network rm ticketing-net
```

The app connects with `DATABASE_URL` (default `postgres://postgres:pw@localhost:5440/ticketing`). Two helpers for your shell. `sql` runs one statement inside the container and prints plain rows. `newshow` creates an event with one show on `$VENUE` and prints the show id. Later tasks use both:

```bash
sql() { docker exec -i ticketing-pg psql -U postgres -d ticketing -X -A -t -c "$1"; }
newshow() { local EV; EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Check event","category":"concert"}' | field id); ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id; }
```

In the terminal where you start the server, set these once. `RESET_DB=1` is explained below. The rest raise the rate limits so that checks that send many requests do not get `429` (unset them to test rate limiting again): `export SEED_PASSWORD=local-only-pw-1 PAYMENT_WEBHOOK_SECRET=local-only-webhook-secret RATE_BURST=1000 RATE_REFILL=1000 BOOKING_BURST=1000 BOOKING_REFILL=1000 RESET_DB=1`.

### What to build

**The schema.** Write `db/schema.sql`. It starts with `DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;`, so applying it again always gives an empty, correct database. There are no migrations yet. When the schema changes, you edit this file and reset. A later task explains why that stops working. Use these table and column names, because fixtures in later tasks use them:

| Table | Columns (add what your own fields need, such as the encrypted phone) |
|-------|-------------------|
| `users` | `id`, `email`, `role`, `password_hash` (can be null), `identity` (JSON, can be null) |
| `venues` | `id`, `name`, `city`, `rows`, `seats_per_row` |
| `events` | `id`, `owner_id`, `title`, `category`, `description`, `created_at` |
| `shows` | `id`, `event_id`, `venue_id`, `starts_at`, `price_cents`, `version` |
| `seats` | `show_id`, `id`, `status` |
| `bookings` | `id`, `user_id`, `show_id`, `seat_ids` (a text array for now), `status`, `total_cents`, `created_at`, `updated_at` |

Let the database refuse bad data: a primary key on every table (for `seats` it is `(show_id, id)`, so `A1` can exist in every show), foreign keys where the target is a table, `NOT NULL` on everything that is required, `UNIQUE` on the user's email, and `CHECK` for the roles, the categories, the three seat statuses, the three booking statuses, `rows` and `seats_per_row` above 0, and money (`price_cents` and `total_cents` are integers, never below 0). Times are `timestamptz`. Give `shows.version` the default `0` and `seats.status` the default `'available'`: the checks below insert rows without them, and a missing value would fail with a not-null error instead of the one they look for.

`bookings.user_id` cannot have a foreign key to `users`: a booking made with an API key belongs to `key:<id>`, and keys are not users. Write in your notes file what this costs you and one other way to model it.

**The repositories.** Move `venues`, `events`, `shows`, `seats`, `bookings` and `users` to Postgres with the same async methods. Services and routes do not change. Everything else stays in memory behind its repository for now: idempotency keys, processed webhook ids, refresh tokens and API keys, and the change log, the sales history and the seed of the report copy. Use one `pg` `Pool`. Declare the column as `title text COLLATE "C"` in `db/schema.sql`, so the order is the same as before and the cursor comparison (`(title, id) > (...)`) uses the same order as `ORDER BY`. A `COLLATE` only in the `ORDER BY` makes the walk skip rows. The seed runs through the repositories.

**What changes about "a freshly started server".** Data now survives a restart. Starting `node src/app.js` connects to what is there. If the schema is missing it prints a message and exits. `RESET_DB=1 node src/app.js` applies `db/schema.sql`, runs the seed and then listens. From now on every check that says "freshly started server" means a start with `RESET_DB=1`, and an option like `SEED_EVENTS=120` only has an effect on such a start. The things that stay in memory are still lost at a restart, so after a normal restart your bookings exist but your API keys do not. To keep the earlier checks working, add `RESET_DB=1` to the `export` line above: then every start in an earlier check, including each "restart" and each `node src/app.js` in a command, starts empty as it did before. The survival check below is the only one that starts without it.

**Two earlier tasks need a small change.**

- The change log of long polling is in memory but the show's `version` is not. After a restart a show can be at version 5 with an empty log. A `since` below the show's version, with a change after it missing from the log, must answer `410` (it did not matter before).
- The GraphQL batching check counts the repository calls that load venues. With a database, the 20 events load their shows at different moments, and the batching you wrote for memory can send several `getByIds` calls instead of one. That check may fail until the N+1 task. Write down what you see.

### Done when

Start the server with `node src/app.js` (with `RESET_DB=1` exported as above), then run `setup`, and run the checks in order.

- [ ] The six tables exist and the seed made its users. Expected: `6`, `5`:

  ```bash
  sql "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('users','venues','events','shows','seats','bookings')"
  sql "SELECT count(*) FROM users WHERE id IN ('alice','bob','olga','oscar','admin')"
  ```
- [ ] A seat label exists in every show, and a show has one seat for each seat of its venue. Expected: `t`, `t`:

  ```bash
  sql "SELECT count(DISTINCT show_id) > 1 FROM seats WHERE id='A1'"
  sql "SELECT (SELECT count(*) FROM seats WHERE show_id='$SHOW') = (SELECT v.rows * v.seats_per_row FROM venues v JOIN shows s ON s.venue_id = v.id WHERE s.id='$SHOW')"
  ```
- [ ] The database itself rejects bad data, even when the app is bypassed. Each statement fails with the named kind of error. Expected: `violates check constraint`, `violates foreign key constraint`, `violates not-null constraint`, `violates unique constraint`, `violates unique constraint`:

  ```bash
  sql "UPDATE shows SET price_cents = -1 WHERE id='$SHOW'" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO shows (id,event_id,venue_id,starts_at,price_cents) VALUES ('zz','nope','nope','2026-12-30',100)" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO events (id,owner_id,title,category,created_at) VALUES ('zz','alice',NULL,'movie',now())" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO users (id,email,role) VALUES ('zz','alice@example.com','customer')" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO seats (show_id,id) VALUES ('$SHOW','A1')" 2>&1 | grep -o 'violates [a-z -]* constraint'
  ```
- [ ] A booking and its held seat survive a restart without `RESET_DB`, and the long poll answers `410` for a `since` whose changes are gone. Make a booking, stop the server and start it with `RESET_DB= node src/app.js`, then run `setup` again. Expected: `held`, `200`, `410`:

  ```bash
  BOOKING=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  ```

  Restart with `RESET_DB= node src/app.js` (empty value, so nothing is reset), then:

  ```bash
  setup
  curl -s localhost:3000/v1/shows/$SHOW/seats | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(s=>s.id==='A1').status"
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$BOOKING
  curl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/shows/$SHOW/changes?since=0&timeout=1"
  ```
- [ ] The checks of the earlier tasks pass again when you start the server with `RESET_DB=1`, except the GraphQL batching check, which is allowed to fail until the N+1 task.
