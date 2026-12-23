---
question: "Bookings confirm faster than one notifier can send e-mails and the queue grows. How do you add workers without sending an e-mail twice, how many can usefully work in parallel, and what happens to the messages of a worker that dies? How do you tell that the consumers are falling behind, and why must all events of one show go to the same partition?"
---

You will run two notifier workers in one consumer group, watch them share the partitions, and measure the lag. Read [Consumer Groups & Partitions](/chapters/consumer-groups-partitions) first. You need the Kafka task (`message-queues-kafka-basics`): container `ticketing-kafka`, topic `ticketing-events` with 3 partitions, key `showId`, and `workers/notifier.js` in the group `notifier`.

### What to build

**1. A worker you can tell apart.** Two copies of `workers/notifier.js` run at the same time, told apart by `WORKER_ID` (default `main`; the files are `out/notifier-<WORKER_ID>.pid` and `out/notifier-<WORKER_ID>.log` from the Kafka task). Each worker writes to its log (and to stdout):

- `assigned partitions [0,2]` every time the group gives it a new assignment (a JSON array of partition numbers, no spaces; `[]` when it has none).
- `partition=<n> offset=<n> showId=<id>` for every message it receives, before it handles it.

On SIGTERM a worker must leave the group at once (commit, then disconnect), so the others take over its partitions without waiting for a session timeout.

**2. `scripts/lag.js`.** `node scripts/lag.js [group]` (group default `notifier`; broker from `KAFKA_BROKERS`, or `localhost:9094` when it is unset, because the checks run it in the check shell, which has no such variable) prints one line for each partition of `ticketing-events`, `partition=<n> end=<n> committed=<n> lag=<n>`, and a last line `total lag=<n>`. A partition the group never committed to counts its committed offset as `0`.

In your notes file write the ratio you expect between partitions and workers, what a third and a fourth worker would do with 3 partitions, and what you would alert on for lag.

Earlier checks do not change.

### Done when

Run the checks in order on a freshly started server, with the broker up and no worker running (`pkill -f 'node workers/notifier' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. In another terminal, run `WORKER_ID=a node workers/notifier.js`, and in a third, run `WORKER_ID=b node workers/notifier.js`. Helpers:

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "timeout: $1"; return 1; }
assigned() { grep 'assigned partitions' out/notifier-$1.log | tail -1 | sed 's/.*\[\(.*\)\].*/\1/'; }
size() { assigned $1 | tr ',' '\n' | grep -c .; }
book() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}" | field id; }
```

- [ ] The two workers share the 3 partitions: nobody has all of them, nobody has none, nothing is assigned twice. Expected: `012`, `1 2` (the sizes, smallest first):

  ```bash
  waitfor '[ "$(( $(size a) + $(size b) ))" = 3 ] && [ "$(size a)" -ge 1 ] && [ "$(size b)" -ge 1 ]'
  echo "$(assigned a),$(assigned b)" | tr ',' '\n' | sort | tr -d '\n'; echo
  printf '%s\n' $(size a) $(size b) | sort | tr '\n' ' '; echo
  ```
- [ ] All events of one show go to one partition, and that partition really holds them (the key is the show id). Make 4 bookings on one show (nothing else has been booked yet), then read what the workers logged. Expected: `1` (the number of different partitions the show's messages came from), then the show id read back from that partition's first message:

  ```bash
  for S in A1 A2 A3 A4; do book $SHOW $S >/dev/null; done
  waitfor '[ "$(cat out/notifier-a.log out/notifier-b.log | grep -c "showId=$SHOW")" -ge 4 ]'
  P=$(cat out/notifier-a.log out/notifier-b.log | grep "showId=$SHOW" | grep -o 'partition=[0-9]*' | sort -u | cut -d= -f2)
  echo $P | wc -w | tr -d ' '
  kx kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic ticketing-events --partition $P --offset earliest --max-messages 1 --timeout-ms 5000 --formatter-property print.key=true 2>/dev/null | cut -f1
  ```
- [ ] When one worker is stopped, the other takes over all 3 partitions. Stop `a` the polite way. Expected: `0,1,2`:

  ```bash
  kill $(cat out/notifier-a.pid)
  waitfor '[ "$(size b)" = 3 ]'
  assigned b | tr ',' '\n' | sort | tr '\n' ',' | sed 's/,$//'; echo
  ```
- [ ] Lag shows the backlog and goes back to zero. With `b` running everything is read: the total lag is `0`. Stop `b`, make 5 bookings, and the total lag is `5`. In another terminal, run `WORKER_ID=b node workers/notifier.js` again, and the lag drains to `0`. Expected: `total lag=0`, then `total lag=5`, then (after the restart) `total lag=0`:

  ```bash
  waitfor 'node scripts/lag.js | grep -q "total lag=0"'; node scripts/lag.js | tail -1
  W=$(cat out/notifier-b.pid); kill $W; while kill -0 $W 2>/dev/null; do sleep 0.2; done
  for S in B1 B2 B3 B4 B5; do book $SHOW $S >/dev/null; done
  node scripts/lag.js | tail -1
  ```

  After the restart of `b`:

  ```bash
  waitfor 'node scripts/lag.js | grep -q "total lag=0"'; node scripts/lag.js | tail -1
  ```
