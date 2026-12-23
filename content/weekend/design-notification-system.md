---
question: "One confirmed booking must become an email, an SMS and a push, but only on the channels the user wants, never twice, and never more than a few per hour to one person. Where do you decide which channels, how do you stop duplicates when a worker crashes halfway, and what do you do when a provider is slow?"
---

You will turn one `booking.confirmed` event into per-channel messages with preferences, deduplication and a cap, and write the design behind it. Read [Design Notification System](/chapters/design-notification-system) first. Needs `delivery-guarantees-idempotent-consumers`. It is a stretch task.

### What to build

**1. Preferences.** A new migration `user_preferences` with `user_preferences(user_id primary key, email, sms, push)` (booleans). `PUT /v1/me/preferences` with `{"email": true, "sms": false, "push": true}` replaces the row (`422` for a missing field or a non-boolean; login needed) and `GET /v1/me/preferences` returns it. A user without a row has all three on.

**2. The fan-out.** The Kafka notifier (`workers/notifier.js`, group `notifier`) handles `booking.confirmed` by appending one JSON line `{"bookingId", "userId", "kind": "booking.confirmed", "channel"}` to `out/email.log`, `out/sms.log` and `out/push.log`, only for the channels the booking's owner has on. These files stand for the real providers.

- **Deduplication** by `(bookingId, kind, channel)`: a redelivered event, or a worker that died after some channels, never adds a second line to any channel. Keep the delivery record where the check cannot be fooled by a crash between the file append and the commit of the offset (think about what must happen first).
- **Where the skip rule lives.** The per-channel delivery records `(bookingId, kind, channel)` now decide what is still to do. The message-level marker of `delivery-guarantees-idempotent-consumers` (`processed_messages`) must not be written before the channels are done: write it, together with the `notification_log` row, in one transaction after the last channel, and skip a message at the start only when that marker exists. Otherwise a crash after the email line leaves a marker behind, the restart skips the message, and sms and push never come. This keeps the earlier `NOTIFIER_CRASH_AFTER_EFFECT` check passing unchanged: that crash happens after the marker transaction, so the redelivery finds the marker, adds nothing and the offset moves on (`1`, `0`).
- `NOTIFY_CRASH_BETWEEN_CHANNELS=1` (default off) makes the worker exit with code `1` right after it wrote the email line of a message and before it handles the other channels or commits its offset. This is the failure you must survive.
- **A cap** per user and channel: at most `NOTIFY_MAX_PER_HOUR` (default `20`) lines per user and channel in the last hour; a message over the cap is dropped, not queued, and logged once. Count from your delivery records, not from memory, so a restart does not reset it.

**3. The document** `docs/design/notification-system.md` with the headings of `system-design-interview-framework`. Numbers: 10 million users, 3 notifications a day each, peak 10 times the average: messages per second, and for a provider that allows 500 calls per second, how long does a sale-day burst of 2 million take to drain? Cover the queue per channel (so a slow SMS provider does not delay push), retries with backoff and a dead letter queue, priorities (a payment confirmation before a marketing mail), user opt-out and the cap, and templates.

Needs: container `ticketing-kafka`, `ticketing-pg`. Stop any notifier still running first (`pkill -f 'node workers/notifier' || true`). Restart with `KAFKA_BROKERS=localhost:9094 NOTIFY_MAX_PER_HOUR=2 RESET_DB=1 node src/app.js`. In another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 KAFKA_BROKERS=localhost:9094 NOTIFY_MAX_PER_HOUR=2 node workers/notifier.js` for the first two checks (the crash check below names its own start lines). RESET_DB recreates the topics as before; the three log files are not touched by it, so the checks delete them first. Earlier checks do not change.

### Done when

Run `setup` first. The log lines must be compact JSON (no spaces after `:` and `,`). Kafka needs a few seconds to hand partitions to a worker, so `waitfor` waits up to 30 seconds. All bookings are on `$SHOW`, so all their events use one partition and are handled in order: a later line proves that the earlier events were already handled.

```bash
n() { cat out/$1.log 2>/dev/null | grep -c "\"userId\":\"${2:-}"; }
waitfor() { for i in $(seq 150); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
as() { curl -s -H "Authorization: Bearer $(login $1)" "${@:2}"; }
confirm() { B=$(as $1 -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$2\"]}" | field id); as $1 -o /dev/null -X PATCH localhost:3000/v1/bookings/$B -H 'content-type: application/json' -d '{"status":"confirmed"}'; echo $B; }
rm -f out/email.log out/sms.log out/push.log
```

Start the worker without the crash setting for the first two checks.

- [ ] Only the channels the user wants get the message. Alice turns SMS off, then confirms a booking: one line in the email log and one in the push log, none in the SMS log. Expected: `1 0 1`:

  ```bash
  as alice -o /dev/null -X PUT localhost:3000/v1/me/preferences -H 'content-type: application/json' -d '{"email":true,"sms":false,"push":true}'
  confirm alice D1 >/dev/null
  waitfor "[ \$(n email alice) -ge 1 ] && [ \$(n push alice) -ge 1 ]"; echo "$(n email alice) $(n sms alice) $(n push alice)"
  ```
- [ ] The cap is per user and channel, and the booking itself is not affected. With `NOTIFY_MAX_PER_HOUR=2` alice's second booking goes out, the third and fourth do not, but they are `confirmed`. Bob's booking is the barrier: when his line is there, alice's later events were handled. Expected: `2 2`, then `confirmed`, then `1`:

  ```bash
  confirm alice D2 >/dev/null
  B3=$(confirm alice D3); confirm alice D4 >/dev/null
  confirm bob D5 >/dev/null; waitfor "[ \$(n push bob) -ge 1 ]"
  echo "$(n email alice) $(n push alice)"
  as alice localhost:3000/v1/bookings/$B3 | field status
  n email bob
  ```
- [ ] A crash between channels does not duplicate. Stop the worker and delete the three logs. In another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 KAFKA_BROKERS=localhost:9094 NOTIFY_MAX_PER_HOUR=2 NOTIFY_CRASH_BETWEEN_CHANNELS=1 node workers/notifier.js`, and confirm a booking of olga (no preferences row, so all channels are on): the worker exits after the email line. Expected: `1 0 0`. Then, in another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 KAFKA_BROKERS=localhost:9094 NOTIFY_MAX_PER_HOUR=2 node workers/notifier.js`, without the crash setting (the dead worker holds its partition until its 6 second session timeout, then the rebalance; `waitfor` allows 30 seconds): every channel ends with exactly one line, and the email was not written a second time. Expected: `1 1 1`:

  ```bash
  rm -f out/email.log out/sms.log out/push.log
  confirm olga C2 >/dev/null
  waitfor "[ \$(n email olga) -ge 1 ]"; echo "$(n email olga) $(n sms olga) $(n push olga)"
  ```

  ```bash
  waitfor "[ \$(n push olga) -ge 1 ]"; echo "$(n email olga) $(n sms olga) $(n push olga)"
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/notification-system.md --mention "dead letter",retry,priorit,opt-out
  ```
