---
question: "Confirming a booking changes the booking, its seats and the available count, and the server can die between any two of these writes. What do you guarantee, how, and what does the customer see if the process is killed after the first write? Which of these guarantees does the database give you for free and which does your code have to ask for?"
---

You will make the three booking operations atomic and prove it by crashing them in the middle. Read [ACID & Transactions](/chapters/acid-transactions) first.

### What to build

Creating, confirming and cancelling a booking each change more than one thing: the seats (and the available count and the history that earlier tasks keep in step with them), and the booking itself. Today they are separate statements on separate connections, so a crash between them leaves a booking that says one thing and seats that say another.

**1. A unit of work.** Give the repositories a way to run several calls on one connection in one transaction (for example `repos.transaction(async (tx) => { ... })`, where `tx` has the same repositories bound to that connection). Commit when the function returns, roll back when it throws, and always give the connection back. Create, confirm and cancel each do all their writes inside one unit of work. Things that are not data (the events on the bus, the response) happen after the commit, never inside.

**2. A way to crash on purpose.** The setting `CRASH_AFTER_FIRST_WRITE=1` makes create, confirm and cancel throw an error after their first write and before their second one, in the same unit of work. The client gets `500`, as for any unexpected error. Nothing else changes.

Earlier checks do not change, and the seat conflict (`409`) still changes nothing.

### Done when

Run the checks in order, after `setup`, on a freshly started server (`RESET_DB=1`). They use `$SHOW` from `setup` and `newshow` from an earlier task.

- [ ] Without the crash setting, a booking is created and confirmed. Its seats become `booked`. Expected: `confirmed`, `booked`:

  ```bash
  S=$(newshow)
  B1=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  acurl -s -X PATCH localhost:3000/v1/bookings/$B1 -H 'content-type: application/json' -d '{"status":"confirmed"}' | field status
  sql "SELECT status FROM seats WHERE show_id='$S' AND id='A1'"
  B2=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"B1\",\"B2\"]}" | field id)
  ```
- [ ] A crash in the middle of a confirm changes nothing: the booking is still `pending`, its seats are still `held`, the count is unchanged and the history has no `booked` row for them. Restart the server with `RESET_DB= CRASH_AFTER_FIRST_WRITE=1 node src/app.js` (the empty `RESET_DB` keeps the data), then run `setup` again. Expected: `500`, `pending`, `held`, `16`, `0`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$B2 -H 'content-type: application/json' -d '{"status":"confirmed"}'
  acurl -s localhost:3000/v1/bookings/$B2 | field status
  sql "SELECT status FROM seats WHERE show_id='$S' AND id='B1'"
  curl -s localhost:3000/v1/shows/$S | field availableSeats
  sql "SELECT count(*) FROM seat_events WHERE show_id='$S' AND seat_id='B1' AND status='booked'"
  ```
- [ ] A crash in the middle of a cancel changes nothing either. Expected: `500`, `pending`, `held`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code}\n' -X DELETE localhost:3000/v1/bookings/$B2
  acurl -s localhost:3000/v1/bookings/$B2 | field status
  sql "SELECT status FROM seats WHERE show_id='$S' AND id='B2'"
  ```
- [ ] A crash in the middle of a create leaves no booking and no held seat. Expected: `500`, `available`, `0`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$S\",\"seatIds\":[\"C1\"]}"
  sql "SELECT status FROM seats WHERE show_id='$S' AND id='C1'"
  sql "SELECT count(*) FROM booking_seats WHERE show_id='$S' AND seat_id='C1'"
  ```
- [ ] The rule "a confirmed booking has booked seats, a pending one has held seats" holds for every booking in the database, after all these crashes. Expected: `0`:

  ```bash
  sql "SELECT count(*) FROM bookings b JOIN booking_seats bs ON bs.booking_id=b.id JOIN seats s ON s.show_id=bs.show_id AND s.id=bs.seat_id WHERE (b.status='confirmed' AND s.status<>'booked') OR (b.status='pending' AND s.status<>'held')"
  ```
