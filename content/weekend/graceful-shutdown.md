---
question: "During a rolling deploy the platform sends SIGTERM to a server that has 200 requests in flight, 5,000 WebSocket clients and open database connections. What should happen, in what order, and for how long? What does the load balancer need to see first, what do you do with connections that never end, and what if a request never finishes?"
---

You will make the server stop the way an orchestrator expects: tell the balancer first, finish what is running, close what is open, and exit with a status. Read [Graceful Shutdown](/chapters/graceful-shutdown) first. It needs the health checks task (`/readyz`), and for the last check the WebSocket task (`/ws/shows/{id}`) and the sales stream (SSE) task.

### What to build

On `SIGTERM` (and `SIGINT`) the server does this, in order:

1. `/readyz` answers `503` from now on. The server keeps accepting connections for `SHUTDOWN_GRACE_MS` (default `0`) so a balancer that polls readiness has time to stop sending traffic.
2. Then it stops accepting new connections and, at the same moment, closes every WebSocket with close code `1001` (going away) and ends every SSE stream and long poll cleanly. These never finish by themselves, so the server must not wait for them. Idle keep-alive connections are closed too.
3. It lets every request already running finish and send its answer, up to `SHUTDOWN_TIMEOUT_MS` (a booking held by `SLOW_BOOKING_MS` still gets its `201`; here the sleep must delay every `POST /v1/bookings`, with or without an `Idempotency-Key`, because the checks send none: if your sleep sits only in the keyed path, move it).
4. Only then it closes the resources: the database pool (`pool.end()`), and Redis and Kafka when they are in use. When `pool.end()` has resolved it prints `pool closed`.
5. It prints `shutdown complete` and exits with status `0`.

If this takes longer than `SHUTDOWN_TIMEOUT_MS` (default `10000`) since the signal, the server prints `shutdown timeout` and exits with status `1`. A second signal exits at once. As the very last line of output the process prints `exit <code>` (from `process.on('exit')`), so a script can read how it ended. With the settings at their defaults and no signal, nothing changes.

One setting is for the checks: `PID_FILE` (default unset) makes the server write its process id to that file when it starts. Write in your notes file why the grace period must be shorter than the orchestrator's own kill timeout, and what `docker stop` does when your process ignores `SIGTERM` (it sends `SIGKILL` after 10 seconds).

Earlier checks do not change.

### Done when

Run the checks in order. Each one restarts the server, with its output in a file so the check can read how it ended, and ends with the server stopped by a signal. Helper (`waitfor` polls a condition for at most 20 seconds):

```bash
mkdir -p out
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
```

- [ ] A request in flight survives the signal, readiness turns `503` at once, and the pool is closed after it. Start `PID_FILE=out/app.pid SHUTDOWN_GRACE_MS=2000 SLOW_BOOKING_MS=4000 RESET_DB=1 node src/app.js > out/app.log 2>&1`, run `setup`, then send a booking (it takes 4 seconds), signal the server, and look at readiness during the grace period. Expected: `503`, then `201`, then `exit 0`, then `1` (the app logged `pool closed`; the number of connections in `pg_stat_activity` cannot tell, because it is `0` after any exit):

  ```bash
  PID=$(cat out/app.pid); rm -f out/inflight.txt
  (acurl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" > out/inflight.txt &)
  sleep 1
  kill -TERM $PID
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/readyz
  waitfor '[ -s out/inflight.txt ]'; cat out/inflight.txt; echo
  waitfor '! kill -0 $PID 2>/dev/null'
  tail -n 1 out/app.log
  grep -c '^pool closed$' out/app.log
  ```
- [ ] A request that never finishes does not keep the server alive forever. Start `PID_FILE=out/app.pid SHUTDOWN_GRACE_MS=1000 SHUTDOWN_TIMEOUT_MS=4000 SLOW_BOOKING_MS=60000 RESET_DB=1 node src/app.js > out/app.log 2>&1` (the grace period keeps the door open, so the booking is accepted even if it arrives a moment after the signal), run `setup`, start a booking that will not end, signal the server. It is gone within the polling time and says how it ended. Expected: `gone`, then `shutdown timeout`, then `exit 1`:

  ```bash
  PID=$(cat out/app.pid)
  (acurl -s -m 30 -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" &)
  sleep 1
  kill -TERM $PID
  waitfor '! kill -0 $PID 2>/dev/null' && echo gone
  tail -n 2 out/app.log
  ```
- [ ] WebSockets and SSE streams are closed on purpose: the client sees close code `1001` at once, without waiting for any request and a stream that ends normally (curl status `0`, not an aborted connection). Start `PID_FILE=out/app.pid RESET_DB=1 node src/app.js > out/app.log 2>&1`, run `setup`. Expected: `open 1001`, then `0`, then `exit 0`:

  ```bash
  PID=$(cat out/app.pid); rm -f out/ws.txt out/sse.txt out/sse.h; OT=$(login olga)
  ( node -e "const w=new WebSocket('ws://localhost:3000/ws/shows/$SHOW'); w.onopen=()=>console.log('open'); w.onclose=e=>{console.log(e.code); process.exit()}" > out/ws.txt & )
  ( (curl -sN -D out/sse.h -H "Authorization: Bearer $OT" localhost:3000/v1/events/$EVENT/sales/stream > /dev/null; echo $? > out/sse.txt) & )
  waitfor 'grep -q open out/ws.txt && [ -s out/sse.h ]'
  kill -TERM $PID
  waitfor '[ -s out/sse.txt ] && [ "$(wc -l < out/ws.txt)" -ge 2 ]'
  cat out/ws.txt | tr '\n' ' '; echo; cat out/sse.txt
  waitfor '! kill -0 $PID 2>/dev/null'; tail -n 1 out/app.log
  ```
