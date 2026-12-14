---
title: Password Hashing (bcrypt, Argon2)
slug: password-hashing
category: auth-security
order: 7
must: true
xp: 20
summary: Store passwords as slow, salted, one-way hashes so that a stolen database does not hand attackers every user's password.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Never store passwords in plaintext, encrypted, or with a fast hash** (MD5, SHA-1, SHA-256). Store the output of a **password hashing function**: a deliberately slow, salted, one-way function.
- Database leaks are a matter of *when*, not *if*. Password hashing is the last line of defense: it decides whether the leak costs you one breach or one breach plus a million account takeovers on other sites (users reuse passwords).
- A **salt** is a unique random value per password, stored next to the hash. It defeats rainbow tables and makes identical passwords hash differently. It is **not secret**.
- A **work factor** (cost) makes each guess expensive. Attackers with GPUs try billions of SHA-256 hashes per second, but only thousands of bcrypt or Argon2 hashes.
- Recommended today: **Argon2id** (memory-hard, OWASP first choice), **scrypt**, or **bcrypt** (fine, ubiquitous, 72-byte input limit), or **PBKDF2** when FIPS compliance requires it. Use a maintained library, never your own construction.
- A **pepper** (a server-side secret mixed in, kept outside the database) is an optional extra layer. Re-hash with stronger parameters on login when parameters age.

## Why plain hashing is not enough

The threat model: an attacker obtains your `users` table (SQL injection, a leaked backup, a rogue employee, a misconfigured replica). They now attack the hashes **offline**, with no rate limit and no lockout, at the speed of their hardware. See [SQL Injection](/chapters/sql-injection) for one common way this happens.

Four levels of badness:

| Storage | What the attacker gets |
|---------|------------------------|
| Plaintext | Every password instantly. Also lets your staff read them. |
| Encrypted (reversible) | Passwords as soon as they find the key, which is usually on the same servers. There is never a reason for the server to *recover* a password. |
| Fast hash, no salt (`sha256(password)`) | Rainbow tables and GPU brute force. Equal passwords have equal hashes, so one crack reveals all users with that password. |
| Slow salted hash | Each user must be attacked individually, and each guess is costly. |

The point of hashing is that the server only ever needs to answer one question: "is this the password that was set?" It does not need to know the password. Verification re-computes the hash from the submitted password and compares.

```mermaid
flowchart LR
    subgraph Register
      P1[Password from user] --> S1[Generate random salt]
      S1 --> H1["Slow hash: password + salt + cost"]
      H1 --> D1[("Store: algo, cost, salt, hash")]
    end
    subgraph Login
      P2[Submitted password] --> R[Read salt and cost from stored record]
      D1 -.-> R
      R --> H2["Same slow hash"]
      H2 --> C{"Constant-time compare"}
      C -->|equal| OK[Login success]
      C -->|different| NO[Reject]
    end
```
*Figure: registration stores the parameters with the hash; login recomputes with the same parameters and compares.*

## Why speed is the enemy

General-purpose hashes (MD5, SHA-1, SHA-2) are designed to be **fast**, because they are used to checksum gigabytes of data. A single modern GPU can compute on the order of billions of SHA-256 or tens of billions of MD5 hashes per second. An 8-character lowercase-plus-digits password (about 2.8 trillion possibilities) falls in minutes. Real attackers also don't try all combinations: they try leaked-password lists, dictionary words with mutations ("Password1!"), and patterns, which covers a large share of real user passwords.

A password hash must instead be:

1. **One-way**: you cannot compute the password from the hash.
2. **Salted**: unique per password, so work cannot be shared across users.
3. **Tunable and slow**: cost parameters you can raise as hardware improves.
4. **Hard to accelerate on GPUs/ASICs**: ideally needs a lot of memory, not only CPU cycles.

### Salt

A salt is random bytes (at least 16, from a CSPRNG) generated **per password** and stored alongside the hash. Effects:

- Two users with the password `hunter2` get different hashes.
- Precomputed tables (rainbow tables) are useless, because the attacker would need one per salt.
- The attacker must run the full guess loop separately for each user.

The salt is not a secret. Hiding it adds nothing; uniqueness is what matters. A *global* constant salt is not a salt in this sense (it does not give per-user uniqueness).

### Work factor

The cost parameter says how much work one hash takes. You choose it so that a hash takes a noticeable but tolerable time on your production hardware, for example around 100 to 500 ms for interactive logins. That is invisible to a user logging in once, and ruinous for someone trying 10 billion guesses. Re-tune every year or two.

## The algorithms

### bcrypt

Based on the Blowfish cipher's expensive key setup. Released in 1999 and still widely deployed.

- Cost parameter is logarithmic: cost 12 means 2^12 iterations of the key schedule. Every +1 doubles the time. Typical production values are 10 to 14; OWASP's minimum guidance is 10.
- Output is one self-describing string: `$2b$12$` + 22 chars of salt + 31 chars of hash (60 characters total). The version, cost and salt are inside it, so the verify function needs only that string.
- **72-byte input limit**: bcrypt only uses the first 72 bytes of the password (and some implementations stop at a NUL byte). Longer passwords are silently truncated. If you accept long passphrases, pre-hash them (for example, base64 of SHA-256, so no NUL bytes) before bcrypt, or choose another algorithm.
- Uses only about 4 KB of memory, so it is weak against GPUs and FPGAs relative to memory-hard functions, but it is still far better than any fast hash.

### scrypt

Memory-hard by design (Colin Percival, 2009). Parameters: `N` (CPU/memory cost), `r` (block size), `p` (parallelism). Memory is roughly `128 * N * r` bytes, so an attacker's cost per guess is dominated by RAM, which is expensive to parallelize. Built into Node.js (`crypto.scrypt`). Common starting point from OWASP: N=2^17, r=8, p=1.

### Argon2

Winner of the Password Hashing Competition (2015), standardized in RFC 9106. Three variants:

- **Argon2d**: data-dependent memory access, strongest against GPU cracking, but vulnerable to side-channel timing attacks.
- **Argon2i**: data-independent access, side-channel resistant, weaker on trade-off attacks.
- **Argon2id**: hybrid. **This is the one to use for passwords.**

Parameters: memory `m` (KiB), iterations `t`, parallelism `p`. OWASP's current minimum configurations include, for example, `m=19 MiB, t=2, p=1` or `m=46 MiB, t=1, p=1`; RFC 9106 suggests heavier settings such as `m=64 MiB, t=3, p=4` as a second recommended option. Always benchmark on your hardware.

### PBKDF2

A key-derivation function (NIST-approved, FIPS compliant) that repeats HMAC many times. It is CPU-only (not memory-hard), so GPUs speed it up greatly; it needs very high iteration counts (OWASP: 600,000 for PBKDF2-HMAC-SHA256). Choose it only when compliance demands it.

### Comparison

| Algorithm | Memory-hard | Notes | When to pick |
|-----------|-------------|-------|--------------|
| Argon2id | Yes | Modern standard, tunable memory/time/parallelism | New systems |
| scrypt | Yes | Built into Node `crypto`, no native addon | Zero-dependency Node setups |
| bcrypt | Barely (4 KB) | 72-byte limit, universally supported | Existing systems, frameworks that default to it |
| PBKDF2 | No | FIPS approved | Compliance requirements |
| SHA-256, MD5, SHA-1 | No | Fast, built for checksums | Never for passwords |

## In Node.js

### bcrypt via a library

```js
const bcrypt = require('bcrypt'); // native addon; bcryptjs is a pure-JS alternative

const COST = 12;

async function register(password) {
  const hash = await bcrypt.hash(password, COST); // random salt generated internally
  // store `hash`: "$2b$12$..." contains version, cost and salt
  return hash;
}

async function verify(password, storedHash) {
  return bcrypt.compare(password, storedHash); // constant-time compare
}
```

Use the async API. The sync versions block the event loop for hundreds of milliseconds, which stalls **every** other request in a Node process. The library runs the async work on libuv's thread pool, so it also competes with other thread-pool tasks (file system, DNS); see [Thread Pools & Non-Blocking I/O](/chapters/thread-pools-non-blocking-io).

### Argon2id via a library

```js
const argon2 = require('argon2');

const hash = await argon2.hash(password, {
  type: argon2.argon2id,
  memoryCost: 19456, // KiB (19 MiB)
  timeCost: 2,
  parallelism: 1,
});
const ok = await argon2.verify(hash, password);
```

The encoded result looks like `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`: again self-describing.

### scrypt with no dependencies

```js
const { scrypt, randomBytes, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const scryptAsync = promisify(scrypt);

const N = 2 ** 15, r = 8, p = 1;
const MAXMEM = 128 * N * r * 2; // Node's default limit is 32 MiB; raise it for larger N

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64, { N, r, p, maxmem: MAXMEM });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [, n, rr, pp, saltB64, keyB64] = stored.split('$');
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scryptAsync(password, salt, expected.length, {
    N: +n, r: +rr, p: +pp, maxmem: 128 * +n * +rr * 2,
  });
  return timingSafeEqual(actual, expected); // constant time; lengths are equal here
}
```

Note that parameters are stored with the hash, so you can raise them later without breaking old records.

### Why constant-time comparison

`a === b` on strings can return as soon as it finds the first differing byte, which in theory leaks timing information about how many leading bytes matched. For hash comparison use `crypto.timingSafeEqual` (arguments must have equal length) or the library's own `compare`/`verify`. In practice the leak is hard to exploit through a network on a slow hash output, but it costs nothing to do correctly.

## Upgrading hashes over time

Cost parameters age, and you may migrate algorithms (for example from SHA-1 or bcrypt to Argon2id). Because the stored string records the algorithm and parameters, you can upgrade lazily:

```mermaid
flowchart TD
    A[User submits email and password] --> B[Load stored hash]
    B --> C{"Verify with the algorithm named in the hash"}
    C -->|fail| X[Reject, count the failure]
    C -->|ok| D{"Hash uses current algorithm and cost?"}
    D -->|yes| L[Log in]
    D -->|no| E["Re-hash plaintext with current settings"]
    E --> F[Update stored hash] --> L
```
*Figure: rehash on successful login so the database upgrades itself as users return.*

For accounts that never log in again, you can wrap the old hash: `newHash = argon2(oldHash)`, record that it is "wrapped", and unwrap to the plain form at the next login. This lets you retire a weak hash everywhere immediately without knowing any plaintext.

## Pepper

A **pepper** is a secret value, shared by all passwords, kept **outside the database** (an environment secret, KMS, or HSM). You mix it in, typically by computing `HMAC(pepper, password)` and then hashing that result with the slow function, or by encrypting the final hash with a key from a KMS.

- Benefit: an attacker who steals only the database cannot even start cracking, because they lack the pepper.
- Costs: rotation is hard (you need to keep key versions and know which one each row used), and if the pepper is lost, nobody can log in. If an attacker compromises the app server, they get the pepper too.

Treat a pepper as defense in depth, not a replacement for salting and slow hashing. See [Secrets Management](/chapters/secrets-management) for how to hold such a key.

## Around the hash: the rest of the login system

A strong hash does not make a login endpoint secure by itself.

- **Online guessing** is a separate threat from offline cracking. Rate limit by account and by IP, add progressive delays or CAPTCHA, and alert on credential stuffing. See [Rate Limiting](/chapters/rate-limiting).
- **Hash DoS.** Hashing is expensive on purpose, so an attacker can send many login requests to burn your CPU. Rate limit before hashing, and cap password length (for example 128 to 1024 bytes) so nobody submits a 10 MB "password".
- **Password policy** (current NIST SP 800-63B guidance): minimum length 8 (aim for 12 or more), allow long passphrases up to at least 64 characters, accept all printable characters and spaces, check candidates against lists of breached passwords, and **do not** force periodic rotation or composition rules like "one symbol, one digit". Do not truncate silently.
- **Unicode.** Normalize (NFKC) before hashing so the same password typed on different devices matches.
- **User enumeration.** Respond identically for "unknown email" and "wrong password", and spend similar time: hash a dummy value when the user does not exist.
- **Reset flows.** Reset tokens are random, single-use, short-lived, stored hashed, and never sent in a way that reveals the old password. Never email a password.
- **Multi-factor authentication** limits the damage of any cracked or phished password. Session handling after login is covered in [Session vs JWT Authentication](/chapters/session-vs-jwt).

```js
// Equalize timing for unknown users (sketch)
// A real hash of a random string, computed once at startup (a malformed hash would return instantly and skip the timing cost)
const DUMMY_HASH_PROMISE = bcrypt.hash(require('node:crypto').randomBytes(16).toString('hex'), 12);

async function login(email, password) {
  const user = await db.findUserByEmail(email);
  const ok = await bcrypt.compare(password, user ? user.passwordHash : await DUMMY_HASH_PROMISE);
  if (!user || !ok) throw new Error('Invalid email or password'); // same message either way
  return user;
}
```

## Real-world examples

- **LinkedIn (2012)** stored unsalted SHA-1 hashes; roughly 6.5 million were posted online, and a far larger set (over 100 million) surfaced in 2016. Most common passwords were cracked quickly because there were no salts and SHA-1 is fast.
- **Adobe (2013)** encrypted passwords with 3DES in ECB mode with one key, and stored password hints in plaintext. Identical passwords gave identical ciphertext, so attackers grouped users by ciphertext and used the hints to infer the passwords. This is why "encrypt the password" is the wrong design.
- **Dropbox, GitHub, and others** publicly document bcrypt or scrypt use, often with a pre-hash step because of bcrypt's 72-byte limit; Dropbox described SHA-512 pre-hash, then bcrypt, then encryption with a pepper-like key.
- **Django** defaults to PBKDF2-SHA256 with a high iteration count and supports Argon2 and bcrypt; its stored format (`algorithm$iterations$salt$hash`) enables the upgrade-on-login pattern. **Spring Security's** `DelegatingPasswordEncoder` prefixes hashes with `{bcrypt}`, `{argon2}` and so on for the same reason.
- **Have I Been Pwned** offers a k-anonymity range API for checking whether a candidate password appears in known breaches without sending the full password or full hash.

## Trade-offs

| Decision | Option A | Option B | Guidance |
|----------|----------|----------|----------|
| Algorithm | Argon2id: memory-hard, best resistance to GPUs | bcrypt: universally supported, battle-tested | Argon2id for new code; bcrypt is fine and far better than anything fast |
| Cost | High: slows attackers more | Low: protects your servers and login latency | Aim for 100 to 500 ms per hash on your hardware; benchmark |
| Memory cost (Argon2, scrypt) | More RAM per hash resists GPUs | Each concurrent login holds that RAM | 50 concurrent logins at 64 MiB is 3.2 GB: budget it and rate limit |
| Pepper | Protects against DB-only leaks | Rotation and key-loss complexity | Worth it if you already have a KMS |
| Pre-hash for bcrypt | Supports long passphrases | Easy to get wrong (NUL bytes, password shucking) | Use base64 output of SHA-256 or pick Argon2id |
| Outsource auth (Auth0, Cognito, Firebase) | Experts own hashing, MFA, breach detection | Cost, lock-in, less control | Often the right call for small teams |

## Common pitfalls

1. **Using SHA-256 (or MD5) plus a salt** and calling it done. Salting fixes rainbow tables but not speed.
2. **Encrypting instead of hashing.** Reversible storage means one key theft reveals everything.
3. **Rolling your own scheme**, such as `sha256(sha256(pw + salt) + pepper)` repeated 1000 times. Use a vetted function.
4. **Global static salt**, or a salt derived from the username or email only. It should be random per password.
5. **Silent bcrypt truncation** at 72 bytes, so two different long passwords verify as equal.
6. **Synchronous hashing** (`bcrypt.hashSync`) in a request handler, which blocks the Node event loop.
7. **Logging passwords** in request logs, error reports or APM payloads. Scrub `password` fields everywhere.
8. **Cost set too low and never revisited**, or so high that logins time out and a few requests exhaust CPU.
9. **Different responses or timing** for unknown users versus wrong passwords, enabling account enumeration.
10. **Plain `===` comparison** of hashes instead of a constant-time compare.
11. **No migration path**: a hash column with no algorithm or parameter information, so upgrades require a flag day.
12. **Confusing password hashing with API key or token storage.** High-entropy random tokens can be stored as a single fast SHA-256 hash, because there is nothing to brute-force; see [API Keys](/chapters/api-keys).

## Interview questions

### Q: Why can't we store passwords with SHA-256?

SHA-256 is built to be fast. Attackers with GPUs compute billions of SHA-256 hashes per second, so a stolen table of unsalted SHA-256 values falls to dictionary attacks and rainbow tables in minutes to hours. A password hash must be slow, salted and tunable (bcrypt, scrypt, Argon2id), so each guess costs the attacker real time and memory.

### Q: What is a salt, and does it have to be secret?

A salt is a unique random value (16 bytes or more) generated per password and stored next to the hash. It makes identical passwords produce different hashes and makes precomputed rainbow tables useless. It does not need to be secret; it only has to be unique and unpredictable. It does not slow a single guess: that is the job of the work factor.

### Q: bcrypt versus Argon2id: which would you choose?

Argon2id for new systems: it is memory-hard, so GPU and ASIC cracking is far more expensive per guess, and it has tunable memory, time and parallelism. bcrypt is still acceptable: it is mature, has support everywhere, and costs little memory, but it truncates input at 72 bytes and is easier to accelerate on specialized hardware. If the stack or compliance limits me, I would use scrypt or bcrypt (or PBKDF2 for FIPS) rather than a fast hash.

### Q: How do you pick the cost parameter?

Benchmark on production-class hardware and choose the highest value where a single hash takes roughly 100 to 500 ms without hurting login latency or letting a modest burst of logins exhaust CPU or memory. Store the parameters with each hash, and re-hash at login when the stored parameters fall below the current target, so increasing the cost is a config change, not a migration.

### Q: Your database leaked. What happens next, and what would you do?

With a good hash the attacker must crack users one by one; weak and common passwords will still fall, strong ones will not. Immediately invalidate sessions and tokens, force password resets (at least for weakly hashed or high-risk accounts), notify users and regulators as required, and tell users to change reused passwords elsewhere. Then find and close the leak, and review hash parameters. If hashes were weak (for example plain SHA-1), assume all passwords are compromised.

### Q: What is a pepper and how does it differ from a salt?

A salt is per-password, random, and stored in the database. A pepper is a single secret shared across passwords, stored outside the database (KMS, secret manager). A pepper helps if only the database leaks, but it complicates rotation and offers nothing once the app server is compromised. It supplements, and never replaces, salted slow hashing.

### Q: How do you migrate from MD5 hashes to Argon2id without asking every user to reset?

Wrap: compute `argon2id(md5Hash)` for every row now and mark the row as wrapped, so the database is immediately strong. At each successful login, verify through the wrapper, then re-hash the plaintext with plain Argon2id and clear the wrapped flag. Accounts that never log in stay protected by the wrapper.

### Q: Why does a login endpoint need rate limiting if the hash is slow?

A slow hash protects against offline cracking. Online guessing against your endpoint is a separate attack (credential stuffing with leaked passwords from other sites), and the slow hash also gives attackers a cheap way to exhaust your CPU. Rate limit per account and per IP, alert on anomalies, add MFA, and cap password length before hashing.

### Q: Why use `timingSafeEqual` instead of `===`?

String equality may exit at the first mismatching byte, so response time can leak how much of a value matched. A constant-time comparison takes the same time irrespective of the position of the difference. It matters most for secrets such as MAC tags and tokens; for hashes it is cheap insurance.

## Further reading

- OWASP Cheat Sheet Series, "Password Storage Cheat Sheet" (current parameter recommendations).
- RFC 9106, *Argon2, the Memory-Hard Function for Password Hashing and Other Applications*.
- NIST SP 800-63B, *Digital Identity Guidelines: Authentication and Lifecycle Management*.
- Provos and Mazieres, "A Future-Adaptable Password Scheme" (the bcrypt paper).
- Colin Percival, "Stronger Key Derivation via Sequential Memory-Hard Functions" (scrypt).
- Node.js docs, `crypto.scrypt` and `crypto.timingSafeEqual`.

## Hands-on practice

You will measure how slow hashing should be: benchmark `crypto.scrypt` with different cost parameters, build `hashPassword` and `verifyPassword`, and implement rehash-on-login when parameters are upgraded.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `pw.js` and benchmark `crypto.scrypt` (promisified) with `N` of 2**12, 2**14, 2**16 and `r=8, p=1`; print milliseconds per hash. Choose the `N` that takes roughly 100 ms on your machine.
2. Write `hashPassword(pw)` returning a self-describing string `scrypt$N$r$p$<salt b64>$<hash b64>` using a fresh 16-byte salt from `crypto.randomBytes`.
3. Write `verifyPassword(pw, stored)` that parses the string, recomputes the hash with the stored parameters, and compares with `crypto.timingSafeEqual`.
4. Hash the same password twice and confirm the stored strings differ but both verify.
5. Create a legacy hash with a lower `N` (2**12). Write `login(pw, stored)` that on successful verify checks `needsRehash(stored)` against current parameters and returns a new stored string when the cost is outdated.
6. Time a brute-force loop of 1,000 guesses against your hash and extrapolate how long a 1-million-word dictionary takes.

### Done when

- [ ] Two hashes of the same password differ, and both verify.
- [ ] A wrong password and a tampered stored string both return false without throwing.
- [ ] Logging in with the legacy hash returns an upgraded hash with the new `N`.
- [ ] Your benchmark output is recorded in a comment with the `N` you chose.

### Stretch

- Add a pepper from an environment variable using HMAC-SHA256 before scrypt.
- Compare against plain `sha256` and report how many more guesses per second it allows.
