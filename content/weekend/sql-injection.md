---
question: "A report page takes a search text and a sort column from the URL and runs a SQL query. Show how an attacker turns it into a data leak, and how you fix it. Why do prepared statements work, why can't they protect a column name, and what other layers (least privilege, ORMs, WAF, logging) help?"
---

You will attack your own query, then fix it. The database category comes later, so the platform's data stays in memory. You use one isolated, throw-away SQL database for a report: `node:sqlite` (built into Node.js 24, no package) with `:memory:`. Read [SQL Injection](/chapters/sql-injection) first. Only do this on your own platform.

### What to build

- A report copy: a `booking_facts` table in SQLite with `booking_id`, `event_title`, `status`, `seat_count`, `total_cents`, `customer_email`, `created_at`. Fill it every time a booking is created or changes (an event emitter in your service is enough; your repositories are still the source of truth). Add a second table, `staff_notes(author, note)`, with one row whose note is `CANARY-do-not-leak`. It stands for data in the same database that the report must never show.
- `GET /internal/reports/bookings` (admin only, so it needs `xcurl`). Query parameters: `event` (the title contains this text, ignoring case), `status` (`pending`, `confirmed` or `cancelled`), `sort` (`created`, `total` or `title`) and `order` (`asc` or `desc`). It returns `{ "items": [...] }` with exactly these fields in this order: `bookingId`, `eventTitle`, `status`, `seatCount`, `totalCents`, `customerEmail`.
- Step 1, on purpose: write it the unsafe way first, with the text pasted into the SQL (`WHERE event_title LIKE '%${event}%'`). With `curl -G` and `--data-urlencode` run `event=' OR 1=1 --` and then `event=zzz' UNION SELECT 1,note,'x',0,0,author FROM staff_notes --`, and see the leak. Create an event titled `Rock 'n' Roll Night` and filter with `Rock 'n'`: it breaks the query even without an attacker.
- Step 2, the fix: bind `event` and `status` as parameters (`prepare(...).all(...)`). Sort and order are names, which cannot be parameters, so map them through a fixed list of allowed values. Anything not in the lists is `400`. Keep a note of the unsafe version in your notes file, not in the code.

### Done when

Run these on a freshly started server, after `setup`. Each report call prints the body, then a line with the status.

- [ ] Make an event titled `Rock 'n' Roll Night` with one show and two bookings, one of them confirmed. The report finds both with `event=Rock 'n'`, and only the confirmed one when `status=confirmed` is added. Expected: `2`, `1`:

  ```bash
  EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d "{\"title\":\"Rock 'n' Roll Night\",\"category\":\"concert\"}" | field id)
  NS=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id)
  B1=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$NS\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -X PATCH localhost:3000/v1/bookings/$B1 -H 'content-type: application/json' -d '{"status":"confirmed"}'
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$NS\",\"seatIds\":[\"A2\",\"A3\"]}"
  xcurl -s -G localhost:3000/internal/reports/bookings --data-urlencode "event=Rock 'n'" | grep -o bookingId | wc -l
  xcurl -s -G localhost:3000/internal/reports/bookings --data-urlencode "event=Rock 'n'" --data-urlencode "status=confirmed" | grep -o bookingId | wc -l
  ```
- [ ] The classic payload returns `200` with an empty `items` list. Expected: `200`:

  ```bash
  xcurl -s -G -w '\n%{http_code}\n' localhost:3000/internal/reports/bookings --data-urlencode "event=' OR 1=1 --"
  ```
- [ ] The `UNION` payload returns `200`, an empty `items` list, and no `CANARY` (the count is `0`). Expected: `200`, then `0`:

  ```bash
  xcurl -s -G -w '\n%{http_code}\n' localhost:3000/internal/reports/bookings --data-urlencode "event=zzz' UNION SELECT 1,note,'x',0,0,author FROM staff_notes --"
  xcurl -s -G localhost:3000/internal/reports/bookings --data-urlencode "event=zzz' UNION SELECT 1,note,'x',0,0,author FROM staff_notes --" | grep -c CANARY
  ```
- [ ] Injected names and values return `400`, and the report still works afterwards (`2`). Expected: `400`, `400`, `2`:

  ```bash
  xcurl -s -o /dev/null -w '%{http_code}\n' -G localhost:3000/internal/reports/bookings --data-urlencode "sort=total_cents; DROP TABLE booking_facts"
  xcurl -s -o /dev/null -w '%{http_code}\n' -G localhost:3000/internal/reports/bookings --data-urlencode "status=confirmed' OR '1'='1"
  xcurl -s -G localhost:3000/internal/reports/bookings --data-urlencode "event=Rock" | grep -o bookingId | wc -l
  ```
- [ ] `sort=total` with `order=desc` returns the biggest booking first (the first `totalCents` is `20000`), and alice's token on the endpoint returns `403`. Expected: `20000`, `403`:

  ```bash
  xcurl -s -G localhost:3000/internal/reports/bookings --data-urlencode "event=Rock" --data-urlencode "sort=total" --data-urlencode "order=desc" | grep -o '"totalCents":[0-9]*' | head -1
  acurl -s -o /dev/null -w '%{http_code}\n' -G localhost:3000/internal/reports/bookings
  ```
