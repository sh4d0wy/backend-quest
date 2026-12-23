---
question: "A booking holds several seats and the dashboard shows 'seats left' for every show on a sale day with 200,000 viewers. Which tables do you normalize, which number do you copy on purpose, and how do you stop the copy from drifting? What do you do when the copy is wrong in production?"
---

The `seat_ids` column of `bookings` is a list inside one cell, and "seats left" is counted from the seat rows on every request. You will fix the first with normalization and the second with one copy that you keep correct on purpose. Read [Normalization vs Denormalization](/chapters/normalization-vs-denormalization) first.

### What to build

**1. Normalize the seats of a booking.** Add the table `booking_seats` with the columns `booking_id`, `show_id` and `seat_id`, and remove `seat_ids` from `bookings`. Edit `db/schema.sql` (you still reset the database for schema changes). The database must refuse:

- the same seat twice in one booking (primary key `(booking_id, seat_id)`);
- a seat that does not exist in that show (foreign key `(show_id, seat_id)` to `seats`);
- a seat row whose show differs from the show of its booking. The second foreign key is `(booking_id, show_id)` to `bookings`, which needs `UNIQUE (id, show_id)` on `bookings`. This is the only way the database can know that `show_id` is a copy.

The repository builds `seatIds` again from the rows (in seat order, `A1`, `A2`, ..., `B1`), so the API does not change. A booking and its rows are written in one transaction.

**2. One copy, kept on purpose.** Add `shows.available_count`, the number of seats with status `available`, and show it as `availableSeats` on `GET /v1/shows/{id}`. It is set when the seats of a show are created and changed in the same transaction as every seat status change (hold, confirm, cancel), by the same number of seats. A failed hold changes nothing, in the seats and in the count. Add `CHECK (available_count >= 0)`.

**3. A way to find and repair drift.** `node src/scripts/reconcile-counts.js` recomputes the count of every show from its seats, fixes the ones that differ, and prints `fixed <n>`. In your notes file write when you would run it and why a copy needs one.

Earlier checks do not change. Nothing in them reads `seat_ids` from the database.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`). They use `$SHOW` and `newshow` from `setup` and the previous task.

- [ ] The list column is gone and the new table has the three keys. Expected: `0`, `1`, `2` (the list column, the primary keys and the foreign keys of the new table, in that order):

  ```bash
  sql "SELECT count(*) FROM information_schema.columns WHERE table_name='bookings' AND column_name='seat_ids'"
  sql "SELECT count(*) FROM information_schema.table_constraints WHERE table_name='booking_seats' AND constraint_type='PRIMARY KEY'"
  sql "SELECT count(*) FROM information_schema.table_constraints WHERE table_name='booking_seats' AND constraint_type='FOREIGN KEY'"
  ```
- [ ] A booking is stored as one row for each seat and the API still returns the list. Expected: `A1,A2`, `2`:

  ```bash
  BOOKING=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  acurl -s localhost:3000/v1/bookings/$BOOKING | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).seatIds.join()"
  sql "SELECT count(*) FROM booking_seats WHERE booking_id='$BOOKING'"
  ```
- [ ] The database itself refuses a seat of another show, a seat that does not exist and the same seat twice. Expected: `violates foreign key constraint`, `violates foreign key constraint`, `violates unique constraint`:

  ```bash
  OTHER=$(newshow)
  sql "INSERT INTO booking_seats VALUES ('$BOOKING','$OTHER','B1')" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO booking_seats VALUES ('$BOOKING','$SHOW','Z9')" 2>&1 | grep -o 'violates [a-z -]* constraint'
  sql "INSERT INTO booking_seats VALUES ('$BOOKING','$SHOW','A1')" 2>&1 | grep -o 'violates [a-z -]* constraint'
  ```
- [ ] The count follows every change, and a failed booking leaves it alone. On a show with no bookings the count is the number of seats. Book three seats, then try a booking with one taken seat and one free seat (`409`), then cancel. Expected: `20`, `17`, `409`, `17`, `20`:

  ```bash
  S=$(newshow); avail() { curl -s localhost:3000/v1/shows/$S | field availableSeats; }
  avail
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\",\"A2\",\"A3\"]}" | field id); avail
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"B1\",\"A1\"]}"; avail
  acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B; avail
  ```
- [ ] The reconcile script finds drift and fixes it. Expected: `fixed 1`, `20`, `fixed 0`:

  ```bash
  sql "UPDATE shows SET available_count = 0 WHERE id='$S'"
  node src/scripts/reconcile-counts.js
  avail
  node src/scripts/reconcile-counts.js
  ```
