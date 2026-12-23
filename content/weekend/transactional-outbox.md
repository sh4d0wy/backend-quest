---
question: "The booking is committed, then the process dies before it publishes 'booking.confirmed', and the customer never gets an e-mail. Or the event is published and the transaction rolls back. How do you make 'change the database and tell the world' one atomic step without a distributed transaction? What does the relay guarantee, and what must consumers still handle?"
---

You will close the hole the Kafka task left open: a committed booking whose event is lost. This is a stretch task. Read [Transactional Outbox](/chapters/transactional-outbox) first. You need the Kafka task (`message-queues-kafka-basics`: container `ticketing-kafka`, `src/kafka.js`, topic `ticketing-events`, key `showId`), the idempotent notifier (`delivery-guarantees-idempotent-consumers`) and the transactions of the database tasks (`repos.transaction`, migrations, the `sql` helper).

### What to build

**1. The table.** A migration named `outbox` creates `outbox(id bigserial PRIMARY KEY, topic, key, payload jsonb, created_at, published_at)`; `published_at` is null until the event has been sent.

**2. Write the event in the transaction.** With `OUTBOX=1` (default off, which keeps the old direct publish after commit), every domain event (booking created, confirmed, cancelled, show created) is inserted into `outbox` in the same database transaction as the change that caused it: `topic` is `ticketing-events`, `key` the show id, `payload` the envelope. The request does not talk to Kafka any more, and the direct publish is off. If the transaction rolls back, there is no row.

**3. The relay.** `node workers/outbox-relay.js` (its own process, `WORKER_ID` default `main`, broker from `KAFKA_BROKERS`) repeats, every `OUTBOX_POLL_MS` milliseconds (default `500`): in one transaction it selects up to 10 unpublished rows in `id` order with `FOR UPDATE SKIP LOCKED`, publishes them to Kafka (key and value as the app would have done), sets `published_at` and commits. If Kafka is down it logs, rolls back and tries again on the next round; it must not exit. Two relays can run at once and must not publish the same row twice. The setting `OUTBOX_DELAY_MS` (default `0`) makes a relay wait that many milliseconds between its select and its publish, so a race becomes easy to see.

In your notes file write why the relay can still publish a row twice (when, and which part of your system then has to cope), and how you would delete old published rows.

Earlier checks do not change while `OUTBOX` is unset.

### Done when

Run the checks in order on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/notifier' || true` and `pkill -f 'node workers/outbox-relay' || true` stops any relay left over): `OUTBOX=1 KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. In another terminal, run `node workers/notifier.js`. Helpers:

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq ${2:-50}); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
book() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}" | field id; }
confirm() { acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$1 -H 'content-type: application/json' -d '{"status":"confirmed"}'; }
pending() { sql "SELECT count(*) FROM outbox WHERE published_at IS NULL"; }
```

- [ ] No relay is running yet, so the event waits in the table (and nowhere else): a row in the right topic with the show as key, not published, and no notification. Expected: `200`, `t`, `1`, `0`:

  ```bash
  B=$(book $SHOW A1); confirm $B
  sql "SELECT topic = 'ticketing-events' AND key = '$SHOW' FROM outbox WHERE payload->>'type' = 'booking.confirmed' AND payload->'data'->>'bookingId' = '$B'"
  sql "SELECT count(*) FROM outbox WHERE published_at IS NULL AND payload->>'type' = 'booking.confirmed' AND payload->'data'->>'bookingId' = '$B'"
  cat out/notifications.log 2>/dev/null | grep -c "$B"
  ```
- [ ] Two relays then publish everything exactly once. In another terminal, run `WORKER_ID=r1 OUTBOX_DELAY_MS=200 node workers/outbox-relay.js`, and in a third, run `WORKER_ID=r2 OUTBOX_DELAY_MS=200 node workers/outbox-relay.js`. The waiting event is delivered (one notification line). After 10 more bookings, the number of messages in the topic equals the number of outbox rows (a second publish of one row would make the topic longer). Expected: `1`, `true`:

  ```bash
  waitfor "[ \"\$(grep -c $B out/notifications.log)\" -ge 1 ]"; waitfor '[ "$(pending)" = 0 ]'; grep -c "$B" out/notifications.log
  for S in B1 B2 B3 B4 B5 C1 C2 C3 C4 C5; do book $SHOW $S >/dev/null; done
  waitfor '[ "$(pending)" = 0 ]'
  [ "$(sql 'SELECT count(*) FROM outbox')" = "$(kx kafka-get-offsets.sh --bootstrap-server localhost:9092 --topic ticketing-events | awk -F: '{s+=$3} END{print s}')" ] && echo true
  ```
- [ ] A rolled-back request leaves no event. A booking of a taken seat is `409` and the number of outbox rows does not change. Expected: `409`, `true`:

  ```bash
  N=$(sql 'SELECT count(*) FROM outbox')
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  [ "$(sql 'SELECT count(*) FROM outbox')" = "$N" ] && echo true
  ```
- [ ] The broker can be down while bookings keep working, and nothing is lost. Stop Kafka, confirm a booking (it answers `200` and its two events, created and confirmed, wait), start Kafka again, and the notification arrives exactly once (the workers reconnect by themselves; a consumer rejoins its group only about 30 seconds after the broker answers again, so the check allows 60 seconds). Expected: `200`, `2`, then `1`:

  ```bash
  docker stop ticketing-kafka >/dev/null
  B=$(book $SHOW D1); confirm $B; pending
  docker start ticketing-kafka >/dev/null
  for i in $(seq 90); do kx kafka-topics.sh --bootstrap-server localhost:9092 --list >/dev/null 2>&1 && break; sleep 1; done
  waitfor "[ \"\$(grep -c $B out/notifications.log)\" -ge 1 ]" 300; waitfor '[ "$(pending)" = 0 ]' 300; grep -c "$B" out/notifications.log
  ```
