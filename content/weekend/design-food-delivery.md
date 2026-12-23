---
question: "At the interval 400 people order popcorn from their seats. An order goes placed, preparing, ready, collected, and can be cancelled only early. Who may move it, how do you stop two staff members from moving it at once, and how does the customer's phone learn about each step without asking again and again?"
---

You will add concession orders with a state machine and live status, and write the design behind it. Read [Design Food Delivery (Swiggy, Zomato)](/chapters/design-food-delivery) first. Needs `server-sent-events`. It is a stretch task.

### What to build

**1. Orders.** A new migration `concession_orders` with the table `orders(id, show_id, user_id, status, items jsonb, total_cents, created_at, updated_at)`. A fixed menu in code: `popcorn` 25000 cents, `cola` 15000 cents.

- `POST /v1/orders` (login) takes `{"showId", "items": [{"sku", "qty"}]}`, with `qty` an integer from 1 to 10 and at least one item, and returns `201` with `{id, showId, userId, status: "placed", items, totalCents}`. The total comes from the menu; a price sent by the client is ignored. An unknown `sku`, a bad `qty` or an empty list is `422`; an unknown show is `404`. `GET /v1/orders/{id}` is for the owner and staff (`404` for anybody else).
- **Staff** are the users with a new permission `orders:manage` (organizers and admin; add the row to your role table of `rbac`; the event is not checked, any venue staff may serve any order).
- `PATCH /v1/orders/{id}` with `{"status": "..."}` moves the order. The allowed moves are one **table** in the code, not a chain of `if`: `placed` to `preparing` or `cancelled`; `preparing` to `ready` or `cancelled`; `ready` to `collected`; `collected` and `cancelled` are final. Staff may make every move of the table; the owner may make only `placed` to `cancelled` (anything else of the owner is `403`). A staff move that is not in the table is `409`.
- A move is one atomic step on the row: change the status only if it still has the status that was read (`UPDATE ... WHERE id = $1 AND status = $2`, check the count of rows). Two staff members racing to move the same order: one wins, the other gets `409`. `ORDER_DELAY_MS` (default `0`) makes every move wait that long between reading the order and writing it, so the race can be reproduced.
- `GET /v1/orders/{id}/stream` (owner or staff) is an SSE stream: first an event with the current status, then one event for every change, each `data: {"id", "status", "at"}`. After a final status the server ends the stream.

**2. The document** `docs/design/food-delivery.md` with the headings of `system-design-interview-framework`. Numbers: 400 orders in a 15-minute interval is how many per second at peak, how many staff do you need at 20 seconds per order, how many open SSE connections, and what does one cost in memory? Cover why status goes by push (SSE) and what the client does after it loses the connection (it asks for the current status first), idempotency of `POST /v1/orders` against a double tap, and what changes for real delivery: dispatch (assigning a courier is the ride-matching problem), live location, the estimated time, and a state machine that is shared by three parties (customer, restaurant, courier).

Needs: container `ticketing-pg`. Restart with `ORDER_DELAY_MS=1000 RESET_DB=1 node src/app.js`. RESET_DB resets what it reset before. Earlier checks do not change.

### Done when

Run `setup` after the restart. `oscar` and `olga` are staff, `alice` is the customer.

```bash
as() { curl -s -H "Authorization: Bearer $(login $1)" "${@:2}"; }
order() { as alice -X POST localhost:3000/v1/orders -H 'content-type: application/json' -d "$1"; }
move() { as $1 -o /dev/null -w '%{http_code} ' -X PATCH localhost:3000/v1/orders/$2 -H 'content-type: application/json' -d "{\"status\":\"$3\"}"; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
```

- [ ] The server prices the order, and bad orders are refused. Alice sends two popcorn and a cola, with a price of her own in the body. Expected: `65000 placed`, then `422 422 404`:

  ```bash
  order "{\"showId\":\"$SHOW\",\"items\":[{\"sku\":\"popcorn\",\"qty\":2,\"priceCents\":1},{\"sku\":\"cola\",\"qty\":1}]}" | node -pe "const o=JSON.parse(require('fs').readFileSync(0,'utf8')); o.totalCents+' '+o.status"
  for BODY in "{\"showId\":\"$SHOW\",\"items\":[{\"sku\":\"gold\",\"qty\":1}]}" "{\"showId\":\"$SHOW\",\"items\":[]}" "{\"showId\":\"nope\",\"items\":[{\"sku\":\"cola\",\"qty\":1}]}"; do as alice -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/orders -H 'content-type: application/json' -d "$BODY"; done; echo
  ```
- [ ] The table decides who may do what. A new order: alice cannot mark it ready, staff cannot skip `preparing`, staff can start it, alice can no longer cancel it, staff can finish preparing it, and a ready order cannot be cancelled. Expected: `403 409 200 403 200 409`:

  ```bash
  O=$(order "{\"showId\":\"$SHOW\",\"items\":[{\"sku\":\"cola\",\"qty\":1}]}" | field id)
  move alice $O ready; move oscar $O ready; move oscar $O preparing; move alice $O cancelled; move oscar $O ready; move oscar $O cancelled; echo
  ```
- [ ] Two staff members moving one order at the same moment: exactly one wins. Expected: `200 409`:

  ```bash
  O2=$(order "{\"showId\":\"$SHOW\",\"items\":[{\"sku\":\"cola\",\"qty\":2}]}" | field id)
  (move oscar $O2 preparing & move olga $O2 preparing & wait) | tr ' ' '\n' | grep . | sort | tr '\n' ' '; echo
  ```
- [ ] The stream shows every step, in order, and ends by itself after the last one. Expected: `0` (curl ended on its own, not by its time limit), then `placed preparing ready collected`:

  ```bash
  O3=$(order "{\"showId\":\"$SHOW\",\"items\":[{\"sku\":\"popcorn\",\"qty\":1}]}" | field id)
  as oscar -sN -m 30 localhost:3000/v1/orders/$O3/stream > out/sse.txt & PID=$!
  waitfor "grep -q placed out/sse.txt"
  move oscar $O3 preparing >/dev/null; move oscar $O3 ready >/dev/null; move oscar $O3 collected >/dev/null
  wait $PID; echo $?
  grep '^data:' out/sse.txt | sed 's/.*"status":"\([a-z]*\)".*/\1/' | tr '\n' ' '; echo
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/food-delivery.md --mention "state machine",SSE,idempot,courier
  ```
