---
title: Graceful Shutdown
slug: graceful-shutdown
category: performance-reliability
order: 9
must: false
xp: 10
summary: Stop a service without dropping work in flight, by draining traffic, finishing or handing off active requests and jobs, then closing resources and exiting.
readingMinutes: 12
exercises: []
---

## TL;DR

- Servers are stopped constantly: every deploy, autoscale-in, node drain and spot-instance reclaim. If a stop just kills the process, in-flight requests fail, jobs are half-done and connections are cut: users see errors on *every release*.
- A **graceful shutdown** is a sequence: receive the signal, **stop receiving new work** (fail readiness, stop accepting connections, stop polling queues), **finish or hand off in-flight work** within a deadline, **close resources** (DB pools, producers, flush logs and metrics), then **exit 0**.
- Orchestrators send `SIGTERM`, wait a grace period (Kubernetes default 30 s), then `SIGKILL`, which cannot be caught. Your drain must finish inside that window.
- The classic trap: deregistration from the load balancer is **asynchronous**. Between "pod marked Terminating" and "every proxy has stopped sending traffic" there is a gap, so you must keep serving for a few seconds after SIGTERM (a `preStop` sleep or a deliberate delay).
- For jobs and consumers the guarantee comes from [idempotency](/chapters/idempotency) and acknowledgements: if shutdown interrupts work, it must be redelivered and safely re-run.

## Why it matters

```mermaid
sequenceDiagram
    participant LB as Load balancer
    participant P as Pod (terminating)
    participant C as Client
    Note over P: Rolling deploy starts
    C->>LB: POST /orders
    LB->>P: forward
    Note over P: SIGKILL arrives mid-request
    P--xLB: connection reset
    LB-->>C: 502 Bad Gateway
    Note over C: Order state unknown. Retry needed, and POST is not idempotent
```
*Figure: killing a process mid-request produces 502s and ambiguous outcomes on every deploy.*

At 10 deploys a day across 50 pods, "a few errors per deploy" is hundreds of failed requests a day, plus half-written data. Graceful shutdown is what makes continuous deployment (see [CI/CD pipelines](/chapters/ci-cd-pipelines), [blue-green deployment](/chapters/blue-green-deployment)) invisible to users.

## Signals and the shutdown timeline

- `SIGTERM`: polite request to terminate. Catchable. Sent by Kubernetes, Docker (`docker stop`), systemd, ECS, `kill <pid>`.
- `SIGINT`: Ctrl-C in a terminal. Treat like SIGTERM.
- `SIGKILL`: immediate, uncatchable, no cleanup. Sent after the grace period expires (Docker `-t 10` default, Kubernetes `terminationGracePeriodSeconds` 30 s, ECS `stopTimeout` 30 s).

A Kubernetes pod deletion does several things *concurrently*:

```mermaid
sequenceDiagram
    participant API as Kubernetes API
    participant EP as Endpoints / kube-proxy / ingress
    participant K as kubelet
    participant App as Container
    API->>API: Pod marked Terminating
    par Remove from rotation
        API->>EP: remove pod from Service endpoints
        Note over EP: propagates to proxies (seconds)
    and Stop container
        K->>App: preStop hook (e.g. sleep 10)
        K->>App: SIGTERM
        App->>App: fail readiness, drain, close
    end
    Note over K,App: terminationGracePeriodSeconds timer runs from the start
    K->>App: SIGKILL if still running
```
*Figure: endpoint removal and SIGTERM race each other. The app must tolerate a few seconds of still-arriving traffic.*

Because of that race, requests can still reach the pod for a moment after SIGTERM. Two common fixes: a `preStop` hook that sleeps 5-15 s before SIGTERM is delivered, or an in-app delay after SIGTERM before closing the listener. The grace period must cover: preStop sleep + drain time + cleanup.

## The sequence for an HTTP server

1. **Mark not-ready.** Flip the readiness flag so [health checks](/chapters/health-checks) start failing and the load balancer stops choosing this instance.
2. **Wait briefly** (seconds) for deregistration to propagate; keep serving.
3. **Stop accepting new connections** (`server.close()`), while existing ones continue.
4. **Close idle keep-alive connections.** Node's `server.close()` does not close idle keep-alive sockets; since Node 19 `close()` closes idle connections itself, and Node 18.2+ has `server.closeIdleConnections()` and `closeAllConnections()`.
5. **Wait for in-flight requests** to finish, with a hard deadline slightly below the grace period.
6. **Tell keep-alive clients to reconnect**: set `Connection: close` on responses while draining (HTTP/2: send GOAWAY).
7. **Close downstream resources in reverse dependency order**: stop background pollers, finish jobs, close message producers (flush!), close DB pools, flush logs/traces/metrics.
8. **Exit** with code 0. If the deadline passes, log what was abandoned and exit non-zero.

```js
const http = require('node:http');

let draining = false;
const server = http.createServer((req, res) => {
  if (req.url === '/readyz') return res.writeHead(draining ? 503 : 200).end();
  if (draining) res.setHeader('Connection', 'close'); // ask keep-alive clients to reconnect
  handle(req, res);
});
server.listen(3000);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;            // SIGTERM can arrive twice
  shuttingDown = true;
  console.log(`${signal}: draining`);

  // Hard deadline: exit before the orchestrator's SIGKILL.
  const force = setTimeout(() => {
    console.error('drain timeout, forcing exit');
    process.exit(1);
  }, 25_000);
  force.unref();

  draining = true;                                   // 1. fail readiness
  await new Promise(r => setTimeout(r, 5_000));      // 2. let LB deregister us

  await new Promise((resolve, reject) =>             // 3-5. stop listening, wait for in-flight
    server.close(err => (err ? reject(err) : resolve()))
  );
  server.closeIdleConnections?.();

  await stopWorkers();                               // 7. consumers, schedulers
  await db.end();                                    //    pools
  await producer.flush();                            //    buffered messages
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
```

Notes: `server.close()` stops accepting and invokes its callback only when *all* connections have ended, which is why idle keep-alive sockets must be closed. Also `unref()` the force timer so it never keeps the process alive by itself.

## Background workers, queues and schedulers

For a queue consumer the "in-flight" unit is a message:

1. **Stop polling** (or pause the consumer) so no new messages are fetched.
2. **Finish the current message** and only then acknowledge it. If it cannot finish in time, *do not ack*: the broker redelivers after the visibility timeout (SQS), `nack/requeue` (RabbitMQ) or rebalance (Kafka). This is why consumers must be idempotent (see [delivery guarantees and idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers)).
3. **Commit offsets** after processing (Kafka) before leaving the [consumer group](/chapters/consumer-groups-partitions), so the partition's next owner resumes in the right place. Calling `consumer.disconnect()` triggers a clean leave and fast rebalance instead of waiting for the session timeout.
4. **Long jobs** should checkpoint progress, or be split so a restart loses little; extend the lease/visibility timeout while working (see [async processing and background jobs](/chapters/async-processing-background-jobs)).
5. **Cron/scheduled work**: release locks on exit (see [distributed locking](/chapters/distributed-locking)) or rely on TTL so a successor is not blocked.

## Other kinds of long-lived connections

- **WebSockets and SSE** (see [websockets](/chapters/websockets-real-time), [server-sent events](/chapters/server-sent-events)): you cannot wait for them to "finish". Send a close frame with a code (1001 "going away") and let clients reconnect with jittered backoff so 50,000 sockets do not return at once, and stagger the drain across instances in a rolling deploy.
- **Long polling** requests: respond early with an empty result.
- **gRPC**: `server.tryShutdown()` stops new RPCs and waits for existing ones; fall back to `forceShutdown()` after the deadline. HTTP/2 GOAWAY tells clients to open a new connection elsewhere.
- **Databases**: transactions that are open at exit are rolled back by the server; just make sure application code does not hold locks needlessly. Run [migrations](/chapters/database-migrations) in a separate step, not in the pod that may be killed.

## Process-level details that bite

- **PID 1 in containers.** If your container's entrypoint is `npm start` or a shell script, the signal goes to npm/sh, which may not forward it, so Node never sees SIGTERM and gets SIGKILLed after 30 s. Use `CMD ["node", "server.js"]` (exec form) or a minimal init such as `tini` (`docker run --init`). See [docker containers](/chapters/docker-containers).
- **Process managers.** PM2 sends SIGINT then SIGKILL after `kill_timeout`; systemd uses `TimeoutStopSec`. Cluster workers need the primary to forward the signal.
- **Uncaught exceptions are not a graceful path.** On `uncaughtException` the process state is undefined: log, start a bounded shutdown if you can, and exit non-zero. Do not carry on.
- **Windows** has no SIGTERM semantics for Node in the same way; this chapter assumes Linux containers.
- **Spot/preemptible instances** give roughly 30 s to 2 minutes of notice (AWS 2 minutes, GCP 30 s); the same drain logic applies, with a shorter window.

## Real-world examples

- **Kubernetes rolling updates**: `maxUnavailable`/`maxSurge` control pace, readiness gates new pods, and graceful termination keeps old pods alive for their in-flight requests. Teams still see sporadic 502s unless they add the `preStop` sleep.
- **NGINX** `nginx -s quit` (graceful) versus `nginx -s stop` (fast): on a graceful quit workers stop accepting connections and exit after finishing current requests. Config reloads spawn new workers and gracefully retire old ones.
- **Kafka Streams / consumers**: `close()` flushes state stores and commits offsets, avoiding long recoveries; abrupt kills cause state restoration from changelog topics.
- **Sidekiq / Celery / BullMQ**: on TERM they stop fetching, wait up to a configured timeout for running jobs, then push unfinished jobs back to the queue.
- **AWS ECS and ALB**: connection draining (deregistration delay, default 300 s) keeps existing connections to a deregistering target; tune it down to your longest legitimate request.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Long grace period | Long requests and jobs complete | Slower deploys and scale-in, higher cost during rollouts |
| Short grace period | Fast rollouts | Cuts off slow requests; relies more on retries |
| `preStop` sleep | Hides the endpoint-propagation race | Adds a fixed delay to every pod termination |
| Wait for connections to end | No client-visible errors | WebSocket and long-lived clients may hold the process until the deadline |
| Force-close at a deadline | Bounded shutdown | Some work is cut; needs idempotency and retries behind it |
| Re-queue interrupted jobs | No lost work | Possible duplicate execution |

Graceful shutdown narrows the error window but never removes it (nodes crash, OOM-kill, lose power). Design assuming ungraceful death also happens: idempotent handlers, retries with backoff, at-least-once queues, and [timeouts and retries](/chapters/timeouts-retries-circuit-breakers).

## Common pitfalls

- **Not handling SIGTERM at all.** Node's default is to exit immediately; every deploy kills in-flight requests.
- **Signal never reaches Node** because of `npm start` or a shell wrapper as PID 1.
- **Closing the listener before deregistration propagates**, which gives connection refused to clients that the LB still routes.
- **`server.close()` that never finishes** because idle keep-alive or long-lived connections stay open, and no deadline backs it up, so SIGKILL does the cleanup anyway.
- **Order of closing resources wrong**: closing the DB pool before in-flight requests finish yields "pool closed" errors, and exiting before the message producer flushes loses messages.
- **Draining without failing readiness**: the LB keeps sending new requests while you wait for old ones to finish, so you never drain.
- **Grace period shorter than drain time** (default 30 s with a 60 s job).
- **Ack before processing** in consumers, so shutdown loses the message.
- **Everything restarting together**: a rolling deploy with no `maxUnavailable` limit drains all instances at once.
- **Doing slow work in the SIGTERM handler without a deadline.**

## Interview questions

### Q: What does a graceful shutdown consist of?

Stop taking new work (fail readiness, stop accepting connections, stop polling queues), finish or hand back in-flight work within a deadline, close resources in dependency order with buffers flushed, and exit cleanly. All of it must fit inside the orchestrator's grace period before SIGKILL.

### Q: Why do you still get 502s during a Kubernetes rolling update even with a SIGTERM handler?

Endpoint removal and SIGTERM are concurrent. Proxies and load balancers may keep sending traffic to the pod for a few seconds after SIGTERM. If the app closes its listener immediately, those requests are refused. Fix with a `preStop` sleep or an in-app delay, keep serving during it, then drain; also make sure readiness fails on shutdown.

### Q: How do you handle in-flight messages when a consumer is shut down?

Stop fetching, finish the current message and ack it, or leave it unacked so the broker redelivers it. Commit offsets and leave the consumer group cleanly. Because redelivery means duplicates, the handler must be idempotent.

### Q: What about WebSocket connections?

They don't finish on their own. Notify clients with a close frame (1001), let them reconnect to another instance with exponential backoff and jitter, and spread drains over time so the reconnect wave doesn't overload the rest of the fleet. After a deadline, force-close the rest.

### Q: Why does `docker stop` take 10 seconds for your Node app?

The signal is probably not reaching Node (often `npm start` or a shell script is PID 1 and does not forward it), so nothing handles it until Docker sends SIGKILL after its 10 s timeout. A handler that hangs without a deadline gives the same symptom. Use exec-form `CMD ["node", "server.js"]` or an init like tini, and give the handler a deadline.

### Q: What if the process is killed with SIGKILL or the node dies? Is graceful shutdown pointless?

No, it covers the planned 99%: deploys, scaling and drains. Unplanned death is covered by a different layer: timeouts, retries, idempotent operations, at-least-once messaging, transactions and leases. Both are needed.

### Q: How do you choose the grace period?

Measure the p99.9 request duration and the longest job step, add the deregistration delay and cleanup time, and set the grace period a bit above that. Avoid very long values, which slow every rollout; if some work is genuinely long, make it resumable instead.

## Further reading

- Kubernetes docs, "Pod Lifecycle: Termination of Pods" and "Container Lifecycle Hooks".
- Node.js docs, `http.Server.close()`, `closeIdleConnections()`, and "Process signal events".
- Learnk8s, "Graceful shutdown and zero downtime deployments in Kubernetes".
- AWS Elastic Load Balancing docs, "Deregistration delay".
- Twelve-Factor App, factor IX "Disposability".

## Hands-on practice

Write an HTTP server that shuts down without dropping in-flight requests, and prove it by sending SIGTERM during traffic. This is the chapter's core idea: stop accepting new work, drain in-flight work, then exit within a deadline.

### Setup

```bash
mkdir shutdown-lab && cd shutdown-lab && npm init -y
node --version   # 24.x
```

Only `node:http` is needed. Use `npx autocannon` for traffic.

### Steps

1. Write `server.js` with `GET /work` that takes 2 s (a `setTimeout` promise) and `GET /ready` returning `200`.
2. First run it with no shutdown handling. Start a request with `curl -s localhost:3000/work -w '%{http_code}\n' &`, then `kill -TERM <pid>` and observe the failure.
3. Add a `SIGTERM` and `SIGINT` handler that sets `shuttingDown = true`, makes `/ready` return `503`, and calls `server.close()`.
4. Call `server.closeIdleConnections()` and answer new requests on kept-alive sockets with `Connection: close`.
5. Track in-flight requests; exit with code 0 when the count reaches zero.
6. Add a hard deadline: after 10 s, log what is left and `process.exit(1)`.
7. Repeat the experiment under `npx autocannon -c 10 -d 20 http://localhost:3000/work`, sending SIGTERM at the 10 s mark, and count non-2xx responses and connection errors.

### Done when

- [ ] A request in flight when SIGTERM arrives still completes with `200`.
- [ ] `/ready` flips to `503` immediately after the signal.
- [ ] The process exits with code 0 shortly after the last request ends, well before the hard deadline.
- [ ] With a deliberately stuck request, the hard deadline fires and exits non-zero.

### Stretch

- Add a fake background worker and make it finish its current job before exit.
- Run it in Docker (`docker stop`) and check the process is PID 1 and still receives the signal.
