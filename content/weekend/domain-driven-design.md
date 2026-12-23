---
question: "Support says 'a held booking' and the code says status pending, the payments team says 'order', and two services each own a different idea of a Seat. How do you find the boundaries and the words, which objects are aggregates and what rule does each protect, and why does a booking rule that needs no database belong in a plain function you can test in a millisecond?"
---

You will pull the booking rules out of the routes and services into pure functions, and write down the language and the boundaries of the platform. This is a stretch task and needs the earlier task `event-driven-architecture`. Read [Domain-Driven Design](/chapters/domain-driven-design) first.

### What to build

**1. `src/domain/booking.js`.** Plain functions that know the rules of a booking and nothing else. No imports except files in `src/domain/`, no database, no HTTP, no `Date.now()`, `new Date()` without an argument, `Math.random`, `randomUUID`, `process.env` or logging: whatever varies (the id, the time, the price) comes in as an argument. A function never changes its argument, it returns a new object. It exports:

- `DomainError`, an `Error` with a `code` (a string) and a message a human can read.
- `transitions`, a table from a status to the statuses it may go to: `pending` to `confirmed` or `cancelled`, `confirmed` to `cancelled`, `cancelled` to nothing.
- `createBooking({ id, showId, userId, seatIds, priceCents, now })` returns a `pending` booking `{ id, showId, userId, seatIds, status, totalCents, createdAt, updatedAt }` with `totalCents` equal to `priceCents` times the number of seats. It throws `DomainError` with the code `NO_SEATS` for no seats, `DUPLICATE_SEATS` when a seat repeats and `INVALID_PRICE` when the price is not a whole number of cents that is 0 or more.
- `confirm(booking, now)` and `cancel(booking, now)` return a booking with the new status and `updatedAt` set to `now`, when `transitions` allows it. Asking for the status the booking already has returns it unchanged (a retry is not an error, like cancelling twice; this changes one earlier answer: confirming a booking that is already confirmed was `409` and is now `200`). Anything else throws `DomainError` with the code `INVALID_TRANSITION`.

**2. Use it.** The booking service creates, confirms and cancels only through these functions, and the status rules are no longer written anywhere else. The error handler turns a `DomainError` into `409` `application/problem+json` (with the `code` in the body). Where the table disagrees with an earlier check, the earlier check wins: change the table and write the reason in your notes file.

**3. `test/domain-booking.test.js`.** At least 8 cases with `node --test`, no server and no database: every status with `confirm` and with `cancel`, the creation rules, the total, and that the input is not changed (freeze the input).

**4. `docs/domain.md`.** Three headings, whose titles contain the words `Ubiquitous language`, `Bounded contexts` and `Aggregates`:

- the words of the platform with one meaning each (seat, hold, booking, show, event, venue, payment) and the words you refuse to use because they mean two things;
- the contexts you see (catalog, booking, identity, payments), what each owns and how they talk to each other (an id and an event, never a shared table or object);
- the aggregates: Booking (its rules: seats not empty and unique, total equals price times seats, the transition table) and Show (a seat is held by at most one live booking, the `version` is its optimistic lock), what each one's consistency boundary is, and why a booking never loads a show to change it.

Earlier checks do not change.

### Done when

The first checks need no server.

- [ ] The domain file is pure: no import outside the domain folder, and none of the sources of time, randomness or environment. Expected: `0`, `0`:

  ```bash
  grep -hE "^[[:space:]]*import |require\(" src/domain/*.js | grep -vE "['\"]\./" | wc -l | tr -d ' '
  grep -nE "Date\.now|new Date\(\)|Math\.random|randomUUID|process\.env|console\." src/domain/*.js | wc -l | tr -d ' '
  ```
- [ ] The transition table, on frozen input, in a script of its own. Every pair of status and action gives the agreed result, the total is price times seats, the input stays as it was, and the time is set from the argument. The creation rules throw the agreed codes. Expected: `pending+confirm=confirmed pending+cancel=cancelled confirmed+confirm=confirmed confirmed+cancel=cancelled cancelled+confirm=DomainError cancelled+cancel=cancelled 1000`, then `2026-01-02T00:00:00.000Z true pending`, and for the creation rules `NO_SEATS DUPLICATE_SEATS INVALID_PRICE`:

  ```bash
  node -e "
  import('./src/domain/booking.js').then((d) => {
    const now = '2026-01-01T00:00:00.000Z';
    const b = d.createBooking({ id: 'b1', showId: 's1', userId: 'u1', seatIds: ['A1', 'A2'], priceCents: 500, now });
    const out = [];
    for (const from of ['pending', 'confirmed', 'cancelled']) for (const act of ['confirm', 'cancel']) {
      const x = Object.freeze({ ...b, status: from });
      try { out.push(from + '+' + act + '=' + d[act](x, now).status); }
      catch (e) { out.push(from + '+' + act + '=' + (e instanceof d.DomainError ? 'DomainError' : 'other')); }
    }
    console.log(out.join(' '), b.totalCents);
    const c = d.confirm(b, '2026-01-02T00:00:00.000Z');
    console.log(c.updatedAt, c.createdAt === b.createdAt, b.status);
  });"
  node -e "
  import('./src/domain/booking.js').then((d) => {
    const ok = { id: 'b1', showId: 's1', userId: 'u1', seatIds: ['A1'], priceCents: 500, now: '2026-01-01T00:00:00.000Z' };
    const codes = [];
    for (const bad of [{ seatIds: [] }, { seatIds: ['A1', 'A1'] }, { priceCents: 1.5 }]) {
      try { d.createBooking({ ...ok, ...bad }); codes.push('none'); } catch (e) { codes.push(e.code); }
    }
    console.log(codes.join(' '));
  });"
  ```
- [ ] The unit test has at least 8 cases, passes, and touches no database or network. The service really uses the domain file. Expected: `# fail 0`, `1`, `0`, `1`:

  ```bash
  node --test --test-reporter=tap test/domain-booking.test.js 2>&1 | grep -E '^# fail'
  node --test --test-reporter=tap test/domain-booking.test.js 2>&1 | grep -E '^# tests' | awk '{print ($3 >= 8)}'
  grep -cE "from 'pg'|require\('pg'\)|DATABASE_URL|fetch|node:http" test/domain-booking.test.js
  grep -rlE "domain/booking" src --include='*.js' | grep -v '^src/domain/' | wc -l | awk '{print ($1 >= 1)}'
  ```
- [ ] Over HTTP (start with `RESET_DB=1 node src/app.js` and run `setup`): confirming a cancelled booking is `409` as a problem document, and confirming twice is `200` both times. Expected: `409`, `409`, `200`, `200`:

  ```bash
  B=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  acurl -s -o /dev/null -X DELETE localhost:3000/v1/bookings/$B
  acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$B -H 'content-type: application/json' -d '{"status":"confirmed"}'
  acurl -s -X PATCH localhost:3000/v1/bookings/$B -H 'content-type: application/json' -d '{"status":"confirmed"}' | field status
  B2=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B1\"]}" | field id)
  for i in 1 2; do acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$B2 -H 'content-type: application/json' -d '{"status":"confirmed"}'; done
  ```
- [ ] `docs/domain.md` has the three headings (prints `1` for each of the three words that appears in a heading). Then read it out loud as if explaining it to a new teammate: which word did you have to explain twice? Expected: `1`:

  ```bash
  for W in 'ubiquitous language' 'bounded context' 'aggregate'; do grep -ciE "^#+ .*$W" docs/domain.md | awk '{print ($1 >= 1)}'; done | sort -u
  ```
