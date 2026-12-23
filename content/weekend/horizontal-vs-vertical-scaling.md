---
question: "Sale day: one Node process on the biggest machine you can rent is at its limit. You put three copies behind a balancer. What breaks first? List every piece of state in the server that was fine with one process and wrong with three, and say where each one goes. What stays per instance on purpose, and what does that cost you?"
---

You will run the server three times at once on one Postgres, find the state that is hidden inside one process, and move the state that must be shared out of it. Read [Horizontal vs Vertical Scaling](/chapters/horizontal-vs-vertical-scaling) first.

### What to build

**1. Run more than one copy.** From now on an extra instance is the same code with its own ports and without the reset: for the second one, `JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js` (the empty `RESET_DB=` turns the reset off for that process, so it does not wipe the database under the first one), for the third, `JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB= PORT=3002 GRPC_PORT=50053 node src/app.js`. Only the first instance (port 3000) starts with `RESET_DB=1`, and it must be up before the others. Every terminal needs your `export` line. All instances must check tokens with the same key, and a secret is never exported or typed into a command: it comes from a file (`JWT_SECRET_FILE`). The secrets task is a stretch task, so wherever your app reads `JWT_SECRET` today (`config.js` if you built that task), also read `JWT_SECRET_FILE`: the plain `JWT_SECRET` wins, otherwise read the file and strip its trailing newline. Make the file once with `mkdir -p out/secrets && printf %s local-only-jwt-secret-0123456789abcdef > out/secrets/jwt_secret` (`out/` is ignored by git), and start the first instance as `JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB=1 node src/app.js` too. From here on, every instance that has to accept the tokens of another carries this setting. Every response carries `X-Instance` (the setting `INSTANCE_ID`, default `app-<PORT>`), so you can see who answered.

**2. List the state.** In your notes file write one line for each piece of data that lives only in the memory of one process (idempotency keys, processed webhook event ids, the token denylist, refresh tokens and API keys if you built them, rate limit buckets, the change log and WebSocket connections, the sales history, ...). For each say: shared or per instance, and why. Rate limits stay per instance on purpose here (the limit becomes "per instance", and you write down what that means for the effective limit with three instances).

**3. Move the state that must be shared.** These three must give the same answer on every instance, so they move to Postgres in one new migration (named `shared_state`): idempotency keys (`idempotency_keys`), processed webhook event ids (`processed_webhook_events`) and the denylist of logged-out tokens (`jwt_denylist`). If you built refresh tokens or API keys, move them in the same migration. The repository interface does not change, only the implementation behind it. Insert with a unique key so that two instances racing on the same key cannot both win.

**4. One consumer only (optional, not checked below).** If you built the change data capture task, only one instance may run the consumer. Use a session advisory lock (`pg_try_advisory_lock`) that the consumer holds for as long as it lives, and let the others retry now and then.

Earlier checks keep using port 3000 and do not change.

### Done when

Start the three instances as described above (with the key file), run `setup` against 3000 (the checks below use the token of alice for every instance, so the instances really must share the key), and run the checks in order on a freshly reset database. The helper `bk` creates a booking on the instance of the port you give it:

```bash
bk() { acurl -s -X POST localhost:$1/v1/bookings -H "Idempotency-Key: $2" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"; }
```

- [ ] Each instance says who it is. Expected: `app-3000 app-3001 app-3002`:

  ```bash
  for P in 3000 3001 3002; do curl -s -D - -o /dev/null localhost:$P/v1/venues | tr -d '\r' | awk -F': ' 'tolower($1)=="x-instance"{print $2}'; done | paste -sd' ' -
  ```
- [ ] An idempotency key used on 3000 is replayed by 3001: the second request returns the same booking, not a seat conflict. Expected: `true`:

  ```bash
  R=$(bk 3000 k-scale-1); A=$(echo "$R" | field id); TOTAL=$(echo "$R" | field totalCents)
  B=$(bk 3001 k-scale-1 | field id)
  [ -n "$A" ] && [ "$A" = "$B" ] && echo true
  ```
- [ ] A token that logged out on 3000 is refused by 3001, while it worked there before. Expected: `200`, `204`, `401`:

  ```bash
  TOKEN=$(login alice)
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" localhost:3001/v1/bookings
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/auth/logout
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" localhost:3001/v1/bookings
  ```
- [ ] A payment webhook delivered to 3000 and then again (same event id) to 3001 is processed once. Both answer `200`, and the table has one row. Run this on the database from the start of the checks, before any other webhook. Expected: `200`, `200`, `1`:

  ```bash
  BODY="{\"id\":\"evt_scale_1\",\"type\":\"payment.succeeded\",\"bookingId\":\"$A\",\"amountCents\":$TOTAL}"
  SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}')
  for P in 3000 3001; do curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:$P/webhooks/payments -H 'content-type: application/json' -H "X-Signature: sha256=$SIG" --data-raw "$BODY"; done
  sql "SELECT count(*) FROM processed_webhook_events"
  ```
- [ ] The state really is in Postgres, so it survives a restart of the instance. Stop 3001 (Ctrl-C). In another terminal, run `JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB= PORT=3001 GRPC_PORT=50052 node src/app.js`, and replay the key of the second check against it (log in again first: the token of the third check is logged out). Expected: `true`:

  ```bash
  TOKEN=$(login alice)
  B=$(bk 3001 k-scale-1 | field id); [ -n "$A" ] && [ "$A" = "$B" ] && echo true
  ```
