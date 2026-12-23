---
question: "Marketing wants dynamic pricing on sale day for 10% of users first, and wants it off in one second if people complain. How do you ship code without releasing it? How does a percentage rollout give the same user the same answer every time, and what happens to a flag that nobody removes after the launch?"
---

You will add a small feature flag system, put a pricing rule behind a flag, and roll it out by percentage, all without a deploy. This is a stretch task. It needs roles from the RBAC task (the flag routes are for the admin). Read [Feature Flags](/chapters/feature-flags) first.

### What to build

**1. `src/flags.js`** with `isEnabled(name, { userId })`. Flags are loaded from `flags.json` (the defaults, read at start) as `{ "<name>": { "enabled": false, "percent": 100 } }`. The rule:

- `enabled: false` means off for everyone.
- With `enabled: true`, a user is in when their bucket is below `percent`. The bucket is a number 0 to 99 from a stable hash of the flag name and the user id (for example the first 4 bytes of SHA-256 of `name:userId`, modulo 100). The same user always gets the same answer for the same flag and percent, and raising `percent` only adds users, never removes one. Putting the flag name in the hash gives each flag a different set of users.
- No `userId` (anonymous): in only when `percent` is 100.
- An unknown flag is off.

**2. Operator routes** (the admin login, others get `403`, no login `401`), changes apply to the next request and are kept in memory only (a restart goes back to `flags.json`):

- `GET /internal/flags` lists every flag with its `enabled` and `percent`.
- `PUT /internal/flags/{name}` with `{ "enabled": true, "percent": 20 }` changes it. An unknown flag answers `404`, a `percent` that is not an integer from 0 to 100 answers `400`.
- `GET /internal/flags/{name}?userId=u1` answers `{ "name": "dynamic-pricing", "enabled": true }`, the result of `isEnabled` for that user.

**3. The first flag, `dynamic-pricing`** (default `enabled: false`, `percent: 100`). When the flag is on for the booking's user and fewer than 20% of the show's seats are free (strictly: `free / total < 0.2`, counted before this booking, with `total` the seats of the venue), a new booking costs 10% more: `totalCents = Math.round(priceCents * seatCount * 1.1)`. In every other case it is `priceCents * seatCount`. The price shown by `GET /v1/shows/{id}` does not change.

Write a short test for `isEnabled` (stable, monotonic, off by default). In your notes: who removes a flag, and when.

Earlier checks do not change.

### Done when

Restart with `RESET_DB=1 node src/app.js` and run `setup`. Define the helper that books a fresh show one seat at a time and checks every price against the rule (`on` or `off` is what you expect from the flag):

```bash
price_check() { S=$(newshow); TOKEN=$TOKEN S=$S VENUE=$VENUE MODE=$1 node -e '
(async () => {
  const base = "http://localhost:3000/v1", H = { authorization: "Bearer " + process.env.TOKEN, "content-type": "application/json" };
  const v = await (await fetch(base + "/venues/" + process.env.VENUE)).json();
  const price = (await (await fetch(base + "/shows/" + process.env.S)).json()).priceCents;
  const ids = []; for (let r = 0; r < v.rows; r++) for (let n = 1; n <= v.seatsPerRow; n++) ids.push(String.fromCharCode(65 + r) + n);
  const bad = [];
  for (let i = 0; i < ids.length; i++) {
    const b = await (await fetch(base + "/bookings", { method: "POST", headers: H, body: JSON.stringify({ showId: process.env.S, seatIds: [ids[i]] }) })).json();
    const low = (ids.length - i) / ids.length < 0.2;
    const want = process.env.MODE === "on" && low ? Math.round(price * 1.1) : price;
    if (b.totalCents !== want) bad.push(ids[i] + ":" + b.totalCents + "!=" + want);
  }
  console.log(bad.length ? "bad " + bad.join(",") : "ok");
})();'; }
```

- [ ] With the default flag nothing changes, and only the admin can read or change flags. Expected: `ok`, then `401 403 200`:

  ```bash
  price_check off
  echo $(curl -s -o /dev/null -w '%{http_code}' localhost:3000/internal/flags) $(acurl -s -o /dev/null -w '%{http_code}' localhost:3000/internal/flags) $(xcurl -s -o /dev/null -w '%{http_code}' localhost:3000/internal/flags)
  ```
- [ ] Turning the flag on changes the price of the last seats only, and turning it off changes it back, with no restart. Expected: `ok`, `ok`:

  ```bash
  xcurl -s -o /dev/null -X PUT localhost:3000/internal/flags/dynamic-pricing -H 'content-type: application/json' -d '{"enabled":true,"percent":100}'
  price_check on
  xcurl -s -o /dev/null -X PUT localhost:3000/internal/flags/dynamic-pricing -H 'content-type: application/json' -d '{"enabled":false,"percent":100}'
  price_check off
  ```
- [ ] A percentage rollout is stable and only grows. Over 500 user ids at 20% the count is between 70 and 130, asking twice gives the same users, and every user of 20% is still in at 40%. Then 0% gives nobody and 100% gives everybody. Expected: `true true true 0 500`:

  ```bash
  XT=$(login admin) node -e '
  (async () => {
    const H = { authorization: "Bearer " + process.env.XT, "content-type": "application/json" }, U = "http://localhost:3000/internal/flags/dynamic-pricing";
    const set = p => fetch(U, { method: "PUT", headers: H, body: JSON.stringify({ enabled: true, percent: p }) });
    const on = async () => { const r = []; for (let i = 1; i <= 500; i++) { const j = await (await fetch(U + "?userId=u" + i, { headers: H })).json(); if (j.enabled) r.push(i); } return r; };
    await set(20); const a = await on(), a2 = await on(); await set(40); const b = await on();
    await set(0); const z = await on(); await set(100); const f = await on();
    await fetch(U, { method: "PUT", headers: H, body: JSON.stringify({ enabled: false, percent: 100 }) });
    console.log([a.length >= 70 && a.length <= 130, JSON.stringify(a) === JSON.stringify(a2), a.every(x => b.includes(x)) && b.length > a.length, z.length, f.length].join(" "));
  })();'
  ```
- [ ] Bad input is refused and the list shows the flag. Expected: `404 400 true`:

  ```bash
  echo $(xcurl -s -o /dev/null -w '%{http_code}' -X PUT localhost:3000/internal/flags/no-such-flag -H 'content-type: application/json' -d '{"enabled":true,"percent":10}') $(xcurl -s -o /dev/null -w '%{http_code}' -X PUT localhost:3000/internal/flags/dynamic-pricing -H 'content-type: application/json' -d '{"enabled":true,"percent":150}') $(xcurl -s localhost:3000/internal/flags | grep -q dynamic-pricing && echo true)
  ```
