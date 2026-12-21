---
question: "A database backup with every user's password leaks. What does the attacker get if you stored plain text, SHA-256, or a slow salted hash? How do you pick the cost, upgrade it later without asking users to reset, and stop attackers who guess passwords through the login endpoint itself?"
---

You will stop keeping passwords in the clear. Read [Password Hashing (bcrypt, Argon2)](/chapters/password-hashing) first. You also add registration, because until now only seeded users exist.

### What to build

- A module `password.js` with `hashPassword(password)`, `verifyPassword(password, stored)` and `needsRehash(stored)`. Use `crypto.scrypt` from `node:crypto` (or `bcrypt` or `argon2` from npm, if you prefer a package). The stored value describes itself, for example `scrypt$131072$8$1$<salt>$<hash>`, with a fresh 16 byte random salt for each password.
- The cost is a setting. For scrypt, `SCRYPT_LOG_N`, default 17 (N = 131072 with `r=8`, `p=1`, the minimum the chapter recommends; about 0.3 seconds here). Hashing the seeded users and every login now take that long, so run your local checks and tests with `SCRYPT_LOG_N=12`. `needsRehash` is true when the stored cost differs from the setting. Remember `maxmem` for `crypto.scrypt`.
- `verifyPassword` never throws: a wrong password, a tampered string and a garbage value all return `false`. Compare with `crypto.timingSafeEqual`.
- The seed hashes `SEED_PASSWORD` for every seeded user. Rename the stored field to `passwordHash`. Users from the provider login have no hash and cannot log in with a password.
- Login: when the user does not exist, or has no password hash (a provider user), still verify against a dummy hash, so a missing email does not answer faster. After a successful login with an outdated hash, store a new one. Refuse passwords over 128 characters before hashing, so a huge password cannot be used to burn CPU.
- `POST /auth/register` with `{ "email", "password" }` returns `201` with `{ "id", "email" }`: a customer. Password length 10 to 128 and a valid email, otherwise `422` with a field level error (like your other validation). An email already in use is `409`. No other fields are accepted.

### Done when

Run the checks with `SCRYPT_LOG_N=12` so they are fast, except the unit test of the default cost.

- [ ] Registration works, login with the new user works, and the bad inputs are refused. Expected: `201`, `200`, `422` (with an error on `password`), `422`, `409`:

  ```bash
  curl -s -w '\n%{http_code}\n' localhost:3000/auth/register -H 'content-type: application/json' -d '{"email":"dana@example.com","password":"a-long-enough-pw"}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"dana@example.com","password":"a-long-enough-pw"}'
  curl -s -w '\n%{http_code}\n' localhost:3000/auth/register -H 'content-type: application/json' -d '{"email":"erin@example.com","password":"short"}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/register -H 'content-type: application/json' -d "{\"email\":\"erin@example.com\",\"password\":\"$(node -p '"x".repeat(200)')\"}"
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/register -H 'content-type: application/json' -d '{"email":"dana@example.com","password":"a-long-enough-pw"}'
  ```
- [ ] Wrong password and unknown email still return identical `401` responses, and a seeded user can still log in (`200`). Expected: `401`, `401`, `200`:

  ```bash
  curl -s -w ' %{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"bob@example.com","password":"wrong-password"}'
  curl -s -w ' %{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"nobody@example.com","password":"wrong-password"}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"bob@example.com\",\"password\":\"$SEED_PASSWORD\"}"
  ```
- [ ] A unit test builds a user list from the seed and asserts that no stored value contains `SEED_PASSWORD`, that alice and bob (same password) have different stored hashes, and that the format starts with your algorithm name and the cost `131072` (run this test with the default setting).
- [ ] A unit test proves `verifyPassword` is `false` (not an exception) for a wrong password, a changed first character of the hash part (the last base64 character can be padding, which changes nothing) and the text `garbage`, and that a hash made with a lower cost verifies, has `needsRehash` true, and after a login the stored hash has the new cost (set `SCRYPT_LOG_N` low in the test so it runs fast).
