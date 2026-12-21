---
question: "Two people tap the last seat at the same moment. One succeeds, one fails. The winner's phone loses signal after sending the request. Which method and status code does each client see, and what should each do next? How would you use methods and codes so proxies and retry libraries behave?"
---

You will add the booking endpoints and make every response use the right method and status code. Read [HTTP Methods & Status Codes](/chapters/http-methods-status-codes) first.

### What to build

Add the `bookings` repository. Holding a seat updates its `status` in the `seats` repository.

- `POST /bookings` with body `{ "showId": "...", "seatIds": ["A1","A2"] }`. It marks the seats `held` and creates a `pending` booking. The total is `priceCents` times the number of seats.
- `GET /bookings/{id}`.
- `PATCH /bookings/{id}` with `{ "status": "confirmed" }`. Only `pending` can become `confirmed`.
- `DELETE /bookings/{id}` cancels the booking and frees its seats.

Pick the status codes on purpose:

- A created booking returns a `Location` header.
- A seat that is not `available` is a conflict.
- An unknown show or seat is not found.
- A wrong state change, like confirming a cancelled booking, is a conflict.
- Cancelling twice must not be an error, because a retry is normal.
- Calling an endpoint with a method it does not support returns the right code with an `Allow` header.
- `OPTIONS /bookings` answers with the allowed methods.

Holding seats must be all or nothing: if one of the seats is taken, none of them is held.

### Done when

- [ ] `POST /bookings` with two free seats returns `201` and a `Location` header. The seat map then shows those seats as `held`.
- [ ] The same request again returns `409` and the seat map is unchanged. A request with `A1` free and `A2` taken returns `409` and `A1` is still `available`.
- [ ] `PATCH` to `confirmed` returns `200`. Doing it on a cancelled booking returns `409`.
- [ ] `DELETE /bookings/{id}` returns `204` both times you call it, and the seats are `available` again.
- [ ] `curl -i -X PUT localhost:3000/bookings` returns `405` with an `Allow` header.
