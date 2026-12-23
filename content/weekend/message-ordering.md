---
question: "Two events about the same show reach a consumer in the wrong order: 'seat A1 booked' after 'seat A1 released'. What order does Kafka really guarantee, what do you choose as the message key and what does it cost you, and what does a consumer do when an old event shows up late anyway? Why not a single partition for everything?"
---

You will see ordering break with the wrong key and then protect a consumer against it. This is a stretch task. Read [Message Ordering](/chapters/message-ordering) first. You need the Kafka task (`message-queues-kafka-basics`: container `ticketing-kafka`, `KAFKA_BROKERS`, `kafkajs`, key `showId`) and the idempotent consumer task (`delivery-guarantees-idempotent-consumers`).

### What to build

**1. `src/version-guard.js`.** `createVersionGuard()` returns an object with `shouldApply(showId, version)`: it is `true` only when `version` is strictly greater than the last version it applied for that show (and it remembers it then), and `false` for an older or equal version. Each show has its own last version. In `test/version-guard.test.js` write exactly four `node:test` tests: the first version applies; an older one is ignored; an equal one is ignored; another show is independent.

**2. `scripts/ordering-demo.js`.** `node scripts/ordering-demo.js` (broker from `KAFKA_BROKERS`, or `localhost:9094` when it is unset, because the checks run it in the check shell, which has no such variable) does one experiment and prints two lines:

- It deletes and creates two topics with 3 partitions each, `ordering-by-show` and `ordering-by-booking`.
- It publishes 30 events about one made-up show to both topics, in the order of `data.showVersion` 1 to 30. Event `v` belongs to the booking `b<(v % 6) + 1>` (so `b1` to `b6`, fixed, not random). The envelope is the usual one, type `booking.created`; only `data.showId`, `data.bookingId` and `data.showVersion` matter here. In the first topic the message key is the show id, in the second the booking id.
- For each topic, a consumer with a new group id reads everything from the beginning and passes each event through the guard of part 1, counting the events the guard ignored and remembering the last version it applied.
- It prints `key=showId ignored=<n> final=<n>` and `key=bookingId ignored=<n> final=<n>`, and exits.

In your notes file write what the key costs you (a hot show is a hot partition) and what you would do for a show that outgrows one partition.

Earlier checks do not change.

### Done when

Start the broker if it is not running. The demo needs no server.

- [ ] The guard has its four tests. Expected: `# pass 4`, `# fail 0`:

  ```bash
  node --test test/version-guard.test.js 2>&1 | grep -E '^# (pass|fail)'
  ```
- [ ] With the show as the key, one show's events arrive in order, so nothing is ignored. Run the demo twice: it can be repeated, and the first line is the same both times. Expected: `2 key=showId ignored=0 final=30`:

  ```bash
  for i in 1 2; do node scripts/ordering-demo.js 2>/dev/null | head -1; done | uniq -c | tr -s ' ' | sed 's/^ //'
  ```
- [ ] With the booking as the key, the events of the show are spread over partitions and arrive out of order, so the guard ignores some of them, and still ends at the newest version. Expected: `true`:

  ```bash
  node scripts/ordering-demo.js 2>/dev/null | node -pe "const l=require('fs').readFileSync(0,'utf8').trim().split('\n')[1].match(/ignored=(\d+) final=(\d+)/); +l[1] > 0 && +l[2] === 30"
  ```
