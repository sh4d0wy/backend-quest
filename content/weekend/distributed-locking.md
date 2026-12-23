---
question: "Unpaid bookings must release their seats after a few minutes, and you run several app servers. If every server runs the cleanup, what goes wrong? How do you make exactly one run it, what happens when that server freezes for a minute and wakes up, and why is a lock with a timeout not safe on its own? What do you do when Redis is down?"
---

You will write a small Redis lock with a lease and a fencing number, and use it so that only one of several app instances sweeps expired holds at a time. Read [Distributed Locking](/chapters/distributed-locking) first. This task needs Redis (container `ticketing-redis` on port 6380, the helper `rcli` and `REDIS_URL=redis://localhost:6380` from the Redis task), two instances of the app (the scaling task) and the domain events.

### What to build

**1. The lock, `src/lock.js`.** Using your Redis connection:

- `acquire(key, ttlMs)` sets the key `tk:lock:<key>` with `SET ... NX PX ttlMs` and a random token as the value. It returns `null` when somebody else holds it, otherwise `{ key, token, fence }`, where `fence` is a number from `INCR tk:fence:<key>`: it grows by one at every successful acquisition, so a later holder always has a bigger number than an earlier one.
- `renew(lock, ttlMs)` extends the lease, but only if the stored value is still this lock's token (one Lua script, compare and `PEXPIRE`), and returns whether it did.
- `release(lock)` deletes the key, but only if the stored value is this lock's token (one Lua script, compare and delete). A holder whose lease has expired must not be able to free the lock of the next holder.
- `withLock(key, ttlMs, fn)` runs `fn(lock)` when it acquires, releases afterwards, also when `fn` throws, and does not run `fn` when the lock is taken.

**2. The hold sweeper.** A background job on every instance. `HOLD_TTL_SECONDS` is how long a `pending` booking may hold its seats; unset (the default) means the job is off, exactly today's behaviour. Every `SWEEP_INTERVAL_MS` (default `5000`) it cancels the `pending` bookings older than that (status `cancelled`, seats free again) and publishes the event `booking.cancelled` with `reason: "expired"`. With `REDIS_URL` set, only the instance that holds the lock `sweeper` sweeps. It takes the lock with a lease of `LEASE_TTL_MS` (default `10000`) and keeps it: on every tick the holder renews the lease and sweeps, the others count the tick as skipped. A holder whose renew fails stops sweeping at once. If the holder dies, nobody renews, the lease runs out and another instance takes over. Without `REDIS_URL` the job runs on every instance without a lock (fine for one instance, and you write that down).

**3. See it.** `GET /internal/sweeper` (the operator login) returns this instance's `{"runs":<sweeps done>,"skipped":<ticks it did not hold the lock>,"holder":<true while this instance holds the lock>}`.

In your notes file explain, with the fencing number, why a lease alone is not safe: what happens when the holder pauses longer than the lease and then writes, and what the thing it writes to must check.

### Done when

Redis must be running (`docker start ticketing-redis` if it is stopped). Start the first instance with `JWT_SECRET_FILE=out/secrets/jwt_secret REDIS_URL=redis://localhost:6380 HOLD_TTL_SECONDS=1 SWEEP_INTERVAL_MS=200 LEASE_TTL_MS=2000 RESET_DB=1 node src/app.js` (the reset also empties Redis). In another terminal, run `JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB= PORT=3001 GRPC_PORT=50052 REDIS_URL=redis://localhost:6380 HOLD_TTL_SECONDS=1 SWEEP_INTERVAL_MS=200 LEASE_TTL_MS=2000 node src/app.js`. Run `setup` (both instances use the key file of the scaling task, so a token works on both). The helpers: `bk` creates a booking of one seat, `st` prints the status of a booking, `holders` prints how many of the two instances say they hold the lock, `confirm` confirms a booking through the payment webhook:

```bash
bk() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$1\"]}"; }
st() { acurl -s localhost:3000/v1/bookings/$1 | field status; }
ADMIN=$(login admin)
holders() { for P in 3000 3001; do curl -s -H "Authorization: Bearer $ADMIN" localhost:$P/internal/sweeper | field holder; done | grep -c true; }
confirm() { BODY="{\"id\":\"evt_$1\",\"type\":\"payment.succeeded\",\"bookingId\":\"$1\",\"amountCents\":$2}"; SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}'); curl -s -o /dev/null -X POST localhost:3000/webhooks/payments -H 'content-type: application/json' -H "X-Signature: sha256=$SIG" --data-raw "$BODY"; }
```

- [ ] The lock itself: the second acquire is refused, a later holder has a bigger fence, and a holder whose lease expired cannot free the lock of the next one. Needs no server, only Redis (the key is new at every run, so a lease left by an earlier run cannot disturb it). Expected: `true true`, `true`, `true`:

  ```bash
  REDIS_URL=redis://localhost:6380 node --input-type=module -e "
  const { acquire, release } = await import('./src/lock.js');
  const k = 't' + Date.now();
  const a = await acquire(k, 300);
  const b = await acquire(k, 300);
  console.log(a !== null, b === null);
  await new Promise((r) => setTimeout(r, 450));
  const c = await acquire(k, 5000);
  console.log(c.fence > a.fence);
  await release(a);
  console.log((await acquire(k, 5000)) === null);
  process.exit(0);
  "
  ```
- [ ] Two instances run, and exactly one of them holds the sweeper lock. Wait for it (at most 10 seconds). Expected: `1`:

  ```bash
  for i in $(seq 50); do [ "$(holders)" = 1 ] && break; sleep 0.2; done; holders
  ```
- [ ] An unpaid booking is cancelled after `HOLD_TTL_SECONDS` and its seat is free again, while a booking that was paid is left alone. The cancellation is published once, not once for each instance. Expected: `cancelled`, `confirmed`, `available`, `1`:

  ```bash
  R1=$(bk A1); ID1=$(echo "$R1" | field id)
  R2=$(bk A2); ID2=$(echo "$R2" | field id); confirm $ID2 $(echo "$R2" | field totalCents)
  for i in $(seq 50); do [ "$(st $ID1)" = cancelled ] && break; sleep 0.2; done
  st $ID1
  st $ID2
  curl -s localhost:3000/v1/shows/$SHOW/seats | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(s=>s.id==='A1').status"
  for P in 3000 3001; do curl -s -H "Authorization: Bearer $ADMIN" localhost:$P/internal/events; done | grep -o '"reason":"expired"' | grep -c .
  ```
- [ ] The holder dies and the other instance takes over after the lease. The block finds the holder, kills that process with `kill -9` (it needs `lsof`; on a machine without it find the process id some other way), waits until the survivor says it holds the lock, and then makes a booking on the survivor, which must be cancelled by it. Expected: `true`, `cancelled`:

  ```bash
  HP=$(for P in 3000 3001; do curl -s -H "Authorization: Bearer $ADMIN" localhost:$P/internal/sweeper | field holder | grep -q true && echo $P; done)
  SURV=$([ "$HP" = 3000 ] && echo 3001 || echo 3000)
  kill -9 $(lsof -ti tcp:$HP -sTCP:LISTEN)
  for i in $(seq 100); do curl -s -H "Authorization: Bearer $ADMIN" localhost:$SURV/internal/sweeper | field holder | grep -q true && break; sleep 0.2; done
  curl -s -H "Authorization: Bearer $ADMIN" localhost:$SURV/internal/sweeper | field holder
  ID3=$(curl -s -X POST localhost:$SURV/v1/bookings -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A3\"]}" | field id)
  for i in $(seq 50); do [ "$(curl -s -H "Authorization: Bearer $TOKEN" localhost:$SURV/v1/bookings/$ID3 | field status)" = cancelled ] && break; sleep 0.2; done
  curl -s -H "Authorization: Bearer $TOKEN" localhost:$SURV/v1/bookings/$ID3 | field status
  ```
- [ ] Without Redis the job still works on a single instance. Stop everything, start `HOLD_TTL_SECONDS=1 SWEEP_INTERVAL_MS=200 RESET_DB=1 node src/app.js` (no `REDIS_URL`), run `setup`. Expected: `cancelled`:

  ```bash
  ID=$(bk A1 | field id)
  for i in $(seq 50); do [ "$(st $ID)" = cancelled ] && break; sleep 0.2; done
  st $ID
  ```
