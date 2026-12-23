---
question: "A load balancer must decide whether to send traffic to a server. What is the difference between liveness and readiness, what does each one check, and why must the liveness check never touch the database? What happens if a readiness check is too strict, or if it hangs? How does a deploy use it, and what about a server that is up but warming?"
---

You will give the app and the payments service two health endpoints with different jobs. Read [Health Checks](/chapters/health-checks) first. It needs the load balancer task (its probe path `LB_HEALTH_PATH`) and the migrations task.

### What to build

**1. Liveness: `GET /healthz`.** Answers `200 {"status":"ok"}` as long as the process can answer. It checks nothing else: no database, no other service. Restarting a server because the database is down would only make things worse.

**2. Readiness: `GET /readyz`.** Answers `200 {"status":"ready","checks":{...}}` when the server can do its work, otherwise `503 {"status":"unready","checks":{...}}`, where each entry of `checks` is `"ok"` or `"fail"`. It checks `database` (a `SELECT 1`) and `migrations` (every file in `MIGRATIONS_DIR` is recorded as applied). When `REDIS_URL` or `KAFKA_BROKERS` is set (from the caching and messaging tasks), it checks those too, as `redis` and `kafka`; a service that is not configured is not checked. Each check gets at most `READY_TIMEOUT_MS` (default `500`) and counts as `"fail"` after that, so a hung dependency makes readiness answer fast and `503` instead of hanging the probe.

**3. Rules for both.** They are public (no login), not rate limited, not counted by anything that limits or sheds traffic, and they live outside `/v1` (new base paths). The payments service answers `GET /healthz` and `GET /readyz` too (it has no database, so `readyz` checks nothing and answers `ready`).

**4. The balancer can use it.** The load balancer's probe works with `LB_HEALTH_PATH=/readyz` (a server that is not ready is taken out of rotation). Write in your notes file why it should not use `/healthz`, and what you would put in a Kubernetes `livenessProbe`, `readinessProbe` and `startupProbe`.

Earlier checks do not change. The default probe path of the balancer stays `/v1/venues`.

### Done when

The migrations folder is copied so the checks can add a pending file without touching your real migrations. Run the checks in order on a freshly started server: `rm -rf out/migs && mkdir -p out && cp -r db/migrations out/migs`, then `READY_TIMEOUT_MS=300 MIGRATIONS_DIR=out/migs RESET_DB=1 node src/app.js`. In another terminal, run `PAYMENTS_API_KEY=local-only-payments-key node payments/server.js`. No login is needed. Helper (`waitfor` polls a condition for at most 20 seconds):

```bash
waitfor() { for i in $(seq 100); do eval "$1" && return 0; sleep 0.2; done; return 1; }
```

- [ ] Both endpoints answer on both servers, and `readyz` lists its checks. Expected: `200 ok`, `200 ready ok ok`, then `200 200`:

  ```bash
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/healthz) $(curl -s localhost:3000/healthz | field status)"
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/readyz) $(curl -s localhost:3000/readyz | field status) $(curl -s localhost:3000/readyz | field checks.database) $(curl -s localhost:3000/readyz | field checks.migrations)"
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3300/healthz) $(curl -s -o /dev/null -w '%{http_code}' localhost:3300/readyz)"
  ```
- [ ] A migration that is not applied makes the server unready, and nothing else changes. Adding the file turns `readyz` to `503` with `migrations` failing while `healthz` stays `200`; removing it turns `readyz` back to `200`. Expected: `503 fail 200`, then `200`:

  ```bash
  echo 'SELECT 1;' > out/migs/998_pending_probe.sql
  echo "$(curl -s -o /dev/null -w '%{http_code}' localhost:3000/readyz) $(curl -s localhost:3000/readyz | field checks.migrations) $(curl -s -o /dev/null -w '%{http_code}' localhost:3000/healthz)"
  rm out/migs/998_pending_probe.sql
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/readyz
  ```
- [ ] With the database paused (`docker pause ticketing-pg`), readiness answers `503` within its timeout (the paused database never answers), liveness stays `200`, and the server recovers when the database is back. Expected: `503 fail 200`, then `200`:

  ```bash
  docker pause ticketing-pg
  echo "$(curl -s -m 5 -o /dev/null -w '%{http_code}' localhost:3000/readyz) $(curl -s -m 5 localhost:3000/readyz | field checks.database) $(curl -s -m 5 -o /dev/null -w '%{http_code}' localhost:3000/healthz)"
  docker unpause ticketing-pg
  waitfor '[ "$(curl -s -o /dev/null -w "%{http_code}" localhost:3000/readyz)" = 200 ]'; curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/readyz
  ```
- [ ] The probes are not rate limited. Restart with `RATE_BURST=2 RATE_REFILL=1 READY_TIMEOUT_MS=300 MIGRATIONS_DIR=out/migs RESET_DB=1 node src/app.js`. Twenty probes of each all answer `200`, while the catalogue is refused with `429` on the same server (so the limit is really on). Expected: `20 200 20 200`, then `true`:

  ```bash
  for P in healthz readyz; do for i in $(seq 20); do curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/$P; done | sort | uniq -c | sed 's/^ *//' | tr '\n' ' '; done; echo
  for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/venues; done | grep -q 429 && echo true
  ```
