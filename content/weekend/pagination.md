---
question: "The home page lists millions of shows, newest first, and people scroll forever. An admin also wants a booking history where they can jump to page 500 and see a total. Design the pagination for both. What happens when a new show is added while a user is scrolling? What breaks at page 100,000?"
---

You will paginate the event list and the booking list. Read [Pagination (Offset vs Cursor)](/chapters/pagination) first.

### What to build

Add a seed option `SEED_EVENTS=120`. It replaces the base events with 120 events. Give them different `createdAt` times, some of them equal. Give each event at least one show, spread over at least 2 venues.

- `GET /events?limit=20&cursor=...` uses cursor (keyset) pagination, newest first. Sort by `createdAt` then `id`, so the order is stable when times are equal.
- The response is `{ "items": [...], "nextCursor": "..." }`. `nextCursor` is `null` on the last page.
- The cursor is opaque: the client must not need to understand it.
- The filter `?category=` from the first task works together with the cursor. So does `?sort=title`: then the order is `title`, then `id`, and the cursor follows that order.
- `limit` defaults to 20 and the maximum is 100. A bigger value, zero or text returns `400`.
- `GET /bookings?page=3&pageSize=10` uses offset pagination, newest first, then by `id`. It returns `{ "items": [...], "page": 3, "pageSize": 10, "total": N }`.

The repository `list` methods take the paging arguments. Do not load everything and slice in the route.

### Done when

- [ ] Walking `GET /events` with `nextCursor` until it is `null` returns exactly 120 distinct ids, with no id twice. Start the server with `SEED_EVENTS=120`.
- [ ] Creating a new event between two page requests does not repeat or skip any event you had not yet seen.
- [ ] With `?sort=title` and with `?category=concert`, a full walk returns every matching event once.
- [ ] `?limit=500` and `?cursor=garbage` both return `400`.
- [ ] `GET /bookings?page=2&pageSize=5` returns the 6th to the 10th newest bookings and `total` 12, after you create 12 bookings, 50 ms apart (so their `createdAt` differ).
