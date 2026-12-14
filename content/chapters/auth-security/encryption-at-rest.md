---
title: Encryption at Rest
slug: encryption-at-rest
category: auth-security
order: 9
must: false
xp: 10
summary: Protect stored data (disks, databases, backups, fields) with encryption keys managed separately from the data, using envelope encryption and a KMS.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Encryption at rest** protects data that is stored (disks, databases, object storage, backups) so that someone who obtains the storage but not the keys cannot read it. [HTTPS and TLS](/chapters/https-tls) protects data **in transit**; this chapter covers the other half.
- It defends against **lost or stolen media, decommissioned disks, leaked snapshots and backups, and a cloud provider's staff or other tenants**. It does **not** protect against a compromised application, SQL injection or stolen application credentials: the running app can decrypt, so an attacker acting as the app can too.
- Layers, from coarse to fine: **full-disk / volume**, **database or tablespace (TDE)**, **object storage**, and **application-level (field) encryption**. Pick the layer that matches the threat.
- The standard cipher is **AES-256-GCM** (authenticated encryption). The hard part is not the cipher; it is **key management**: where keys live, who can use them, rotation, and audit.
- **Envelope encryption**: encrypt data with a per-object **data encryption key (DEK)**, then encrypt the DEK with a **key encryption key (KEK)** that stays inside a KMS/HSM. This is how AWS KMS, GCP KMS and Azure Key Vault work.
- Encryption is not a substitute for access control, and it never replaces [hashing for passwords](/chapters/password-hashing).

## Threat model first

Encryption is a tool against specific threats. State them before choosing a layer.

| Threat | Does disk/TDE encryption help? | Does field-level encryption help? |
|--------|-------------------------------|-----------------------------------|
| Stolen laptop, server disk, or decommissioned drive | Yes | Yes |
| Leaked backup, snapshot or exported dump | Yes (if backup is encrypted with a key not stored with it) | Yes |
| Cloud staff or hypervisor-level access to storage | Yes | Yes |
| SQL injection reading rows through the app | No: DB decrypts transparently for any authorized query | Yes, if the app does not decrypt that column for that query |
| Compromised app server with its credentials and KMS access | No | Mostly no: the app can call KMS |
| Over-privileged DBA reading tables | No | Yes (database never sees plaintext or keys) |
| Insider with app-level access | No | Depends on key policy and audit |

Compliance (PCI DSS, HIPAA, GDPR safeguards, SOC 2) usually requires encryption at rest for sensitive data. That requirement is real, but do not mistake "checked the compliance box" for "protected against breach".

## Layers of encryption

```mermaid
flowchart TD
    A[Application] -->|"Field-level: encrypts card number before INSERT"| D[(Database engine)]
    D -->|"TDE: engine encrypts data files and WAL"| F[File system]
    F -->|"Volume or disk encryption: EBS, LUKS, BitLocker"| H[Physical disk or SSD]
    D -->|"Encrypted backups and snapshots"| O[(Object storage: SSE-S3 or SSE-KMS)]
```
*Figure: the same byte can be encrypted at several layers; each protects against a different attacker position.*

1. **Full-disk / volume encryption** (LUKS/dm-crypt on Linux, BitLocker, FileVault, AWS EBS encryption, GCP persistent disk). Transparent to everything above it. Protects against physical theft and snapshots taken at the storage layer. Once the volume is mounted and the machine is running, everything on it is readable by the OS.
2. **Database-level / Transparent Data Encryption (TDE)**: the engine encrypts data files, logs and (usually) backups. Offered by SQL Server, Oracle, MySQL/InnoDB, MariaDB, and managed services such as RDS and Cloud SQL. PostgreSQL has no built-in TDE in core; use encrypted volumes, or an extension or vendor build. Transparent means no application change, and equally means that any SQL session that is allowed to read the data gets plaintext.
3. **Object storage encryption**: S3 server-side encryption (SSE-S3 with AWS-managed keys, SSE-KMS with your own KMS key and audit trail, SSE-C with keys you supply per request), and client-side encryption before upload. Modern S3 encrypts new objects by default.
4. **Application-level (field or column) encryption**: the app encrypts specific sensitive values (national IDs, card numbers, health notes, tokens) before writing them. The database only ever stores ciphertext. This is the only layer that protects against SQL injection and DBAs, and it costs the most: you lose the ability to index, sort or search on those columns in the usual way.
5. **End-to-end encryption**: only the end user holds the key (messaging apps, password managers). The server cannot read the data at all, so it also cannot search it, recover it or reset a lost key.

## Cryptography essentials

- **Use authenticated encryption (AEAD)**: AES-256-GCM or ChaCha20-Poly1305. They provide confidentiality **and** integrity, so tampered ciphertext fails to decrypt instead of producing garbage. Never use ECB mode (equal plaintext blocks give equal ciphertext blocks: the Adobe breach pattern; see [Password Hashing](/chapters/password-hashing)). Unauthenticated CBC leaves you open to tampering and padding oracle attacks.
- **Nonce/IV must be unique per key** for GCM. Reusing a nonce with the same key destroys both confidentiality and authenticity. Use 12 random bytes per message (fine for a bounded number of messages per key, about 2^32) or a counter, and store the nonce beside the ciphertext. It is not secret.
- **Keys come from a CSPRNG** (`crypto.randomBytes(32)`), never from a password or a hand-typed string. If you must derive a key from a password, use a KDF such as scrypt or Argon2.
- **Associated data (AAD)** binds a ciphertext to its context, such as the row ID and column name, so an attacker cannot copy an encrypted value from one row to another.
- **Do not invent algorithms or protocols**, and prefer well-reviewed libraries (Node's `crypto`, libsodium, Google Tink, AWS Encryption SDK).

```js
const crypto = require('node:crypto');

// Encrypt with AES-256-GCM. `key` is a 32-byte Buffer; `aad` binds the ciphertext to its context.
function encrypt(plaintext, key, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag(); // 16 bytes
  return Buffer.concat([iv, tag, ct]); // store as one blob
}

function decrypt(blob, key, aad) {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'); // throws if tampered
}

// const blob = encrypt('4111 1111 1111 1111', key, `users:42:card`);
```

## Key management: the real problem

If the key sits next to the ciphertext (in the same database, the same repo, the same disk image), you have built a locked box with the key taped to it. Good key management has four parts:

1. **Separation.** Keys are stored and used in a different system, with a different access policy, from the data.
2. **Least privilege and audit.** Only specific services can request decryption, and every use is logged.
3. **Rotation.** Keys are replaced on a schedule and after suspected compromise, without downtime or re-encrypting the world at once.
4. **Backup and recovery.** Losing the key means losing the data. Back keys up securely and test recovery.

### KMS and HSM

A **Key Management Service** (AWS KMS, Google Cloud KMS, Azure Key Vault, HashiCorp Vault Transit) stores master keys in hardware security modules (HSMs). The key material **never leaves** the service in plaintext: you send data in and get ciphertext back, subject to IAM policy and audit logging. Calls cost time (network round trip, and often a request quota or per-request fee), so KMS is not used to encrypt every row directly. That leads to envelope encryption.

### Envelope encryption

```mermaid
sequenceDiagram
    autonumber
    participant App
    participant KMS as KMS or HSM (holds the KEK)
    participant Store as Database / object storage
    Note over App,Store: Write path
    App->>KMS: GenerateDataKey (KEK id)
    KMS-->>App: plaintext DEK + DEK encrypted under KEK
    App->>App: AES-GCM encrypt data with plaintext DEK
    App->>App: wipe plaintext DEK from memory
    App->>Store: store ciphertext + encrypted DEK + key id
    Note over App,Store: Read path
    App->>Store: fetch ciphertext + encrypted DEK
    App->>KMS: Decrypt encrypted DEK (IAM checked, audited)
    KMS-->>App: plaintext DEK
    App->>App: AES-GCM decrypt, then discard DEK
```
*Figure: the bulk data is encrypted locally with a DEK; only the small DEK travels to the KMS.*

Why this design:

- **Performance**: encrypting megabytes locally is fast; KMS only handles 32-byte keys, so one KMS call can protect a large object.
- **Blast radius**: each object (or tenant, or table) can have its own DEK, so one leaked DEK exposes one thing.
- **Cheap rotation**: to rotate the KEK, re-encrypt the (small) wrapped DEKs, not the terabytes of data ("rewrap"). KMS can rotate the KEK automatically and keep old versions to decrypt old DEKs.
- **Audit and revocation**: disabling the KEK (or removing a tenant's key, "crypto-shredding") makes all dependent data unreadable instantly. This is one way to honor deletion requests for data that also lives in backups.
- **Caching**: to save KMS calls and latency, cache decrypted DEKs in memory for a short time with limits (the AWS Encryption SDK does this).

### Key hierarchy

Typical layering: a root key in an HSM, a KEK per environment or tenant, a DEK per object or per table. For multi-tenant SaaS, a **per-tenant key** gives isolation, per-tenant revocation, and "bring your own key" (BYOK) options for enterprise customers, at the cost of many more keys to manage.

## Searching encrypted data

Encrypted columns break `WHERE`, `ORDER BY`, `LIKE` and indexes. Options:

- **Don't encrypt it.** If a column does not need protection, do not pay for it.
- **Deterministic encryption** (same input gives the same ciphertext; for example AES-SIV): allows equality lookups and uniqueness, but leaks which rows are equal and their frequency.
- **Blind index**: store `HMAC(indexKey, normalizedValue)` in a separate column and look up by it. Allows exact match only. Use a **separate key** from the encryption key.
- **Tokenization**: replace the value with a random token and keep the real value in a hardened vault (common for card data under PCI DSS). Most services handle only tokens.
- **Searchable or homomorphic encryption**: still niche; leaks patterns or is very slow.

The more you can search, the more you leak; decide what each query pattern really needs.

## What to encrypt, and what not

- **Secrets and high-risk personal data**: national ID numbers, card data (or better, don't store it: use a payment provider token), health records, OAuth tokens, API secrets. See [API Keys](/chapters/api-keys) and [Secrets Management](/chapters/secrets-management).
- **Passwords**: do **not** encrypt, **hash** them ([Password Hashing](/chapters/password-hashing)). Reversible storage is a vulnerability here.
- **Backups, logs and exports**: encrypt them as well. A pristine production database with a plaintext nightly dump in a public bucket is a common breach. Also scrub sensitive fields from logs and error reports.
- **Caches and queues**: Redis, Kafka and temp files hold copies too. Enable encryption where available and set TTLs, or avoid copying the sensitive data into them.
- **Data minimization beats encryption**: data you never collected or already deleted cannot leak.

## Real-world examples

- **AWS**: EBS volumes, RDS instances and S3 buckets support encryption with AWS-managed or customer-managed KMS keys; S3 now encrypts new objects by default (SSE-S3). RDS encryption is chosen at creation time and covers storage, backups, replicas and snapshots.
- **Cloud KMS envelope pattern**: Google Cloud encrypts all customer data at rest by default, using layered DEKs and KEKs in an internal key service; customers can add Cloud KMS keys (CMEK) for control and audit.
- **MongoDB and SQL Server** ship native at-rest and client-side field-level encryption features (MongoDB Client-Side Field Level Encryption, SQL Server Always Encrypted), where the driver encrypts so the server never sees plaintext.
- **Laptops and phones**: FileVault, BitLocker, and iOS/Android file-based encryption mean a lost device does not equal a data breach, which is why encrypted devices are often exempt from breach-notification rules.
- **Payment systems** use tokenization: the merchant stores a token while a PCI-compliant vault stores the actual card number, shrinking the scope of audits.
- **Capital One breach (2019)**: data in encrypted-at-rest S3 buckets was still read by an attacker who obtained a role with permission to read it (via an SSRF-exposed credential). Encryption at rest is transparent to authorized principals, so it did not help. The fix lives in access control and credential handling.

## Trade-offs

| Option | Protects against | Cost | Use when |
|--------|------------------|------|----------|
| Volume/disk encryption | Physical theft, raw snapshot access | Negligible CPU, near zero effort | Always, enable by default |
| TDE / managed DB encryption | Disk, backup and snapshot exposure | Small overhead; key management | Compliance baseline for databases |
| S3 SSE-KMS / CMEK | Storage-layer exposure with auditable keys | KMS request cost and quotas | Sensitive buckets; need audit and revocation |
| Field-level encryption | Injection, DBAs, DB replicas | No search or indexing; code and key complexity; migration pain | Truly sensitive columns |
| Tokenization | Merchant-side breach scope | A vault dependency and latency | Card numbers, SSNs |
| End-to-end encryption | The server itself | No server-side features; key loss means data loss | Messaging, private notes |
| Per-tenant keys | Tenant isolation and revocation | Many keys, more KMS usage | Enterprise SaaS, BYOK demands |

Latency and availability: a KMS call is a network dependency. If KMS is unreachable, reads of envelope-encrypted data fail unless DEKs are cached, so treat KMS as a critical dependency in your failure planning (see [Timeouts, Retries & Circuit Breakers](/chapters/timeouts-retries-circuit-breakers)).

## Common pitfalls

1. **Believing encryption at rest stops SQL injection or stolen app credentials.** The app decrypts transparently for those.
2. **Storing the key beside the data**: in the same database, repo, container image or environment of the same host with a broad IAM role.
3. **Nonce reuse with AES-GCM.** A fixed IV or a counter that resets after a restart breaks the scheme.
4. **Using ECB or unauthenticated CBC**, or inventing a cipher or custom "encryption" like XOR or base64 (encoding is not encryption).
5. **Hard-coding keys** or deriving them from a short string.
6. **Encrypting passwords** instead of hashing them.
7. **Unencrypted backups, logs and dumps**, or test environments that hold copies of production data.
8. **No rotation or recovery plan**: keys never rotated, or the only copy of a key lost, which is unrecoverable data loss.
9. **Over-broad key access**: every service and developer can call `Decrypt`. Use per-service IAM and monitor KMS audit logs.
10. **Forgetting AAD**, so an attacker with write access swaps encrypted values between rows or users.
11. **Searching with plain deterministic encryption** on low-cardinality data (like a "status" or birth year), leaking values by frequency analysis.

## Interview questions

### Q: What is the difference between encryption at rest and in transit, and does one replace the other?

In transit protects data moving between systems (TLS); at rest protects data stored on disks, databases and backups. They cover different attacker positions and neither replaces the other. A site with perfect TLS can still leak through a stolen unencrypted backup, and a fully encrypted disk is still sniffable if the traffic is plaintext.

### Q: Our database has encryption at rest enabled. Is a SQL injection attack still a problem?

Yes. Transparent encryption is applied below the query layer: the engine decrypts data for any authorized session, including the one the injected query runs in. It only helps if the disk or backup is stolen. To protect against injection you need parameterized queries, least-privilege DB accounts, and perhaps field-level encryption for the most sensitive columns.

### Q: Explain envelope encryption and why it is used.

Data is encrypted locally with a unique data key (DEK); the DEK is encrypted by a master key (KEK) held in a KMS/HSM, and the wrapped DEK is stored with the ciphertext. To read, you ask the KMS to unwrap the DEK. Reasons: KMS only handles tiny keys so it is fast and cheap per call, each object can have its own key to limit blast radius, rotating the KEK needs rewrapping only the DEKs, and the KMS provides IAM control and audit for each use.

### Q: How would you rotate an encryption key without downtime?

Add a new key version and encrypt all new data with it; store the key version ID with each ciphertext. Old data stays readable with the old version, since decrypt looks at the stored version. In the background, rewrap the DEKs (cheap) or re-encrypt data (expensive) lazily, and retire the old version once nothing references it. With envelope encryption, KEK rotation is just rewrapping DEKs.

### Q: Why is AES-GCM nonce reuse catastrophic?

GCM's confidentiality and authentication depend on a unique nonce per key. Reusing a nonce lets an attacker XOR two ciphertexts to learn the XOR of plaintexts, and it can leak the authentication subkey, allowing forgeries. Generate 96-bit random nonces (with bounded message counts per key) or use counters that persist safely, and rotate keys before the limits.

### Q: How would you let users search by email when the email column is encrypted?

Store a blind index: `HMAC-SHA256(indexKey, lowercase(email))` in a separate indexed column, keyed with a different key from the encryption key. The query computes the HMAC of the search term and does an equality match; the encrypted column holds the actual value. It supports exact match only and reveals equality between rows, so it is not suitable for low-entropy fields or partial-match queries.

### Q: How do you handle a request to delete a user's data when it also lives in backups?

Crypto-shredding: encrypt each user's (or tenant's) data with its own DEK and delete the key on request. All copies, including immutable backups, become unreadable. It requires per-subject key management, which is why it is typically used for regulated or enterprise data.

### Q: Where should you not use encryption?

Do not use it for passwords (hash them), for data that must be queried heavily with range scans or sorting, or as a replacement for access control and minimization. And do not use homegrown schemes. Stop collecting or delete the data when you can.

## Further reading

- OWASP Cheat Sheets: "Cryptographic Storage" and "Key Management".
- NIST SP 800-57, *Recommendation for Key Management*; NIST SP 800-38D (GCM).
- AWS docs: "AWS KMS concepts: envelope encryption" and the AWS Encryption SDK.
- Google Tink documentation (misuse-resistant crypto API).
- Node.js docs, `crypto.createCipheriv` and `crypto.randomBytes`.

## Hands-on practice

You will encrypt a field with AES-256-GCM using envelope encryption: a per-record data key encrypts the data, and a master key wraps the data key. Then you will rotate the master key without re-encrypting the data.

### Setup

Node.js 24 only (built-ins `node:http`, `node:crypto`, `fetch`); no packages needed.

```bash
node --version   # v24.x
mkdir lab && cd lab
```

### Steps

1. Create `vault.js`. Generate a 32-byte master key with `crypto.randomBytes(32)` and keep it in an environment variable as hex (`MASTER_KEY_V1`).
2. Write `encrypt(plaintext)`: generate a random 32-byte data key and 12-byte IV, encrypt with `crypto.createCipheriv('aes-256-gcm', ...)`, and collect the auth tag from `cipher.getAuthTag()`.
3. Wrap the data key with the master key (also AES-GCM, fresh IV) and return a JSON record `{ keyVersion, wrappedKey, iv, tag, ciphertext }`, all base64.
4. Write `decrypt(record)` that unwraps the data key and decrypts, calling `decipher.setAuthTag(...)`.
5. Tamper with one byte of `ciphertext` and confirm `decrypt` throws instead of returning garbage.
6. Add `MASTER_KEY_V2` and write `rewrap(record)` that unwraps with V1 and wraps with V2, leaving `ciphertext` untouched. Confirm the old record decrypts after rewrap with only V2 configured.

### Done when

- [ ] Encrypting the same plaintext twice yields different ciphertexts.
- [ ] A modified ciphertext or tag causes a decryption error.
- [ ] After `rewrap`, the `ciphertext` field is byte-identical and the record decrypts with V2 only.
- [ ] No key appears in the stored JSON in plaintext.

### Stretch

- Bind the record id as AAD (`cipher.setAAD`) and show that moving ciphertext to another record fails.
- Time rewrapping 100,000 records versus re-encrypting them.
