---
question: "The organizer dashboard must show confirmed sales per show within a second, from the same database, without the booking code knowing about the dashboard, and without losing a sale when the dashboard's process is down for an hour. How do you build it with change data capture, what does the consumer have to handle (duplicates, deletes, restarts), and what can go wrong with the replication slot?"
---

You will build the sales numbers of the organizer dashboard from the changes of the `bookings` table that Postgres writes to its log, without a line of code in the booking service. Read [Change Data Capture (CDC)](/chapters/change-data-capture) first. The leader you started in the data modeling task already runs with `wal_level=logical`, which is what this needs.

### What to build

**1. A slot.** A logical replication slot `ticketing_cdc` with the output plugin `test_decoding` (it ships with Postgres and prints one readable line for every change). The server creates it at start if it is missing. A start with `RESET_DB=1` drops it first and creates it again, because the reset database is a new stream.

**2. A copy for the dashboard.** Add the table `cdc_bookings` to `db/schema.sql`: `id` (primary key), `show_id`, `total_cents` and `status`. Only the consumer writes it.

**3. The consumer.** A loop in the server (a separate connection, `application_name` `ticketing-cdc`) that every `CDC_POLL_MS` milliseconds (default `1000`) reads the changes of the slot (`pg_logical_slot_peek_changes`) and applies those of `public.bookings` to `cdc_bookings`: an insert or update sets the row, a delete removes it, other tables are ignored. Moving the slot forward (`pg_logical_slot_get_changes`, up to the last change you applied) comes after the changes are applied, so that a crash in between repeats changes and never loses them. Every apply must therefore be safe to repeat. Mind what a `DELETE` line contains: only the key columns, since the table has the default replica identity.

**4. Two endpoints** (operator login). `GET /internal/sales` returns `{"shows":{"<showId>":{"confirmedCents":N,"confirmed":N}}}` for the bookings with status `confirmed`, computed from `cdc_bookings` only. `GET /internal/cdc` returns `{"slot":"ticketing_cdc","lagBytes":N}`, the distance between the current log position and the slot's `confirmed_flush_lsn`.

In your notes file write what happens to the disk of the leader if the consumer is down for a week and nobody notices, and what you would alert on.

Earlier checks do not change.

### Done when

Run the checks in order, after `setup`, on a freshly started server: `CDC_POLL_MS=100 RESET_DB=1 node src/app.js`. The helper `sales` prints the confirmed cents of the show `$S`, and `settled` waits (up to 10 seconds) for a value and then prints what it sees, so that a broken consumer fails instead of hanging:

```bash
sales() { xcurl -s localhost:3000/internal/sales | node -pe "(JSON.parse(require('fs').readFileSync(0,'utf8')).shows['$S'] || {confirmedCents: 0}).confirmedCents"; }
settled() { for i in $(seq 50); do [ "$(sales)" = "$1" ] && break; sleep 0.2; done; sales; }
S=$(newshow)
```

- [ ] The slot exists with the right plugin. Expected: `logical test_decoding`:

  ```bash
  sql "SELECT slot_type||' '||plugin FROM pg_replication_slots WHERE slot_name='ticketing_cdc'"
  ```
- [ ] Sales appear when a booking is confirmed, through the normal API, and not before. The show costs 100.00, so two seats are 20000 cents. Expected: `0`, `20000`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  settled 0
  acurl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$B -H 'content-type: application/json' -d '{"status":"confirmed"}'
  settled 20000
  ```
- [ ] The numbers come from the log and not from the booking code: changes made directly in SQL show up too, an update (a cancel), an insert and a delete. Expected: `0`, `7000`, `0`:

  ```bash
  sql "UPDATE bookings SET status='cancelled' WHERE id='$B'" >/dev/null
  settled 0
  sql "INSERT INTO bookings (id,user_id,show_id,status,total_cents,created_at,updated_at) VALUES ('cdc-1','u9','$S','confirmed',7000,now(),now())" >/dev/null
  settled 7000
  sql "DELETE FROM bookings WHERE id='cdc-1'" >/dev/null
  settled 0
  ```
- [ ] A sale made while the server is down is not lost. Stop the server, confirm a booking in SQL (the slot keeps the log, so its lag grows), start the server again with `RESET_DB= CDC_POLL_MS=100 node src/app.js` (the empty `RESET_DB` keeps the data and the slot), and run `setup`. Expected: `t`, `7000`:

  ```bash
  sql "INSERT INTO bookings (id,user_id,show_id,status,total_cents,created_at,updated_at) VALUES ('cdc-2','u9','$S','confirmed',7000,now(),now())" >/dev/null
  sql "SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn) > 0 FROM pg_replication_slots WHERE slot_name='ticketing_cdc'"
  settled 7000
  ```
