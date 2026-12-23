---
question: "Mobile apps in the wild cannot be updated for months. You must change the booking response shape, and next quarter add seat categories. How do you version the API and how long do you support the old version? How do you find out when it is safe to switch it off? What do partners get told?"
---

You will move the API under `/v1` and add a changed `v2` booking. Read [API Versioning](/chapters/api-versioning) first.

### What to build

- All routes move under `/v1`: `/v1/events`, `/v1/shows`, `/v1/bookings` and so on. The old paths without a prefix answer with a redirect that keeps the method and body.
- Add `/v2/bookings` and `/v2/bookings/{id}`. In v2 the booking looks different:
  - `seats` is an array of `{ "id": "A1", "priceCents": 50000 }` instead of `seatIds`.
  - `total` is `{ "amountCents": 100000, "currency": "INR" }` instead of `totalCents`.
- Both versions use the same service and the same repositories. Only the response shape differs. Do not copy the code of the service.
- Every `/v1/bookings` response carries `Deprecation` and `Sunset` headers with a date you pick.
- Count requests for each version in memory and expose them at `GET /internal/version-usage`.

The checks from earlier tasks must still pass, now at the `/v1` paths. Update your tests.

### Done when

- [ ] `GET /v1/bookings/{id}` has `seatIds` and `totalCents`. `GET /v2/bookings/{id}` for the same booking has `seats` and `total`.
- [ ] `curl -i localhost:3000/v1/bookings/{id}` shows `Deprecation` and `Sunset` headers, and the v2 response does not.
- [ ] `curl -i localhost:3000/events` returns a redirect to `/v1/events`, and `curl -L -X POST localhost:3000/events -H 'content-type: application/json' -d '{"title":"Test","category":"movie"}'` still creates the event.
- [ ] `GET /internal/version-usage` shows how many calls each version got.
