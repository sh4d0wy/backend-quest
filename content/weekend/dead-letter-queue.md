---
question: "One customer's data makes the notifier throw on every attempt. Without care the worker retries forever, every show behind that message waits, and the lag alarm goes off. How many times do you retry, with what delay, where does the message go afterwards, what must you store with it, and how does an operator safely put it back after the bug is fixed?"
---

You will stop one poison message from blocking the notifier, and give operators a way to inspect and replay what failed. Read [Dead Letter Queue (DLQ)](/chapters/dead-letter-queue) first. You need the idempotent notifier of `delivery-guarantees-idempotent-consumers` (`notification_log`, `processed_messages`, `GET /internal/notifications?bookingId=`) and the topic `ticketing-events.dlq` (one partition) of the Kafka task.

### What to build

**1. Retries with backoff.** When handling a message throws, `workers/notifier.js` tries again in process, up to `MAX_ATTEMPTS` attempts in total (default `3`), waiting `RETRY_BACKOFF_MS` (default `200`) after the first failure and twice as long after each following one. After each failure that will be retried it logs one line `retry attempt=<n> delayMs=<ms> id=<envelope id>` (`n` is the attempt that just failed). The offset of the message is not committed while it is retried, and the partition does not move on.

**2. The dead letter topic.** When the last attempt fails, the worker publishes the original message (same key, same value) to `ticketing-events.dlq` with the headers `error` (the error message), `attempts` (a number) and `origin-partition`, logs `dead-letter id=<id> attempts=<n>`, and then commits the offset, so the messages behind it flow again. A message that failed is never recorded in `processed_messages`.

**3. A poison on demand.** `NOTIFIER_POISON_USER=<user id>` (default unset) makes the handler throw for every event, of any type, whose `data.userId` is that user.

**4. `workers/dlq-replay.js`.**
- `node workers/dlq-replay.js --list` prints one line for every message in the dead letter topic, oldest first, and commits nothing: `offset=<n> id=<id> type=<type> attempts=<n> origin-partition=<n> error=<text>`.
- `node workers/dlq-replay.js --replay` publishes each message it has not replayed yet back to `ticketing-events` (same key, same value, plus the header `replayed=1`), remembers how far it got in the consumer group `dlq-replay`, and prints `replayed <n>`. Running it twice does not publish anything twice.

In your notes file write which errors you would retry and which you would send to the DLQ at once, and what you alert on.

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/notifier' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. Remove the old worker log first (`rm -f out/notifier-main.log`, the worker appends to it and the checks read its first lines). In another terminal, run `NOTIFIER_POISON_USER=bob RETRY_BACKOFF_MS=10 node workers/notifier.js`. Helpers:

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
bcurl() { curl -H "Authorization: Bearer $(login bob)" "$@"; }
notes() { xcurl -s "localhost:3000/internal/notifications?bookingId=$1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.length"; }
dlq() { node workers/dlq-replay.js --list; }
lag() { kx kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group notifier 2>/dev/null | awk 'NR>1 && $6 ~ /^[0-9]+$/ {s+=$6} END{print s+0}'; }
```

- [ ] A poison message does not block the healthy ones behind it. Bob (the poison user) and then alice book and confirm seats on the same show, so their events share a partition. Alice's notification arrives, bob's never does. Expected: `200`, `200`, `1`, `0`:

  ```bash
  BB=$(bcurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  bcurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$BB -H 'content-type: application/json' -d '{"status":"confirmed"}'
  BA=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A2\"]}" | field id)
  acurl -s -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$BA -H 'content-type: application/json' -d '{"status":"confirmed"}'
  waitfor "[ \"\$(notes $BA)\" = 1 ]"; notes $BA; notes $BB
  ```
- [ ] Bob's two events (created and confirmed) ended in the dead letter topic after 3 attempts each, with the three headers. Expected: `2`, `attempts=3`, `type=booking.confirmed type=booking.created`, `attempts: error: origin-partition:`:

  ```bash
  waitfor '[ "$(dlq | wc -l)" -ge 2 ]'; dlq | wc -l | tr -d ' '
  dlq | grep -o 'attempts=[0-9]*' | sort -u
  dlq | grep -o 'type=[a-z.]*' | sort | tr '\n' ' '; echo
  kx kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic ticketing-events.dlq --from-beginning --max-messages 1 --timeout-ms 5000 --formatter-property print.headers=true 2>/dev/null | cut -f1 | grep -o -E '(error|attempts|origin-partition):' | sort | tr '\n' ' '; echo
  ```
- [ ] The delay doubles between attempts (the log of the worker shows the first two retries of the first poison message). Expected: `delayMs=10 delayMs=20`:

  ```bash
  grep -o 'delayMs=[0-9]*' out/notifier-main.log | head -2 | tr '\n' ' '; echo
  ```
- [ ] After the cause is fixed, replay puts the messages back and they are handled; a second replay does nothing, and alice's notification is not sent twice. Stop the worker (`kill $(cat out/notifier-main.pid)`). In another terminal, run `node workers/notifier.js` (no poison). Expected: `replayed 2`, `replayed 0`, `1`, `1`:

  ```bash
  node workers/dlq-replay.js --replay
  node workers/dlq-replay.js --replay
  waitfor "[ \"\$(notes $BB)\" = 1 ]"; waitfor '[ "$(lag)" = 0 ]'; notes $BB; notes $BA
  ```
