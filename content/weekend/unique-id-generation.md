---
question: "Several app servers create bookings at the same time and each must mint an id with no central counter. Why not auto-increment, why is a random id bad for a database index, and what is in a Snowflake id? What happens when two servers share a worker number, when the clock jumps back, or when one server needs more than 4096 ids in a millisecond? How would you make ids that sort by time?"
---

You will write a Snowflake id generator, test it with a fake clock for the hard cases, and use it for new bookings on two instances. Read [Unique ID Generation (Snowflake, UUID)](/chapters/unique-id-generation) first. This task needs two instances of the app (the scaling task).

### What to build

**1. The generator, `src/ids.js`.** `createIdGenerator({ workerId = 0, now = Date.now })` returns an object with `next()` that returns a new id as a **decimal string** (ids are bigger than what a JavaScript number holds exactly, so use `BigInt` inside). The 63 bits of an id are, from the top:

- 41 bits: milliseconds since `2026-01-01T00:00:00.000Z`,
- 10 bits: the worker id (0 to 1023),
- 12 bits: a sequence number, counting from 0 in each millisecond.

So `id = (ms << 22) | (workerId << 12) | sequence`. A `workerId` that is not an integer from 0 to 1023 throws when the generator is created. When more than 4096 ids are asked for in one millisecond, `next()` waits for the next millisecond (it keeps reading `now()`). When `now()` returns a time before the last one used, `next()` either waits until the clock catches up or throws a clear error. Your choice, written in the notes file with the reason. `now` is a parameter so a test can control the time.

**2. Use it.** `ID_STRATEGY=short|snowflake` (default `short`, the current 8 character ids) decides how new bookings are named. `WORKER_ID` (default `0`) is the worker id of this process. Only bookings change, existing ids and other entities keep theirs. Everything that takes a booking id keeps working with both kinds (they are strings).

In your notes file write how you would give every instance its worker id in a real deployment (and what breaks when two share one).

### Done when

The unit checks need no server. The helper `ig` runs a snippet with `createIdGenerator` in scope:

```bash
ig() { node --input-type=module -e "const { createIdGenerator } = await import('./src/ids.js'); const E = Date.parse('2026-01-01T00:00:00.000Z'); $1"; }
```

- [ ] The layout of the bits, with a fake clock fixed at 1000 ms after the epoch. Worker 0: the first id is `4194304000` (1000 times 2 to the 22nd), the second `4194304001`. Worker 5 adds `5 * 4096`. Ids are strings of digits. The worker id is limited to 10 bits: 1023 works, and 1024, -1 and 1.5 throw when the generator is created. Expected: `4194304000 4194304001 4194324480 true`, then `true true`:

  ```bash
  ig "const t = () => E + 1000; const g = createIdGenerator({ workerId: 0, now: t }); const h = createIdGenerator({ workerId: 5, now: t }); const a = g.next(), b = g.next(), c = h.next(); console.log(a, b, c, typeof a === 'string' && /^[0-9]+$/.test(a))"
  ig "const ok = createIdGenerator({ workerId: 1023 }).next(); let threw = 0; for (const w of [1024, -1, 1.5]) { try { createIdGenerator({ workerId: w }); } catch { threw++; } } console.log(typeof ok === 'string', threw === 3)"
  ```
- [ ] After 4096 ids in one millisecond the sequence is used up, and the next id is in the next millisecond with the sequence back at 0 (the fake clock moves on after many reads, so a generator that waits can leave its loop). Expected: `true true`:

  ```bash
  ig "let calls = 0; const now = () => E + 1000 + Math.floor(calls++ / 50000); const g = createIdGenerator({ workerId: 0, now }); const ids = Array.from({ length: 4097 }, () => BigInt(g.next())); console.log(new Set(ids).size === 4097, ids[4096] === ids[0] + (1n << 22n))"
  ```
- [ ] A clock that goes backwards never produces a duplicate or an older id: the generator waits or throws (both are accepted here). With the real clock, 20000 ids are all different and grow strictly. Expected: `true`, then `true`:

  ```bash
  ig "let calls = 0; const now = () => calls++ === 0 ? E + 10 : (calls < 5000 ? E + 5 : E + 10); const g = createIdGenerator({ workerId: 0, now }); const first = BigInt(g.next()); let ok; try { ok = BigInt(g.next()) > first; } catch { ok = true; } console.log(ok)"
  ig "const g = createIdGenerator({ workerId: 3 }); let prev = -1n, ok = true; for (let i = 0; i < 20000; i++) { const id = BigInt(g.next()); if (id <= prev) ok = false; prev = id; } console.log(ok)"
  ```
- [ ] Two instances with different worker ids create 1000 bookings together and no id repeats. Start `ID_STRATEGY=snowflake WORKER_ID=1 JWT_SECRET_FILE=out/secrets/jwt_secret RESET_DB=1 node src/app.js`. In another terminal, run `RESET_DB= PORT=3001 GRPC_PORT=50052 ID_STRATEGY=snowflake WORKER_ID=2 JWT_SECRET_FILE=out/secrets/jwt_secret node src/app.js` (both with the key file of the scaling task), then run `setup`. The script creates a booking on one instance, cancels it, and does the same on the other, 500 times each, and checks: all ids are unique decimal strings; the time part never goes down in the order of creation and is within a minute of now; the worker part says which instance made it. Expected: `1000 true true true`:

  ```bash
  TOKEN="$TOKEN" SHOW="$SHOW" node -e "
  (async () => {
    const E = Date.parse('2026-01-01T00:00:00.000Z'), ids = [];
    for (let i = 0; i < 1000; i++) {
      const port = i % 2 ? 3001 : 3000;
      const h = { authorization: 'Bearer ' + process.env.TOKEN, 'content-type': 'application/json' };
      const r = await fetch('http://localhost:' + port + '/v1/bookings', { method: 'POST', headers: h, body: JSON.stringify({ showId: process.env.SHOW, seatIds: ['A1'] }) });
      const id = (await r.json()).id;
      await fetch('http://localhost:' + port + '/v1/bookings/' + id, { method: 'DELETE', headers: h });
      ids.push({ id, port });
    }
    const big = ids.map((x) => BigInt(x.id));
    const ms = big.map((b) => Number(b >> 22n));
    console.log(new Set(ids.map((x) => x.id)).size,
      ids.every((x) => /^[0-9]+\$/.test(x.id)) && ms.every((m, i) => i === 0 || m >= ms[i - 1]) && Math.abs(E + ms[999] - Date.now()) < 60000,
      ids.every((x, i) => Number((big[i] >> 12n) & 1023n) === (x.port === 3000 ? 1 : 2)),
      big.every((b) => b < (1n << 63n)));
  })();
  "
  ```
- [ ] The default has not changed. Restart with `RESET_DB= node src/app.js` (no `ID_STRATEGY`), run `setup`. A new booking has an 8 character id. Expected: `true`:

  ```bash
  bkid() { acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B1\"]}" | field id; }
  bkid | grep -Eq '^.{8}$' && echo true
  ```
