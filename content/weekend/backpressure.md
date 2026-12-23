---
question: "A flash sale puts 200 events into the topic at once and the e-mail provider answers slowly. If the notifier takes everything it is offered, memory grows and the process dies. How does a consumer say 'enough' to its source, how do you choose the limit, and what does the producer side do when the consumer cannot keep up for an hour?"
---

You will give the notifier a bounded amount of work in flight. This is a stretch task. Read [Backpressure](/chapters/backpressure) first. You need the idempotent notifier of `delivery-guarantees-idempotent-consumers` (`workers/notifier.js`, `notification_log`, the pid file and log file of the worker, `GET /internal/notifications`) and the Kafka task (container `ticketing-kafka`).

### What to build

**1. Concurrent handling.** The notifier handles the messages of what it fetched concurrently, not one at a time. A message is *in flight* from the moment it is handed to the handler until the handler finished (successfully or not). The notifier never has more than `MAX_IN_FLIGHT` messages in flight (default `10`).

**2. Pause and resume.** When the number in flight reaches `MAX_IN_FLIGHT`, the notifier pauses its consumer (`consumer.pause`, so Kafka stops handing it more) and logs `paused`; when it falls below half of `MAX_IN_FLIGHT` it resumes and logs `resumed`. Offsets are still committed only after a message is handled, and with concurrent handling only up to the highest offset of a partition below which every message is handled: a message that finishes early must not commit past a slower one that has not finished, or a crash would lose the slower one. Nothing is dropped and nothing is stuck paused: after a burst, every message has been handled.

**3. A slow handler on demand.** `NOTIFIER_DELAY_MS` (default `0`) makes every handling take that many extra milliseconds, like a slow provider.

**4. A report at exit.** On SIGTERM (commit, leave the group, as before) the notifier logs one line `max-in-flight=<n>`, the highest number of messages that were in flight at the same moment during this run.

In your notes file write how you would choose `MAX_IN_FLIGHT` (what it protects downstream), and what the producer side does when the consumer is slow for an hour (the topic is the buffer; for how long does it keep messages?).

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server with the broker up: `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. No worker is running (`pkill -f 'node workers/notifier' || true` stops any left over), and the notifier's old log is removed (`rm -f out/notifier-main.log`, the checks read the lines of this run only). Helpers (`burst` publishes `$1` confirmed-booking events with ids `<prefix>-1` to `<prefix>-N`, spread over many keys so that all partitions get some, `notes` counts the notification rows):

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq ${2:-50}); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
burst() { for i in $(seq $2); do printf 'k%s|{"id":"%s-%s","type":"booking.confirmed","version":1,"occurredAt":"2026-12-30T10:00:00.000Z","data":{"bookingId":"%s-%s","showId":"k%s","showVersion":1,"userId":"alice","seatIds":["Z1"],"totalCents":100,"status":"confirmed"}}\n' $i $1 $i $1 $i $i; done | kx kafka-console-producer.sh --bootstrap-server localhost:9092 --topic ticketing-events --reader-property parse.key=true --reader-property 'key.separator=|' 2>/dev/null; }
rows() { sql "SELECT count(*) FROM notification_log"; }
```

- [ ] A burst of 200 events is handled completely and the in-flight count never passes the limit, but does reach it. Publish 200 events with `burst a 200`. In another terminal, run `MAX_IN_FLIGHT=10 NOTIFIER_DELAY_MS=20 node workers/notifier.js`. When all 200 are in the table, stop the worker (`kill $(cat out/notifier-main.pid)`) and read its report. Expected: `200`, `max-in-flight=10`:

  ```bash
  burst a 200
  ```

  ```bash
  waitfor '[ "$(rows)" = 200 ]' 300; rows
  kill $(cat out/notifier-main.pid); waitfor 'grep -q max-in-flight out/notifier-main.log'
  grep -o 'max-in-flight=[0-9]*' out/notifier-main.log | tail -1
  ```
- [ ] The consumer really paused and resumed (not just a slow loop). Expected: `true`:

  ```bash
  [ "$(grep -c paused out/notifier-main.log)" -ge 1 ] && [ "$(grep -c resumed out/notifier-main.log)" -ge 1 ] && echo true
  ```
- [ ] The limit is a setting. Publish 200 more with `burst b 200`. In another terminal, run `MAX_IN_FLIGHT=3 NOTIFIER_DELAY_MS=20 node workers/notifier.js`. After all 400 rows exist and the worker was stopped again the same way, the report of this run is `max-in-flight=3`, and the first 200 were not handled twice. Expected: `400`, `max-in-flight=3`:

  ```bash
  burst b 200
  ```

  ```bash
  waitfor '[ "$(rows)" = 400 ]' 300
  kill $(cat out/notifier-main.pid); waitfor '[ "$(grep -c max-in-flight out/notifier-main.log)" -ge 2 ]'; rows
  grep -o 'max-in-flight=[0-9]*' out/notifier-main.log | tail -1
  ```
