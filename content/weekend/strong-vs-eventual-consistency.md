---
question: "An organizer opens the sales dashboard right after a customer paid and does not see the payment. How do you explain it, and what are your options: always read the leader, read the follower, or something in between? Which levels exist between strong and eventual, which one does the organizer need, and which one does the public event list need?"
---

You will give one endpoint three consistency levels and watch each of them answer differently on the same data. Read [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency) first. This task needs the follower of the replication task (container `ticketing-pg-r1` on port 5441, 2 second apply delay) and the organizer login and ownership rules of the access control tasks.

### What to build

`GET /v1/events/{id}/stats?consistency=strong|session|eventual` for the organizer who owns the event (permission `sales:read`; a customer gets `403`). It returns:

```json
{ "bookings": 1, "confirmed": 1, "confirmedCents": 20000, "consistency": "strong", "servedBy": "leader" }
```

`bookings` counts the bookings of the event that are not `cancelled`, `confirmed` those with status `confirmed`, `confirmedCents` the sum of their `totalCents`. The three levels differ only in which database answers:

- `strong`: always the leader. This is the default when the parameter is missing.
- `eventual`: always the follower (`servedBy: "follower"`), whatever its age.
- `session`: the follower only when the request carries `X-Read-After: <LSN>` (the value of `X-Write-LSN` from an earlier write response, as in the replication task) and the follower has replayed at least that far (`pg_last_wal_replay_lsn()`). Otherwise the leader. Without the header, the leader.

Any other value of `consistency` is `400`. Without `READ_DATABASE_URL` every level is answered by the leader (and says `leader`). Write in your notes file which of your other endpoints would accept each level.

### Done when

Start the server with `READ_DATABASE_URL=postgres://postgres:pw@localhost:5441/ticketing RESET_DB=1 node src/app.js`, run `setup`. The helpers: `caught-up` waits until the follower has replayed everything, `stats` prints the answer of one request in short form (extra arguments go to curl), and `confirm` confirms a booking through the signed payment webhook of the webhook task:

```bash
caught-up() { L=$(sql "SELECT pg_current_wal_lsn()"); for i in $(seq 50); do [ "$(fsql "SELECT pg_last_wal_replay_lsn() >= '$L'::pg_lsn")" = t ] && return; sleep 0.2; done; echo not-caught-up; }
stats() { ocurl -s "localhost:3000/v1/events/$EVENT/stats?consistency=$1" "${@:2}" | node -pe "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); [s.consistency,s.servedBy,s.bookings,s.confirmed].join(' ')"; }
confirm() { BODY="{\"id\":\"evt_$1\",\"type\":\"payment.succeeded\",\"bookingId\":\"$1\",\"amountCents\":$2}"; SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}'); curl -s -o /dev/null -X POST localhost:3000/webhooks/payments -H 'content-type: application/json' -H "X-Signature: sha256=$SIG" --data-raw "$BODY"; }
```

The event of `setup` has no bookings yet. First pause the follower's replay (`pg_wal_replay_pause()`): the 2 second apply delay alone would make the first check depend on how fast you paste, a paused follower stays behind for as long as you like. Then make a booking, confirm it, and keep the position of the first write:

```bash
caught-up
fsql "SELECT pg_wal_replay_pause()" >/dev/null
acurl -s -D h.txt -o b.json -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\"]}"
B=$(field id < b.json); TOTAL=$(field totalCents < b.json); LSN=$(grep -i '^x-write-lsn' h.txt | awk '{print $2}' | tr -d '\r')
confirm $B $TOTAL
```

- [ ] Right after the write, the levels disagree. The leader has the booking, the follower (replay paused) does not, and a session read whose position the follower has not reached goes to the leader. On the leader `confirmedCents` is the booking total. Expected: `strong leader 1 1`, `eventual follower 0 0`, `session leader 1 1`, then `true`:

  ```bash
  stats strong
  stats eventual
  stats session -H "X-Read-After: $LSN"
  ocurl -s "localhost:3000/v1/events/$EVENT/stats?consistency=strong" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).confirmedCents === Number('$TOTAL')"
  ```
- [ ] After you resume the follower's replay and it has caught up, all levels agree, and the session read is now allowed to use the follower. Expected: `eventual follower 1 1`, `session follower 1 1`:

  ```bash
  fsql "SELECT pg_wal_replay_resume()" >/dev/null
  caught-up
  stats eventual
  stats session -H "X-Read-After: $LSN"
  ```
- [ ] The default is strong, a missing position falls back to the leader, a bad level is refused, and a customer is not allowed to read the stats. Expected: `strong leader 1 1`, `session leader 1 1`, `400`, `403`:

  ```bash
  ocurl -s "localhost:3000/v1/events/$EVENT/stats" | node -pe "const s=JSON.parse(require('fs').readFileSync(0,'utf8')); [s.consistency,s.servedBy,s.bookings,s.confirmed].join(' ')"
  stats session
  ocurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/events/$EVENT/stats?consistency=bogus"
  acurl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/events/$EVENT/stats"
  ```
- [ ] Without a follower every level is answered by the leader. Restart with `RESET_DB= node src/app.js` (data is kept), run `setup`, and read the booking of this event. Expected: `leader leader leader`:

  ```bash
  for L in strong session eventual; do ocurl -s "localhost:3000/v1/events/$EVENT/stats?consistency=$L" | field servedBy; done | paste -sd' ' -
  ```
