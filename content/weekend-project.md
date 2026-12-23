## The project: a ticket booking platform

You will build one backend for the whole course: a ticket booking platform, like BookMyShow or IRCTC. Every weekend you add one feature for each topic you read that week. The project grows with you. Nothing is uploaded or graded. You build it on your own machine and tick the test when you are done.

This project is a good fit because it has everything a real backend meets: hot spots (the same seat, wanted by many people), money, time limits, traffic spikes, live updates, queues and a lot of read traffic.

### Goal

People browse events, pick seats for a show, hold them, pay, and get a confirmed booking. Two people must never get the same seat. Organizers see their sales. By the end the platform must survive a sale-day spike.

### Who uses it

- **Customers** browse events, see a live seat map, and book seats.
- **Organizers** create events and shows, and watch sales.
- **Partners** (payment provider, theatres, resellers) call our API or get called by it.
- **Operators** (you, on call) deploy it, watch it and fix it.

### Starting domain model

Use these names from the first task. Later tasks rely on them. You may add fields. Do not rename these.

| Entity | Fields |
|--------|--------|
| `Venue` | `id`, `name`, `city`, `rows` (number), `seatsPerRow` (number) |
| `Event` | `id`, `title`, `category` (`movie`, `concert`, `sport`, `train`), `description`, `createdAt` |
| `Show` | `id`, `eventId`, `venueId`, `startsAt`, `priceCents`, `version` (number, starts at 0, grows by 1 on every seat change) |
| `Seat` | `id` (like `A1`, row letter then number), `showId` (a seat is identified by `showId` and `id` together), `status` (`available`, `held`, `booked`) |
| `Booking` | `id`, `showId`, `seatIds` (array), `status` (`pending`, `confirmed`, `cancelled`), `totalCents`, `createdAt`, `updatedAt` |

Rules of the domain:

- `A1` exists in every show, so a seat is never found by `id` alone. Always use `showId` and `id`.
- A show has one seat for each row and number of its venue.
- A booking starts `pending` and holds its seats. `confirmed` means paid. `cancelled` releases the seats.
- Money is always an integer in cents. The currency is INR.
- IDs are strings. Times are ISO 8601 in UTC, like `2026-12-26T18:30:00.000Z`.

### Stack

- Node.js 24, JavaScript (ES modules) or TypeScript, your choice.
- The HTTP layer is your choice: plain `node:http`, Express, Fastify or Hono. Pick one and keep it.
- Tests with the built-in `node:test`.
- Add a package only when a task needs one. Every task says so.
- No database, no Redis and no queue at the start. Storage is in memory.

### Setup

```bash
mkdir ticketing && cd ticketing
git init
npm init -y
```

Suggested layout:

```
src/
  app.js              # builds and starts the HTTP server (PORT env, default 3000)
  routes/             # HTTP handlers: parse, call a service, send a response
  services/           # business rules (holding seats, confirming bookings)
  repositories/       # the only code that touches stored data
  seed.js             # fills the in-memory repositories with sample data
test/
```

The server listens on `PORT` (default `3000`). All examples use `http://localhost:3000`. 
Storage is in memory, so a separate script cannot fill a running server. `app.js` runs the seed every time it starts, and the data is lost when it stops. The seed creates at least 2 venues, 3 events and 5 shows with all their seats. Every event has at least one show, and every venue has at least 4 rows of 5 seats, so the seats `A1` to `D5` exist in every show. Events and shows you create yourself are not covered by this, so look for a seeded event when a check needs a show. Some tasks give the seed an option. Pass options as environment variables, for example `SEED_EVENTS=120 node src/app.js`. Tasks refer to "a show" and "an event" from this seed data.

### The repository rule

All data access goes through repository objects. This rule is what lets you swap the storage later without rewriting the app.

- There is one repository for each entity: `venues`, `events`, `shows`, `seats` and `bookings`. Each one appears in the task that first needs it.
- Each repository is an object with `async` methods, such as `getById(id)`, `list(filter)`, `create(data)`, `update(id, patch)`. For seats the key has two parts, so it is `getById(showId, id)`.
- Routes and services never read a `Map` or an array of stored data directly. They call a repository.
- The in-memory version sits in `src/repositories/memory/`. Services get repositories passed in, they do not import them.
- Every method is `async`, even in memory, because the real store will be asynchronous.

### Base paths

The first versions have no prefix. After the API versioning task, the REST resources below move under `/v1`. Some paths stay outside `/v1`: `/v2/bookings`, `/auth/...`, `/webhooks/...`, `/ws/...` (including `/ws/chat/{bookingId}`), `/internal/...`, `/openapi.yaml`, `/mobile/...` (the mobile backend), `/metrics`, `/healthz`, `/readyz` and the short links `/e/{code}`.

| Path | What it is |
|------|------------|
| `/events` | events |
| `/venues` | venues |
| `/shows` | shows, and `/shows/{id}/seats` for the seat map |
| `/bookings` | bookings |
| `/webhooks/...` | calls from partners to us |
| `/auth/...` | login, tokens, sign in with a provider (from the authentication task) |
| `/ws/...`, `/internal/...`, `/openapi.yaml` | live connections, operator tools, the API contract |
| `/mobile/...` | answers shaped for the mobile app, from a separate backend for frontend (later tasks) |
| `/metrics`, `/healthz`, `/readyz` | metrics for a scraper (closed at the gateway) and health checks for the platform (public, no login, nothing sensitive in them) (later tasks) |
| `/e/{code}` | a short link that redirects to an event (later tasks) |
| `/ws/chat/{bookingId}` | a live chat per booking (later tasks) |

### Ground rules

- **Earlier features keep working.** After every task, re-run the checks of the earlier tasks. A new feature that breaks an old one is not done.
- **MUST topics are required.** Topics marked MUST in the course are the ones asked in interviews. A weekend has one task for each topic you read that week. Do the MUST tasks first. The others are stretch goals: do them if you have time, and skip them if you do not.
- **Small and honest.** Each task takes 30 to 60 minutes. A simple version that works beats a big one that does not run. Write down what you cut.
- **Write tests as you go.** Keep a `test/` folder and run `node --test`. A check you ran by hand once is not a check.
- **Keep a notes file.** One line for each design choice you made and why. In interviews you will be asked "why did you do it that way".
- **Do not paste chapter code blindly.** Design it yourself, then compare with the chapter.
- **The system design question matters as much as the code.** Answer it in writing, out loud, or on paper, as if in an interview. Say what you would do at 100 times the traffic.
