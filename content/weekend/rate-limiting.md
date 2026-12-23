---
question: "A big concert opens sales at 10:00. 500,000 fans and some bots hit the booking endpoint in the same minute. Eight API servers are running. How do you stop abuse without blocking real fans? Which key, algorithm and place do you use, and what does a limited client see and do?"
---

You will protect the API with a rate limiter. Read [Rate Limiting](/chapters/rate-limiting) first.

### What to build

A middleware with a token bucket for each client.

- The client key is the `X-Client-Id` header. If it is missing, use the remote IP address.
- Default limit for all endpoints: bucket of 20, refilling 10 tokens a second.
- A tighter limit for `POST /bookings`: bucket of 5, refilling 1 token a second.
- All four numbers are settings (environment variables): `RATE_BURST` (20), `RATE_REFILL` (10), `BOOKING_BURST` (5) and `BOOKING_REFILL` (1). Raise them when you run your other tests and checks (`RATE_BURST=1000 RATE_REFILL=1000 BOOKING_BURST=1000 BOOKING_REFILL=1000`), or they will hit `429`.
- From now on the idempotency key is also scoped by the client key.
- A rejected request returns `429` with a `Retry-After` header. Every response has `RateLimit-Limit` and `RateLimit-Remaining`.
- Two clients have separate buckets.
- Take the clock as a parameter, so you can test without sleeping.
- Old, idle clients must be removed so memory does not grow forever.

Store the buckets behind a small `async` interface (`take(key)`), like the repositories, so a shared store can replace the memory one later.

### Done when

- [ ] Start the server with the refill set to 1 token a second and the bucket at 20 (so the loop cannot refill much). 30 `GET /events` calls in a loop with the same `X-Client-Id` return `200` for the first 20, and `429` for the last one, as long as the loop takes less than 10 seconds.
- [ ] The `429` has a `Retry-After`, and waiting that long makes the next call pass.
- [ ] A second `X-Client-Id` is not limited while the first one is.
- [ ] 8 quick `POST /bookings` calls from one client: the first 5 are not `429` and the 8th is, even though the global limit is not reached.
- [ ] A unit test with a fake clock proves the refill, without a real sleep.
