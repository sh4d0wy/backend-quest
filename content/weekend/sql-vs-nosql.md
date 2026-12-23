---
question: "The platform sells seats, stores payments, keeps login sessions, counts rate limits, shows a searchable event catalogue and feeds a sales dashboard. Which data goes in which kind of store, and why? Where do you need multi-row transactions, where would you accept stale reads, and what would make you add a second database later?"
---

You will decide which kind of store fits each part of the platform, and then measure the difference on one small dataset. There is still no database in the project, and this task does not add one. The experiment is a separate script that does not touch the app. Read [SQL vs NoSQL](/chapters/sql-vs-nosql) first.

### What to build

**1. A decision table.** Write `docs/storage-decision.md`. It is a table with one row for each of these six kinds of data, in this order, and the first column uses exactly these words: `catalogue` (events, venues, shows), `seats` (seat status and holds), `bookings`, `payments`, `sessions` (tokens, rate limit counters) and `sales` (the organizer dashboard). For each row write the store family you would use (relational, document, key-value, wide-column, search, time-series), the one access pattern that decides it, and what you give up. You can write "relational" for every row if you can defend it. Do not pick a product because it is popular.

**2. An experiment.** `src/experiments/models.js` builds the same generated data in two shapes and counts the work for four operations. Each shape is a small in-memory class of your own (a `Map` of records is enough). It has `get(id)`, `find(field, value)` (the field is always indexed) and `put(record)`. A store counts one **read** for every record `get` or `find` returns, and one **write** for every `put`.

The data (generate it, do not read it from the app):

- 3 events `e0` to `e2`, each with a `title`.
- 12 shows `s0` to `s11`. Show `sN` belongs to event `eK` with `K = N mod 3`. A show has 4 rows (`A` to `D`) of 5 seats, so 20 seats, all `held`.
- 40 bookings `b0` to `b39`. Booking `bN` is for show `sN mod 12`, belongs to user `user<N mod 5>`, holds the two seats `<row>1` and `<row>2` where the row is `A` for N below 12, `B` below 24, `C` below 36 and `D` after that. Its status is `pending`.

The two shapes:

- **Document shape.** Three collections: `events`, `shows` and `bookings`. A show document **contains its 20 seats**. A booking document **contains the title of its event** and the event id.
- **Table shape.** Four collections of flat records: `events`, `shows`, `seats` (one record for each seat, 240 in all) and `bookings` (each booking holds the `showId` and nothing else about the event: no event id and no title, so a booking reaches its event through its show).

The four operations. Reset the counters before each one:

- `seatMap`: read the seat map of show `s0`. The table shape reads only the seat records, not the show record.
- `userBookings`: list the bookings of `user0`, each with the title of its event.
- `renameEvent`: rename event `e0`, and keep every copy of the title correct.
- `confirmCrash`: confirm booking `b0` (the booking becomes `confirmed` and its two seats become `booked`), but make the code throw after its first write. Then check the rule "a confirmed booking has booked seats" and report `consistent` or `inconsistent`. The document shape has no multi-record transaction, so it writes the booking, then the show. The table shape runs both writes in a transaction that you build yourself by restoring a copy of the data when the function throws.

`node src/experiments/models.js` prints one line of JSON with the results. `node src/experiments/models.js --counts` prints how many shows, seats and bookings it generated. Write 5 lines in your notes file on what the numbers say. Which shape is better is not the point. The point is which operations each shape makes cheap, and what that costs elsewhere.

### Done when

- [ ] The generated data has the right size. Expected: `{"shows":12,"seats":240,"bookings":40}`:

  ```bash
  node src/experiments/models.js --counts
  ```
- [ ] The experiment prints the work for each operation. Expected: `{"seatMapReads":{"doc":1,"table":20},"userBookingsReads":{"doc":8,"table":24},"renameEventWrites":{"doc":15,"table":1},"confirmCrash":{"doc":"inconsistent","table":"consistent"}}`:

  ```bash
  node src/experiments/models.js
  ```
- [ ] Running it twice gives the same line (no randomness, no leftover counters). Expected: `1`:

  ```bash
  [ "$(node src/experiments/models.js)" = "$(node src/experiments/models.js)" ] && echo 1
  ```
- [ ] The decision table has a row for each of the six kinds. Expected: `catalogue ok`, `seats ok`, `bookings ok`, `payments ok`, `sessions ok`, `sales ok`:

  ```bash
  for K in catalogue seats bookings payments sessions sales; do grep -qi "^|[^a-z]*$K" docs/storage-decision.md && echo "$K ok" || echo "$K MISSING"; done
  ```
