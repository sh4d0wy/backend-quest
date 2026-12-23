---
question: "A user taps Pay, the connection drops, and the app retries three times. How does the platform guarantee one booking and one charge? What do you store and for how long? What if two retries reach different servers at the same moment, or the first one is still running?"
---

You will make `POST /bookings` safe to retry. Read [Idempotency](/chapters/idempotency) first.

### What to build

Support an optional `Idempotency-Key` header on `POST /bookings`.

- Same key and same body: do not hold seats again. Return the same status and the same body as the first request. Add a header that tells the client it is a replay.
- Same key and a different body: reject it with `422`.
- Same key while the first request is still running (make the first one slow on purpose with a short sleep, in milliseconds, set by the environment variable `SLOW_BOOKING_MS`, 0 by default): do not run it twice. The second request waits for the first and returns the same response.
- No header: works as before.
- Keys expire after 24 hours. Make the expiry time the setting `IDEMPOTENCY_TTL_SECONDS` (86400 by default) so you can test it.

Keep the stored results in a new repository, `idempotencyKeys`, with the same async interface. Scope a stored key by endpoint, so the same key on two endpoints is two keys. There is no client identity yet. Write in your notes file that the key must also be scoped by client once clients exist.

### Done when

- [ ] Send the same `POST /bookings` twice with the same key. Both return `201` with the same booking `id`, and only one booking exists in `GET /bookings`.
- [ ] Reuse the key with other `seatIds`. It returns `422` and nothing new is held.
- [ ] Start 10 requests at once with the same key and `SLOW_BOOKING_MS=300` (for example with `xargs -P 10`). All 10 return `201` with the same booking `id`, none returns a seat conflict, and `GET /bookings` shows one booking.
- [ ] Set `IDEMPOTENCY_TTL_SECONDS=1` and wait. The same key with other, free `seatIds` now returns `201` with a new booking `id`, instead of `422`.
