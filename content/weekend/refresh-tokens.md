---
question: "A customer stays logged in on the phone for months, but a stolen access token must stop working within minutes. How do you design access and refresh tokens, where does each live on web and mobile, and what do you store on the server? How do you notice that a refresh token was stolen and replayed?"
---

You will make access tokens short and add rotating refresh tokens. Read [Refresh Tokens](/chapters/refresh-tokens) first.

### What to build

- `POST /auth/login` (and the provider callback) now returns `{ "token", "refreshToken", "expiresIn" }`. `token` is still the access JWT, so all earlier checks keep working.
- A refresh token is `<familyId>.<secret>`. Both parts are random (`crypto.randomUUID()` for the family, 32 random bytes for the secret): a guessable family id would let anyone revoke other people's logins through reuse detection. One login starts one family. Store in a new repository, `refreshTokens`, only `sha256(secret)` for the current token, with the user id, an expiry and a `revoked` flag. Never store the secret.
- `POST /auth/refresh` with `{ "refreshToken" }` needs no access token. It returns a new access token and a new refresh token, and the old refresh token stops working (rotation). The lifetime is a setting, `REFRESH_TOKEN_TTL_SECONDS`, default 7 days. It is counted from the login and is not extended by rotation, so a session cannot go on forever; after it the user logs in again.
- Reuse detection: a refresh token of a family that is no longer the current one is a possible theft. Revoke the whole family and return `401`. Every failure (unknown, expired, revoked, reused) returns the same `401`.
- `POST /auth/logout` also accepts `{ "refreshToken" }` in the body (with a `content-type: application/json` header) and revokes that family. Without a body it works as before.

Think about two refresh calls with the same token at the same moment: one wins, and the other is a "reuse". Write in your notes file what your code does and what a user would see.

### Done when

- [ ] A login returns a `refreshToken`. Refreshing returns a new access token and a different refresh token, and the new access token works. Then the old refresh token returns `401`, and so does the newest one (the family is revoked). Expected: `new pair`, `200`, `401`, `401`:

  ```bash
  L=$(curl -s localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\"}")
  R1=$(echo "$L" | field refreshToken)
  N=$(curl -s localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R1\"}")
  R2=$(echo "$N" | field refreshToken)
  A2=$(echo "$N" | field token)
  [ -n "$R2" ] && [ "$R1" != "$R2" ] && echo "new pair"
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $A2" localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R1\"}"
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R2\"}"
  ```
- [ ] Start the server with `REFRESH_TOKEN_TTL_SECONDS=4`. Refreshing after 2 seconds works (the `grep -c` prints `1`: the response has a `refreshToken`), and refreshing the new token 3 seconds later fails, although that token is only 3 seconds old (rotation does not extend the session). Expected: `1`, `401`:

  ```bash
  R=$(curl -s localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\"}" | field refreshToken)
  sleep 2
  N=$(curl -s localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R\"}")
  echo "$N" | grep -c refreshToken
  R=$(echo "$N" | field refreshToken)
  sleep 3
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R\"}"
  ```
- [ ] Logout with the refresh token returns `204` and the refresh token then returns `401`. Expected: `204`, `401`:

  ```bash
  L=$(curl -s localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\"}")
  A=$(echo "$L" | field token)
  R=$(echo "$L" | field refreshToken)
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/auth/logout -H "Authorization: Bearer $A" -H 'content-type: application/json' -d "{\"refreshToken\":\"$R\"}"
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/refresh -H 'content-type: application/json' -d "{\"refreshToken\":\"$R\"}"
  ```
- [ ] A unit test creates a family and asserts that the secret part of the refresh token does not appear in the serialized contents of the `refreshTokens` repository, while `sha256(secret)` does.
