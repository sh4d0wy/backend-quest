---
question: "The mobile home screen needs events, their next show, the venue name, the cheapest price and how many seats are left. Today it makes four REST calls. Would you add GraphQL? How do you stop one expensive query from taking down the database on sale day? What do you cache?"
---

You will add a read-only GraphQL endpoint next to the REST API. Read [GraphQL](/chapters/graphql) first.

### What to build

Add the `graphql` package (and a server helper if you like). Expose `POST /v1/graphql`.

Schema, read only:

- `events(first: Int, category: String)` returns events.
- `event(id: ID!)` returns one event.
- `Event` has `title`, `category` and `shows`.
- `Show` has `startsAt`, `priceCents`, `availableSeatCount`, `venue` and `event`.
- `Venue` has `name`, `city` and `shows`.

Rules:

- Resolvers call services, not repositories directly.
- Loading the venue of each show must not cost one repository call for each show. Batch the venue lookups for one request (a DataLoader style batch by id).
- Reject queries deeper than 4 levels, and `first` greater than 50.
- Errors use the GraphQL `errors` array. An unknown event id gives `null` for `event`, not a crash.

For the check, log every call to the venue repository with the ids it was asked for. Use the seed option `SEED_EVENTS=120` from the pagination task: it gives every event a show, over several venues.

### Done when

- [ ] A query for 20 events with their shows and venues returns the nested data in one request.
- [ ] For that query the log shows one venue repository call with all the venue ids, not one call for each show.
- [ ] The query `{ events(first: 1) { shows { event { shows { event { title } } } } } }` is 6 levels deep. It is rejected with an error about depth, before any repository call.
- [ ] `event(id: "nope")` returns `null` for `event` and no `500`.
