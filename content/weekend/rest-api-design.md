---
question: "A customer wants to search events, pick seats for a show and book them. An organizer wants to create events and shows. Design the resources, URLs and representations for this API. Where does 'confirm a booking' fit, when it is not plain CRUD? What would you do differently for a mobile app and a partner?"
---

You will start the platform and give it a clean REST surface. Read [REST API Design](/chapters/rest-api-design) first.

### What to build

Start the project as described above: server, seed data, and in-memory repositories for `venues`, `events`, `shows` and `seats`. The bookings repository comes with the next task.

Expose these resources, all with JSON:

- `GET /events` and `POST /events`, and `GET /events/{id}`.
- `GET /events/{id}/shows`: the shows of one event.
- `GET /venues` and `GET /venues/{id}`.
- `POST /shows` with `{ "eventId", "venueId", "startsAt", "priceCents" }`. It creates the show and all its seats, all `available`. An organizer needs this, or a new event can never be booked.
- `GET /shows/{id}` and `GET /shows/{id}/seats`: the seat map, one entry for each seat with its `status`.

Rules:

- Plural nouns, no verbs in paths, lowercase.
- `GET /events` accepts a filter, `?category=concert`, and a sort, `?sort=title`.
- Every event in a response has a link to its shows. Choose one style (`links` or `href`) and use it everywhere.
- Handlers call services. Services call repositories. Nothing else touches stored data.

Booking is the next task. For now, only decide in your notes file how "confirm a booking" will look as a URL, and why.

### Done when

- [ ] `curl 'localhost:3000/events?category=concert'` returns only concerts, as a JSON array or an object that wraps one. Quote the URL, or zsh fails on the `?`.
- [ ] `curl 'localhost:3000/events?sort=title'` returns the events ordered by title.
- [ ] `curl -X POST localhost:3000/events -H 'content-type: application/json' -d '{"title":"Test","category":"movie"}'` returns `201` and a body with an `id`, and `GET /events/{id}` then returns the same event.
- [ ] `POST /shows` for that new event and a seeded venue returns `201`. `GET /shows/{id}/seats` for it returns `rows * seatsPerRow` seats, all `available`.
- [ ] `GET /events/does-not-exist` returns `404`.
