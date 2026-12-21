---
question: "A bulk endpoint lets travel agents send up to 50 bookings in one request. Three are invalid and one hits a seat conflict. What do you return? How do you keep errors consistent across REST, WebSocket and webhooks? What must never appear in an error response?"
---

You will validate every input and make every error look the same. Read [Request Validation & Error Handling](/chapters/request-validation-error-handling) first.

### What to build

- One central error handler. Handlers throw errors, they do not build error responses.
- Every error body follows RFC 9457: content type `application/problem+json` with `type`, `title`, `status`, `detail`. Validation errors also have `errors: [{ "field": "seatIds", "message": "..." }]`. Convert the error responses of the REST and webhook endpoints to this shape. GraphQL keeps its own `errors` array.
- Validate `POST /v1/events` and `POST /v1/bookings` in one place, before the service runs. A booking has 1 to 6 distinct `seatIds`, each looking like `A1`.
- Unknown fields are rejected. A client must not be able to send `status` or `totalCents` in a booking.
- Broken JSON returns `400`. A body over 100 KB returns `413`. A wrong content type returns `415`.
- An error thrown by your own bug returns `500` with a generic message and a request id. No stack trace and no internal names in the body. The stack goes to the log.
- An error thrown inside an async handler must not crash the process.

### Done when

- [ ] `curl -i -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d '{"showId":"x","seatIds":[]}'` returns a problem body with a field level error for `seatIds`.
- [ ] A booking body with `"totalCents": 1` and the header `content-type: application/json` returns `400` or `422` and creates nothing.
- [ ] `curl -i -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{bad json'` returns `400`. A 200 KB JSON body returns `413`. The same valid body sent as `-H 'content-type: text/plain'` returns `415`.
- [ ] Force an exception in a service (for example a temporary `throw` in a handler). The response is `500` with no stack trace, the log has it, and the next request still works.
