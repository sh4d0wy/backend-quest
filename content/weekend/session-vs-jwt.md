---
question: "The app has web, mobile and partner clients, and the API runs on eight servers. Do you keep logins in a shared session store or in signed tokens? A customer reports a stolen phone: how fast can you cut that device off, and what does each design cost you? What do you put in the token, and what never?"
---

You will replace the opaque login token with a signed JWT you build by hand. Read [Session vs JWT Authentication](/chapters/session-vs-jwt) first. The "who is this?" function from the previous task is the only code that should change.

### What to build

- `POST /auth/login` now returns `{ "token": "<jwt>" }`. The JWT is HS256, built with `node:crypto` only (no package). Claims: `sub` (user id), `iat`, `exp`, `jti` (random id). Never put the email, role or password in it.
- The signing secret comes from the environment variable `JWT_SECRET`. If it is not set, generate a random one at start and print a warning (tokens then die at restart). Never write a default secret in the code.
- The lifetime is a setting, `ACCESS_TOKEN_TTL_SECONDS`, default 900.
- Verify in this order: three parts, header `alg` is exactly `HS256`, signature with a timing safe comparison, `exp` in the future. Anything else is `401`.
- `POST /auth/logout` (it now needs a login, like the routes in the first auth task) makes the current token invalid at once. A JWT has no server state, so keep a small denylist of `jti` values until their `exp`, and remove old entries. Write one line in your notes file about what the denylist does to the "stateless" advantage.

All earlier checks keep using `acurl`; they only need a fresh `TOKEN` (the helpers from the first auth task are unchanged).

### Done when

- [ ] The token has three parts. The payload shows `sub`, a future `exp` and a `jti`, and nothing like a password or email. Two logins give two different tokens (the last line prints `different`). Expected: the claims, then `different`:

  ```bash
  node -p 'JSON.stringify(JSON.parse(Buffer.from(process.argv[1].split(".")[1],"base64url")))' "$TOKEN"
  [ "$(login alice)" != "$(login alice)" ] && echo different
  ```
- [ ] A token with a changed payload and a token with `alg` set to `none` both return `401` (the loop prints `401` twice). Expected: `401`, `401`:

  ```bash
  BAD=$(node -e 'const [h,p,s]=process.argv[1].split("."); const j=JSON.parse(Buffer.from(p,"base64url")); j.sub="bob"; console.log([h,Buffer.from(JSON.stringify(j)).toString("base64url"),s].join("."))' "$TOKEN")
  NONE=$(node -e 'const e=o=>Buffer.from(JSON.stringify(o)).toString("base64url"); const [,p]=process.argv[1].split("."); console.log(e({alg:"none",typ:"JWT"})+"."+p+".")' "$TOKEN")
  for T in "$BAD" "$NONE"; do curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T" localhost:3000/v1/bookings; done
  ```
- [ ] Start the server with `ACCESS_TOKEN_TTL_SECONDS=2` and run this: the first call prints `401`, the second `200`. Expected: `401`, `200`:

  ```bash
  T=$(login alice)
  sleep 3
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T" localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $(login alice)" localhost:3000/v1/bookings
  ```
- [ ] Logout returns `204` and kills that token only (`204`, `401`, `200`). Expected: `204`, `401`, `200`:

  ```bash
  TOKEN=$(login alice)
  OTHER=$(login alice)
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/auth/logout
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $OTHER" localhost:3000/v1/bookings
  ```
