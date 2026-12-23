---
question: "Your team argues about using Kafka, RabbitMQ or SQS for the platform's events. Three consumers (email, sales, a partner) each need every booking event, finance wants to replay last month, and one worker sometimes dies in the middle of a message. How do the three systems behave in each case, and which one do you pick for tickets and why?"
---

You will write down the broker choice for the platform and prove the differences with three tiny in-memory models, with no container. Read [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs) first. The task before it (`message-queues-kafka-basics`) explains why the platform already uses Kafka; here you check that this was a reasoned choice.

### What to build

**1. `src/experiments/brokers.js`.** One script, no packages. It models three brokers in memory, each as its own small piece of code (do not share one structure between them):

- **log** (Kafka): messages are appended and stay. A consumer is an offset. Reading does not remove anything.
- **queue** (SQS): a message is taken by one consumer, becomes invisible for a timeout (a number of ticks of a fake clock you advance by hand, not real time), and is deleted only when that consumer acknowledges it. A message not acknowledged before the timeout becomes visible again.
- **exchange** (RabbitMQ): a published message is routed by bindings to every queue bound to the exchange; each queue then behaves like the queue above.

The number of messages is the setting `BROKER_MESSAGES` (default `10`, an integer of 1 or more; anything else exits with code `1` and a message on stderr). With `N` messages, the script runs three scenarios on all three models and prints one line each:

- `replay`: all `N` messages were published and fully consumed "yesterday". A new consumer starts today and wants all of them. Print how many it can still read.
- `independent`: three consumers (billing, email, analytics) each need every message. Print the total number of deliveries made.
- `crash`: a consumer takes message number `ceil(N/2)` and dies before it finishes; another consumer then drains everything. Run it twice: with the acknowledgement (or offset commit) after the work, and with it before the work. Print how many messages were fully processed.

In `replay` and `crash` the RabbitMQ exchange has one bound queue (only `independent` binds three, one for each consumer). The output is exactly these lines, in this order, with the right numbers for the models:

```
replay log=? queue=? exchange=?
independent log=? queue=? exchange=?
crash-ack-after log=? queue=? exchange=?
crash-ack-before log=? queue=? exchange=?
```

Work out the numbers before you run it; the point is that you can explain each of them.

**2. `docs/broker-decision.md`.** A decision document with the headings `## Context`, `## Choose Kafka when`, `## Choose RabbitMQ when`, `## Choose SQS when`, `## Decision` and `## Consequences`. Name the platform's topic, `ticketing-events`, in the document (for example in the decision). The decision says which one the platform uses and why in terms of the three scenarios above (ordering per show, replay, several independent consumers), and the consequences say what you give up (for example, per-message retry and priorities, and who runs the cluster).

Earlier checks do not change. No container is needed.

### Done when

- [ ] With the default of 10 messages the script prints the four lines. Expected:

  ```
  replay log=10 queue=0 exchange=0
  independent log=30 queue=10 exchange=30
  crash-ack-after log=10 queue=10 exchange=10
  crash-ack-before log=9 queue=9 exchange=9
  ```

  ```bash
  node src/experiments/brokers.js
  ```
- [ ] The numbers are computed, not typed in. With `BROKER_MESSAGES=20`. Expected:

  ```
  replay log=20 queue=0 exchange=0
  independent log=60 queue=20 exchange=60
  crash-ack-after log=20 queue=20 exchange=20
  crash-ack-before log=19 queue=19 exchange=19
  ```

  ```bash
  BROKER_MESSAGES=20 node src/experiments/brokers.js
  ```
- [ ] A wrong setting is refused. Expected: `1`, `1`, `1`:

  ```bash
  for V in 0 abc -3; do BROKER_MESSAGES=$V node src/experiments/brokers.js >/dev/null 2>&1; echo $?; done
  ```
- [ ] The document has the six headings and names the platform's topic. Expected: `6`, `yes`:

  ```bash
  grep -c -E '^## (Context|Choose Kafka when|Choose RabbitMQ when|Choose SQS when|Decision|Consequences)$' docs/broker-decision.md
  [ "$(grep -c 'ticketing-events' docs/broker-decision.md)" -ge 1 ] && echo yes
  ```
