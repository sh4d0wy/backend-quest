---
question: "The notifier sends the confirmation e-mail, then crashes before it records that it read the message. Kafka delivers the message again. How do you make sure the customer gets one e-mail, not two and not zero? Where do you store the 'already processed' marker, in the same transaction as what, and for how long? Why is 'exactly once' mostly a story?"
---

You will turn the notifier into an at-least-once consumer that is safe to repeat. Read [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers) first. You need the Kafka task (`message-queues-kafka-basics`: container `ticketing-kafka`, `workers/notifier.js`, group `notifier`, the pid file and log file of the worker) and the transactions of the database tasks (`repos.transaction`, Postgres on port `5440`, the `sql` helper, migrations).

### What to build

**1. Two tables** in one migration named `processed_messages` (the next free number; the migration runner applies it at start):

- `notification_log(id, booking_id, kind, created_at)`: one row per notification sent. `kind` is the event type. No foreign key (the row is a record of what was sent).
- `processed_messages(group_id, message_id, PRIMARY KEY (group_id, message_id))`: which messages a consumer group has handled. `message_id` is the envelope `id`.

**2. At-least-once, then idempotent.** For each `booking.confirmed` the notifier, in one database transaction, inserts `(group_id = 'notifier', message_id = envelope.id)` into `processed_messages` and, only if that row was new, inserts the `notification_log` row. After the commit, and only if the row was new, it appends the same line to `NOTIFY_LOG` as before (so the earlier checks still pass). Other event types have no effect and no marker. The Kafka offset is committed only after all of that: if the process dies in between, the message comes again and finds its marker. Do not use a read-then-write check in two statements.

The setting `NOTIFIER_CRASH_AFTER_EFFECT=1` (default off) makes the worker exit with code `1` right after the effect of the first `booking.confirmed` it handles (the notification row is written, the marker is stored) and before its offset is committed.

**3. `GET /internal/notifications?bookingId=`** (operator login) returns `{"items":[{"id":..,"bookingId":..,"kind":..,"createdAt":..}]}` from `notification_log`; no `bookingId` is `422`.

In your notes file write how long you keep `processed_messages` rows and what the retention must be longer than.

The setting `KAFKA_SESSION_TIMEOUT_MS` (default `30000`, the kafkajs default) is the consumer's session timeout. A worker that dies without leaving the group keeps its partitions until that timeout, so the restarted worker gets nothing sooner. The checks start every worker of this task with `KAFKA_SESSION_TIMEOUT_MS=6000` (the broker minimum) and wait up to 20 seconds, a bit more than three times the timeout.

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/notifier' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. In another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 node workers/notifier.js`. Helpers (`waitfor` takes an optional number of 0.2 second tries, default 50):

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq ${2:-50}); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
book() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}" | field id; }
confirm() { acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$1 -H 'content-type: application/json' -d '{"status":"confirmed"}'; }
notes() { xcurl -s "localhost:3000/internal/notifications?bookingId=$1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.length"; }
lag() { kx kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group notifier 2>/dev/null | awk 'NR>1 && $6 ~ /^[0-9]+$/ {s+=$6} END{print s+0}'; }
```

- [ ] A confirmed booking gives one notification and one marker, and only confirmed events leave a marker. Expected: `200`, `1`, `booking.confirmed`, `1`:

  ```bash
  B=$(book $SHOW A1); confirm $B
  waitfor "[ \"\$(notes $B)\" = 1 ]"; waitfor '[ "$(lag)" = 0 ]'; notes $B
  sql "SELECT kind FROM notification_log WHERE booking_id='$B'"
  sql "SELECT count(*) FROM processed_messages WHERE group_id='notifier'"
  ```
- [ ] A crash after the effect and before the offset commit gives a redelivery, and the redelivery adds nothing. Stop the worker (`kill $(cat out/notifier-main.pid)`). In another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 NOTIFIER_CRASH_AFTER_EFFECT=1 node workers/notifier.js`. Confirm a booking: the notification is written once, the worker exits, and the group still has an unread message. Expected: `200`, `1`, `uncommitted`:

  ```bash
  B2=$(book $SHOW A2); confirm $B2
  waitfor "[ \"\$(notes $B2)\" = 1 ]"; waitfor '! kill -0 $(cat out/notifier-main.pid)'
  notes $B2; [ "$(lag)" -gt 0 ] && echo uncommitted
  ```

  In another terminal, run `KAFKA_SESSION_TIMEOUT_MS=6000 node workers/notifier.js` again. The dead worker holds the partitions until its session times out (6 seconds), then the new one reads the message again, finds its marker, and the offset moves on. Expected: `1`, `0`:

  ```bash
  waitfor '[ "$(lag)" = 0 ]' 100; notes $B2; lag
  ```
- [ ] The same message delivered twice has one effect, whatever the offsets say. Send one envelope twice with the same `id`. Expected: `1`, `1`:

  ```bash
  MSG="{\"id\":\"dup-1\",\"type\":\"booking.confirmed\",\"version\":1,\"occurredAt\":\"2026-12-30T10:00:00.000Z\",\"data\":{\"bookingId\":\"dupbk\",\"showId\":\"$SHOW\",\"showVersion\":1,\"userId\":\"alice\",\"seatIds\":[\"Z1\"],\"totalCents\":100,\"status\":\"confirmed\"}}"
  printf '%s|%s\n%s|%s\n' "$SHOW" "$MSG" "$SHOW" "$MSG" | kx kafka-console-producer.sh --bootstrap-server localhost:9092 --topic ticketing-events --reader-property parse.key=true --reader-property 'key.separator=|' 2>/dev/null
  waitfor '[ "$(notes dupbk)" -ge 1 ]'; waitfor '[ "$(lag)" = 0 ]'; notes dupbk
  sql "SELECT count(*) FROM processed_messages WHERE message_id='dup-1'"
  ```
- [ ] The marker is a real key, and the operator endpoint is protected. Expected: `1`, `401`, `403`:

  ```bash
  sql "SELECT count(*) FROM pg_indexes WHERE tablename='processed_messages' AND indexdef LIKE '%(group_id, message_id)%'"
  curl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/internal/notifications?bookingId=$B"
  acurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/internal/notifications?bookingId=$B"
  ```
