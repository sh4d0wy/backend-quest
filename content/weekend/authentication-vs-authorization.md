---
question: "A customer opens a booking link a friend shared in a chat. Organizers, ops staff and partner systems also use the API. Where do you check who someone is, and where what they may do? Which status codes do you return, and how do you stop a customer from reading someone else's booking by guessing ids?"
---

You will add login and make every booking belong to a user. Read [Authentication vs Authorization](/chapters/authentication-vs-authorization) first. The next auth tasks swap the token format, so keep "who is this?" in one function and "may they?" in another.

### What to build

**Users.** A `users` repository (same async interface). The seed creates two customers with fixed ids `alice` and `bob`, emails `alice@example.com` and `bob@example.com`, and one shared password from the environment variable `SEED_PASSWORD` (no default). A later task hashes it. For now keep it in a field you will replace.

**Login.** `POST /auth/login` with `{ "email", "password" }` returns `{ "token": "..." }`. Use a random opaque token kept in memory for now. A wrong password and an unknown email return the same `401` and the same body.

**Which routes need a login.** Decide this once, here. Later tasks keep to it.

| Public (no login) | Needs login |
|-------------------|-------------|
| `GET` on events, venues, shows and seats, `GET /openapi.yaml`, `POST /graphql`, gRPC, `/ws/shows/{id}`, `GET /shows/{id}/changes`, `POST /webhooks/payments` (it has its own signature), `/auth/login`, `/internal/version-usage` (changed in the RBAC task) | everything under `/bookings` (also `/v1` and `/v2`), `POST /events`, `POST /shows`, the sales stream |

An invalid token on a public route is ignored. On a route that needs a login, a missing or invalid token returns `401` with `WWW-Authenticate: Bearer`.

**Ownership.** `Booking` gets a `userId`, taken from the token, never from the body (your validation already rejects unknown fields). `GET /bookings` lists only the caller's bookings. Reading, confirming or cancelling someone else's booking returns `404`, so a guessed id tells nothing. Pick that policy and write why in your notes file.

**Client identity.** The rate limit key and the idempotency key scope are now the user when the caller is logged in. Otherwise they stay the `X-Client-Id` header or the IP address. Give each kind its own prefix that a client cannot choose: `user:<id>`, `header:<value>`, `ip:<address>` (and `key:<id>` later). Without prefixes, anyone could send `X-Client-Id: alice` and use up alice's limit.

**How you run the earlier checks from now on.** Set these in your shell (they work in bash and zsh; `SEED_PASSWORD` must also be set when you start the server). `node` is only used to read the JSON. `$EVENT`, `$SHOW` and `$VENUE` are ids of seeded data, used in the checks. Don't paste comments after commands in zsh:

```bash
export SEED_PASSWORD=local-only-pw-1
field() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).$1"; }
first() { node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); (j.items||j)[0].id"; }
login() { curl -s localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"$1@example.com\",\"password\":\"$SEED_PASSWORD\"}" | field token; }
acurl() { curl -H "Authorization: Bearer $TOKEN" "$@"; }
setup() { TOKEN=$(login alice); EVENT=$(curl -s localhost:3000/v1/events | first); SHOW=$(curl -s localhost:3000/v1/events/$EVENT/shows | first); VENUE=$(curl -s localhost:3000/v1/venues | first); }
setup
```

The token dies when the server restarts (your data is in memory) and, from the next task, after 15 minutes. On an unexpected `401`, run `TOKEN=$(login alice)` again. After a restart, run `setup` again (it also reads the ids again, which can change at a restart). Do not run `setup` in between: the newest event may be one you created, and it has no show.

In every earlier check, use `acurl` instead of `curl` for the calls that need a login (anything under `/bookings`, `POST /events`, `POST /shows`, the sales stream). Add the `Authorization` header to the `xargs -P` command in the idempotency check by hand. The `check:spec` script from the OpenAPI task now logs in first. Update `openapi.yaml` too: a bearer `securitySchemes` entry, `security` and a `401` response on the protected operations, `userId` on `Booking`, and `POST /auth/login`.

### Done when

Run the checks of this task in order, on one freshly started server, after `setup`: later checks use `$BOOKING` and `$BOB` from earlier ones.

- [ ] A missing token and a nonsense token return `401` with `WWW-Authenticate: Bearer` on a protected route, while a public route ignores the nonsense token (`200`). Expected: `401`, `401`, `200`:

  ```bash
  curl -i -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  curl -i -H 'Authorization: Bearer nonsense' localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' -H 'Authorization: Bearer nonsense' localhost:3000/v1/events
  ```
- [ ] A wrong password and an unknown email return identical `401` responses. Alice's booking has `userId` `alice`. Expected: `401`, `401`, `alice`:

  ```bash
  curl -s -w ' %{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"alice@example.com","password":"nope"}'
  curl -s -w ' %{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"zed@example.com","password":"nope"}'
  BOOKING=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\",\"A2\"]}" | field id)
  acurl -s localhost:3000/v1/bookings/$BOOKING | field userId
  ```
- [ ] With bob's token, `GET` and `DELETE` on alice's booking return `404`, her list does not show it to him, and her seat stays `held`. Expected: `404`, `404`, then the list without her booking, then the seat map with `A1` `held`:

  ```bash
  BOB=$(login bob)
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $BOB" localhost:3000/v1/bookings/$BOOKING
  curl -s -o /dev/null -w '%{http_code}\n' -X DELETE -H "Authorization: Bearer $BOB" localhost:3000/v1/bookings/$BOOKING
  curl -s -H "Authorization: Bearer $BOB" localhost:3000/v1/bookings; echo
  curl -s localhost:3000/v1/shows/$SHOW/seats
  ```
- [ ] Bob sending `"userId":"alice"` in a booking body gets `422` (first line). The same `Idempotency-Key` from alice and from bob creates two different bookings (two different ids). Expected: `422`, then two different ids:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H "Authorization: Bearer $BOB" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B1\"],\"userId\":\"alice\"}"
  acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H 'Idempotency-Key: k1' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B2\"]}" | field id
  curl -s -X POST localhost:3000/v1/bookings -H "Authorization: Bearer $BOB" -H 'content-type: application/json' -H 'Idempotency-Key: k1' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B3\"]}" | field id
  ```
- [ ] The checks of the earlier tasks pass again when run with `acurl` as described, including `npm run check:spec`.
