---
question: "When a booking is confirmed, the platform must email the customer, update the organizer's sales and tell a partner. Why not call all three from the booking request? How do you put a log between them so a slow or crashed consumer never slows or loses a booking, and what does the consumer see after it was down for an hour?"
---

You will publish the domain events of the platform to Kafka and read them in a separate worker process. Read [Message Queues & Kafka Basics](/chapters/message-queues-kafka-basics) first. You need the event task (`event-driven-architecture`): `src/events.js` with `publish(type, data)` and `subscribe(fn)`, the envelope `{ "id", "type", "version": 1, "occurredAt", "data" }` and its four types, and `src/subscribers/notifications.js` writing a JSON line per `booking.confirmed` to `NOTIFY_LOG` (default `out/notifications.log`).

### What to build

**1. A broker.** One Kafka node (KRaft, no ZooKeeper) in Docker, on the network `ticketing-net`. Host port `9094` is the only one the app uses. Never use `9092` (a learner may run one); inside the container the broker also listens on `9092` for the `kx` helper:

```bash
docker network create ticketing-net 2>/dev/null
docker run -d --name ticketing-kafka --network ticketing-net -p 9094:9094 \
  -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
  -e KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093,EXTERNAL://:9094 \
  -e KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://ticketing-kafka:9092,EXTERNAL://localhost:9094 \
  -e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT,EXTERNAL:PLAINTEXT \
  -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER -e KAFKA_INTER_BROKER_LISTENER_NAME=PLAINTEXT \
  -e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 -e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 -e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 \
  apache/kafka:4.3.1
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
until kx kafka-topics.sh --bootstrap-server localhost:9092 --list >/dev/null 2>&1; do sleep 1; done
```

After a reboot or a `docker stop`, the name is taken, so do not paste the block again. Bring the broker back with:

```bash
docker start ticketing-kafka
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
for i in $(seq 90); do kx kafka-topics.sh --bootstrap-server localhost:9092 --list >/dev/null 2>&1 && break; sleep 1; done
```

Remove it when you are done with messaging: `docker rm -f -v ticketing-kafka`. The later messaging tasks use the same container.

**2. The client and the topics.** Add the package `kafkajs` (on Node 24 it prints a harmless `TimeoutNegativeWarning`). `src/kafka.js` exports `getKafka()` (a client for the brokers in `KAFKA_BROKERS`, for example `localhost:9094`), `ensureTopics({ fresh })` and `publish(envelope)`. Everything is off while `KAFKA_BROKERS` is unset, and the in-process notifier subscriber of the event task is switched off whenever it is set, so a confirmed booking is announced once. Two topics: `ticketing-events` with `KAFKA_PARTITIONS` partitions (default `3`) and `ticketing-events.dlq` with one. The server creates them at start if missing; a start with `RESET_DB=1` deletes and creates them again (the reset database is a new stream). If Kafka cannot be reached at start, the server exits with a clear message.

**3. Publish after commit.** `src/events.js` hands every envelope to `publish` after the database transaction has committed, never inside it. The message key is `data.showId` and the value is the envelope as JSON. A failed publish is logged and does not fail the request (a hole you close in the outbox task). Bound the wait: the setting `KAFKA_PUBLISH_TIMEOUT_MS` (default `2000`) is how long a request may wait for the broker before it logs and moves on.

**4. A worker.** `node workers/notifier.js` is its own process, a consumer in the group `notifier` (it reads `ticketing-events` from the beginning the first time, and commits its offsets at least once a second). For each `booking.confirmed` it appends the same JSON line as the in-process subscriber did to `NOTIFY_LOG`. It ignores the other types. It writes its process id to `out/notifier-<WORKER_ID>.pid` and a copy of its log to `out/notifier-<WORKER_ID>.log`, which it appends to and never truncates (`WORKER_ID`, default `main`), and on SIGTERM it commits, leaves the group and exits. Workers are processes of their own that earlier tasks never start, so a worker uses `localhost:9094` when `KAFKA_BROKERS` is unset (this keeps the worker lines of the later tasks short). Stop every worker before a `RESET_DB=1` start and start them after it: a reset deletes the topics under them, and a worker left over from an earlier task would rejoin the group and take partitions. Add `out/` to `.gitignore` if it is not there.

In your notes file write why the key is the show and not the booking, and what a consumer sees if it was down for an hour.

Earlier checks do not change, as long as `KAFKA_BROKERS` is unset.

### Done when

Run the checks in order, on a freshly started server with the broker up and no worker running (`pkill -f 'node workers/notifier' || true` stops any left over): `KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js`, then `setup`. In another terminal, run `node workers/notifier.js`. Helpers for this task (`lines` counts the lines of one booking, `waitlines` waits up to 10 seconds for the first one):

```bash
kx() { docker exec -i ticketing-kafka /opt/kafka/bin/"$@"; }
book() { acurl -s --max-time 8 -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$1\",\"seatIds\":[\"$2\"]}" | field id; }
confirm() { acurl -s --max-time 8 -o /dev/null -w '%{http_code}\n' -X PATCH localhost:3000/v1/bookings/$1 -H 'content-type: application/json' -d '{"status":"confirmed"}'; }
lines() { grep -c "$1" out/notifications.log; }
waitlines() { for i in $(seq 50); do [ "$(lines $1)" -ge 1 ] && return 0; sleep 0.2; done; echo "timeout"; return 1; }
```

- [ ] Both topics exist, the main one with 3 partitions. Expected: `ticketing-events`, `ticketing-events.dlq`, `PartitionCount: 3`:

  ```bash
  kx kafka-topics.sh --bootstrap-server localhost:9092 --list | grep '^ticketing-'
  kx kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic ticketing-events | grep -o 'PartitionCount: [0-9]*'
  ```
- [ ] One confirmed booking gives exactly one line (the check waits for it, then two more seconds for a wrong second one), and every message in the topic has the show id as its key. Expected: `200`, `1`, `true`:

  ```bash
  B=$(book $SHOW A1); B0=$B; confirm $B
  waitlines $B; sleep 2; lines $B
  kx kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic ticketing-events --from-beginning --timeout-ms 5000 --formatter-property print.key=true 2>/dev/null | node -pe "const l=require('fs').readFileSync(0,'utf8').trim().split('\n').map(x=>x.split('\t')); l.length>=2 && l.every(([k,v])=>k===JSON.parse(v).data.showId)"
  ```
- [ ] The worker can be down without losing anything. Stop it, confirm 3 bookings, and no line appears, because the events wait in the topic. Expected: `200 200 200`, then `0 0 0`:

  ```bash
  W=$(cat out/notifier-main.pid); kill $W; while kill -0 $W 2>/dev/null; do sleep 0.2; done
  : > out/three.txt; for S in A2 A3 A4; do B=$(book $SHOW $S); echo $B >> out/three.txt; confirm $B; done | tr '\n' ' '; echo
  sleep 2; for B in $(cat out/three.txt); do lines $B; done | tr '\n' ' '; echo
  ```

  In another terminal, run `node workers/notifier.js` again. It continues where the group left off, so each of the three now has exactly one line. Check 2's booking must still have one line, so a worker that re-reads the whole topic fails. Expected: `1 1 1`, then `1`:

  ```bash
  for B in $(cat out/three.txt); do waitlines $B; done; sleep 2
  for B in $(cat out/three.txt); do lines $B; done | tr '\n' ' '; echo
  lines $B0
  ```
- [ ] A broker outage does not fail bookings. Stop Kafka, confirm one more booking, and start Kafka again. Expected: `200` (a hang would show as `000` after the 8 second limit of the helpers, because the publish wait is bound by `KAFKA_PUBLISH_TIMEOUT_MS`):

  ```bash
  docker stop ticketing-kafka >/dev/null
  B=$(book $SHOW B1); confirm $B
  docker start ticketing-kafka >/dev/null
  for i in $(seq 90); do kx kafka-topics.sh --bootstrap-server localhost:9092 --list >/dev/null 2>&1 && break; sleep 1; done
  ```
