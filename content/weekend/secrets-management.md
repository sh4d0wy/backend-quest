---
question: "A developer pushed the JWT secret and the payment webhook secret to a public repository for ten minutes. What do you do in the first hour, and how do you design the platform so that rotating any secret needs no downtime? Where do secrets live in dev, CI and production, and who can read them?"
---

You will gather all secrets in one place and make leaking and rotating them safe. Read [Secrets Management](/chapters/secrets-management) first.

### What to build

- A module `config.js` is the only place that reads secrets. The secrets are `JWT_SECRET`, `JWT_SECRET_PREVIOUS`, `PAYMENT_WEBHOOK_SECRET`, `DATA_KEYS` and `SEED_PASSWORD`. Each can also be given as `<NAME>_FILE`, the path of a file with the value (how Docker and Kubernetes mount secrets). The file's trailing newline is removed. The plain variable wins.
- In development, a missing secret keeps working as before (random values and warnings). With `NODE_ENV=production`, the server checks everything at start: `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET` and `DATA_KEYS` must exist, and `JWT_SECRET` must have at least 32 characters. It lists all problems at once, with names only, and exits with code `1`.
- No error message, log line or response may contain a secret value. Log names or "set/missing", never values.
- Rotation without downtime: `JWT_SECRET_PREVIOUS` (a comma separated list) is accepted when verifying tokens. New tokens are signed with `JWT_SECRET` only. Remove the old value once old tokens have expired.
- `GET /internal/config` (admin) returns for each secret `"set"` or `"missing"`, plus non secret settings such as the port and `NODE_ENV`. Never a value, not even a length or a part of it.
- Add `.env` and `*.secret` to `.gitignore`, and keep a `.env.example` with names and fake values. Seeded users keep fixed ids, so a token from before a restart still points to the same user.

### Done when

Stop the server you have running: the blocks below start their own on port 3000, and an old one would keep answering. Use a low scrypt cost so the server starts fast, and make three values once. `$WS` and `$DK` stand for a webhook secret and a data key:

```bash
export SCRYPT_LOG_N=12
export WS=$(node -p 'crypto.randomBytes(24).toString("hex")')
export DK="k1:$(node -p 'crypto.randomBytes(32).toString("base64")')"
```

- [ ] Starting in production without secrets lists all three names and exits `1` (`1` is the last line each time). A short `JWT_SECRET` also exits `1`, and the value is not printed (count `0`). Expected: `1`, `0`, `1`:

  ```bash
  env -u JWT_SECRET -u PAYMENT_WEBHOOK_SECRET -u DATA_KEYS NODE_ENV=production node src/app.js; echo $?
  NODE_ENV=production JWT_SECRET=shortvalue123 PAYMENT_WEBHOOK_SECRET=$WS DATA_KEYS=$DK node src/app.js 2>&1 | grep -c shortvalue123
  NODE_ENV=production JWT_SECRET=shortvalue123 PAYMENT_WEBHOOK_SECRET=$WS DATA_KEYS=$DK node src/app.js >/dev/null 2>&1; echo $?
  ```
- [ ] A secret from a file works, and the file is ignored by git (`jwt.secret` is printed once by `git check-ignore`). No other file contains the secret (no output from `grep`), and `.env` is ignored too. Login and a protected call work, and the config endpoint shows only `set` or `missing` (the count is `0`) and refuses alice (`403`). Expected: `200`, then `0`, `403`:

  ```bash
  node -p 'crypto.randomBytes(30).toString("hex")' > jwt.secret
  git check-ignore jwt.secret
  git check-ignore .env
  grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude=jwt.secret -F "$(cat jwt.secret)" .
  env -u JWT_SECRET NODE_ENV=production JWT_SECRET_FILE=./jwt.secret PAYMENT_WEBHOOK_SECRET=$WS DATA_KEYS=$DK node src/app.js &
  SRV=$!
  sleep 2
  setup
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/bookings
  xcurl -s localhost:3000/internal/config; echo
  xcurl -s localhost:3000/internal/config | grep -c -F -e "$(cat jwt.secret)" -e "$WS"
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/config
  kill $SRV
  ```
- [ ] Rotation: a token made with secret A, a server restarted with `JWT_SECRET=B JWT_SECRET_PREVIOUS=A` accepts it (`200`), and a server restarted with only `B` does not (`401`). Expected: `200`, `401`:

  ```bash
  A=$(node -p 'crypto.randomBytes(30).toString("hex")')
  B=$(node -p 'crypto.randomBytes(30).toString("hex")')
  JWT_SECRET=$A node src/app.js &
  SRV=$!
  sleep 2
  OLD=$(login alice)
  kill $SRV
  JWT_SECRET=$B JWT_SECRET_PREVIOUS=$A node src/app.js &
  SRV=$!
  sleep 2
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $OLD" localhost:3000/v1/bookings
  kill $SRV
  JWT_SECRET=$B node src/app.js &
  SRV=$!
  sleep 2
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $OLD" localhost:3000/v1/bookings
  kill $SRV
  ```
