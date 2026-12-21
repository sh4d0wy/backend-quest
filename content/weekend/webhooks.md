---
question: "The payment provider tells us a payment succeeded by calling us, sometimes twice, late, out of order, or while we are down. How do you receive this safely? How would you send booking webhooks to partner theatres so that one slow or hostile partner cannot hurt the rest?"
---

You will receive payment results from a provider. Read [Webhooks](/chapters/webhooks) first.

### What to build

`POST /webhooks/payments`. The provider sends JSON like `{ "id": "evt_1", "type": "payment.succeeded", "bookingId": "...", "amountCents": 100000 }`.

- The header `X-Signature: sha256=<hex>` is an HMAC-SHA256 of the raw request body, with the secret from the environment variable `PAYMENT_WEBHOOK_SECRET`. Check it against the raw bytes, with a timing safe comparison. A bad or missing signature returns `401`.
- `payment.succeeded` moves the booking from `pending` to `confirmed`. `payment.failed` cancels it and frees the seats.
- The same event `id` twice is processed once and returns `200` both times.
- An event type you do not know returns `200`.
- A `payment.succeeded` for a booking that is cancelled, or that does not exist, returns `200` and does not confirm anything. Log it as money to refund. Do not answer with an error: the provider would retry forever.
- A `payment.failed` that arrives after a `payment.succeeded` for the same booking must not undo it.
- If the amount does not match the booking total, do not confirm. Log it and return `200`.
- Answer fast. Do the work after validating, and do not make the provider wait for slow steps.

Keep processed event ids in a new repository.

### Done when

- [ ] A correctly signed `payment.succeeded` returns `200` and the booking is `confirmed`. Sign with `printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}'`, which prints only the hex. Send the body with `-H 'content-type: application/json' --data-raw "$BODY"`.
- [ ] The same request again returns `200` and nothing changes (check the booking's `updatedAt`).
- [ ] The same body with one changed character in it or in the signature returns `401`.
- [ ] A signed `payment.succeeded` for a cancelled booking and for an unknown booking id both return `200`, and the cancelled booking stays `cancelled`.
- [ ] A signed `payment.failed` after `payment.succeeded` leaves the booking `confirmed`.
