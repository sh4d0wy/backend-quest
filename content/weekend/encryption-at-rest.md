---
question: "A disk snapshot or a database backup of the booking platform ends up in the wrong hands. Which fields must be unreadable, and which layer encrypts: disk, database, or the application? Where does the key live, who can use it, how do you rotate it, and what can you no longer do with an encrypted column (search, sort, unique)?"
---

You will encrypt one personal field before it is stored. Read [Encryption at Rest](/chapters/encryption-at-rest) first.

### What to build

- Bookings get an optional `contactPhone` (a string like `+919876543210`: `+` and 10 to 15 digits, otherwise `422`). Add it to the `Booking` schema in `openapi.yaml`.
- Encrypt it with AES-256-GCM (`node:crypto`) in your service, before it reaches the repository. The stored value carries what is needed to decrypt it: a version, a key id, the random 12 byte IV and the auth tag, for example `enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`. Use a new IV for every encryption. Bind the booking id and the field name (`booking:<id>:contactPhone`) as additional authenticated data (`setAAD`): without it, someone who can write to storage could copy another booking's encrypted phone into their own booking and read it. So the service makes the booking id before it encrypts.
- Decrypt only when you build a response. `POST`, `GET` and the list return the plain phone number to its owner. Nothing else (logs, the idempotency store, errors) may hold the plain value, so a replayed idempotent response must be stored in its encrypted form too.
- Keys: the setting `DATA_KEYS` is a list like `k1:<base64 of 32 bytes>,k2:<...>`. `DATA_KEY_ID` is the key used for new encryptions (default: the last one). Old keys stay in the list so old data can still be read. Make a key with `node -p 'crypto.randomBytes(32).toString("base64")'`.
- Without `DATA_KEYS`, in development, make a random key and print a warning. With `NODE_ENV=production`, or with a malformed `DATA_KEYS` (wrong size, bad id), the server prints an error and exits with code `1`.
- A function `reencrypt(value, context)` (the same booking id and field) returns the value encrypted with the active key, so a later job can rotate old rows. You do not need to build the job.

### Done when

Each check starts on a freshly started server, after `setup`.

- [ ] A phone number round trip: create (twice with the same `Idempotency-Key`, so the second is a replay), read one, list, and a bad number. Expected: the number three times, then `422`:

  ```bash
  BODY="{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"],\"contactPhone\":\"+919876543210\"}"
  BK=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H 'Idempotency-Key: e1' -d "$BODY" | field id)
  acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -H 'Idempotency-Key: e1' -d "$BODY" | field contactPhone
  acurl -s localhost:3000/v1/bookings/$BK | field contactPhone
  acurl -s localhost:3000/v1/bookings | grep -o '+919876543210'
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A2\"],\"contactPhone\":\"12345\"}"
  ```
- [ ] A unit test creates such a booking and asserts that the serialized contents of every repository (bookings and idempotency keys included) do not contain `9876543210`, and that the stored value starts with `enc:v1:`. It also copies the stored phone of one booking into another booking and asserts that reading the second one fails or returns no phone.
- [ ] A unit test asserts that encrypting the same text twice gives two different values, that changing the first character of the ciphertext or of the tag makes decryption throw (do not use the last character: base64 padding bits can make it harmless), that a value decrypted with another booking's context throws, that a value made with `k1` still decrypts after `k2` is added and made active, that new values use `k2`, and that `reencrypt` moves an old value to `k2` (it still decrypts only with its own booking's context). Without `k1` in the list the old value throws.
- [ ] Both commands end with `1`, without starting to listen. A key can be made with `node -p 'crypto.randomBytes(32).toString("base64")'`. Expected: `1`, `1`:

  ```bash
  NODE_ENV=production DATA_KEYS= node src/app.js; echo $?
  DATA_KEYS=k1:abc node src/app.js; echo $?
  ```
