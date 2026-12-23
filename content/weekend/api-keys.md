---
question: "A reseller, an aggregator and our own mobile app all call the booking API. Partners get API keys. How do you generate, store, show, scope, rotate and revoke them? How do you limit one partner without affecting others, and how do you find out which key made a call after a leak?"
---

You will let partners call the booking endpoints with an API key. Read [API Keys](/chapters/api-keys) first.

### What to build

- Admin only: `POST /internal/api-keys` with `{ "name", "scopes" }` returns `201` with the full key once. Scopes are `bookings:read` and `bookings:write`. `GET /internal/api-keys` lists keys: `id`, `name`, `scopes`, a short visible `prefix`, `createdAt`, `lastUsedAt`, `revoked`. `DELETE /internal/api-keys/{id}` revokes (`204`).
- The key looks like `tk_live_<8 hex id>_<random secret>`. The id is public and finds the record. The secret is 32 bytes from `crypto.randomBytes` (a plain `sha256` is only safe for a long random value like this, not for a password). Store `sha256(key)` only, never the key. Compare hashes with `crypto.timingSafeEqual`. A new `apiKeys` repository holds the records.
- A partner sends `X-API-Key: <key>`. It works only on the `/bookings` routes. `POST` and `PATCH`/`DELETE` need `bookings:write`, `GET` needs `bookings:read`; a missing scope is `403`. On a route that needs a login but is not a `/bookings` route, a valid key gets `403`. On a public route the key is ignored, as a broken key is (a partner can still read events and the seat map). Bookings made with a key belong to that key (`userId` is `key:<id>`) and only that key can read them.
- A missing key, a malformed key, a wrong secret and a revoked key all return the same `401` response as a missing login. An invalid key on a public route is ignored, as for tokens.
- The client key for the rate limit and the idempotency scope is `key:<id>`, so one partner cannot use up another partner's limit.
- Update `lastUsedAt` on every use.

From now on `xcurl` is also what you use to create and list keys.

### Done when

Run the checks in order on one freshly started server, after `setup`: later checks use `$KEY` and `$KID` from the first one. Restart only where a check says so.

- [ ] An admin creates a key (it starts with `tk_live_`). The key creates a booking and reads it, and alice gets `404` for it. Expected: `tk_live_`, `200`, `404`:

  ```bash
  R=$(xcurl -s -X POST localhost:3000/internal/api-keys -H 'content-type: application/json' -d '{"name":"reseller","scopes":["bookings:read","bookings:write"]}')
  KEY=$(echo "$R" | field key)
  KID=$(echo "$R" | field id)
  echo "$KEY" | cut -c1-8
  BK=$(curl -s -X POST localhost:3000/v1/bookings -H "X-API-Key: $KEY" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}" | field id)
  curl -s -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $KEY" localhost:3000/v1/bookings/$BK
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings/$BK
  ```
- [ ] A read-only key reads (`200`) but cannot write (`403`). A valid key gets `403` on a route that needs a login but is not a booking route, and is ignored (`200`) on a public route. Expected: `200`, `403`, `403`, `200`:

  ```bash
  RO=$(xcurl -s -X POST localhost:3000/internal/api-keys -H 'content-type: application/json' -d '{"name":"ro","scopes":["bookings:read"]}' | field key)
  curl -s -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $RO" localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H "X-API-Key: $RO" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A2\"]}"
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H "X-API-Key: $KEY" -H 'content-type: application/json' -d '{"title":"x","category":"movie"}'
  curl -s -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $KEY" localhost:3000/v1/events
  ```
- [ ] The list shows `lastUsedAt` for the key you used, and contains neither a key nor a hash (the two counts are `0`). A unit test asserts that no repository holds the full key. Expected: the list, then `0`, `0`:

  ```bash
  xcurl -s localhost:3000/internal/api-keys; echo
  xcurl -s localhost:3000/internal/api-keys | grep -c -F "$KEY"
  xcurl -s localhost:3000/internal/api-keys | grep -ci hash
  ```
- [ ] A wrong secret, the text `nope` and no header return identical `401` bodies. After the revoke (`204`) the key returns `401` on the very next call. Expected: three `401` lines, `204`, `401`:

  ```bash
  for K in "${KEY%_*}_wrongwrongwrongwrongwrongwrongwrongwrongwrong" nope; do curl -s -w ' %{http_code}\n' -H "X-API-Key: $K" localhost:3000/v1/bookings; done
  curl -s -w ' %{http_code}\n' localhost:3000/v1/bookings
  xcurl -s -o /dev/null -w '%{http_code}\n' -X DELETE localhost:3000/internal/api-keys/$KID
  curl -s -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $KEY" localhost:3000/v1/bookings
  ```
- [ ] Restart the server with the default rate limits and run `setup` again. 8 quick `POST /v1/bookings` calls with one key: the first 5 are not `429` and the 8th is. Alice is still not limited (`201`). Expected: `201 201 201 201 201 429 429 429`, then `201`:

  ```bash
  KEY=$(xcurl -s -X POST localhost:3000/internal/api-keys -H 'content-type: application/json' -d '{"name":"r2","scopes":["bookings:write"]}' | field key)
  for S in A1 A2 A3 A4 A5 B1 B2 B3; do curl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/bookings -H "X-API-Key: $KEY" -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$S\"]}"; done; echo
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"C1\"]}"
  ```
