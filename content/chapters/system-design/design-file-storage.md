---
title: Design Google Drive / File Storage
slug: design-file-storage
category: system-design
order: 12
must: false
xp: 10
summary: Store, sync and share files across devices using chunked content-addressed storage, metadata services, delta sync and conflict handling.
readingMinutes: 14
exercises: []
---

## TL;DR

- A file storage and sync service (Google Drive, Dropbox) separates **file bytes** from **file metadata**. Bytes live in cheap, durable **object storage**; metadata (names, folders, versions, permissions) lives in a database.
- Files are split into **chunks** (for example 4 MB), each identified by a **content hash**. Chunking enables resumable uploads, **delta sync** (upload only changed chunks), parallel transfer and **deduplication**.
- Clients upload and download **directly to storage** with pre-signed URLs; application servers handle only metadata.
- Sync works by a **change feed**: each device remembers a cursor and asks "what changed since version N?". Notifications (long polling or push) tell it to ask.
- The hard problems are **consistency** of the metadata (a file version must only become visible when all chunks are stored), **conflicts** from offline edits, and **sharing and permissions** at scale.

## Step 1: Requirements

**Functional**
- Upload and download files (up to say 10 GB), organise in folders.
- Automatic sync across a user's devices; offline edits sync later.
- Share files and folders with users or links, with view/edit permissions.
- File version history and restore; trash.
- Optional: real-time collaborative editing (Google Docs) and full-text search. Ask, and usually descope. Collaborative editing needs operational transforms or CRDTs and is a separate design.

**Non-functional**
- **Durability above all**: losing a user's file is the worst failure (target eleven nines, like S3).
- Reliable and fast sync: changes appear on other devices within seconds.
- High availability for reads; metadata updates need strong consistency per file/folder.
- Bandwidth efficiency: big files, flaky mobile networks.
- Security: encryption in transit and at rest ([HTTPS & TLS](/chapters/https-tls), [Encryption at Rest](/chapters/encryption-at-rest)), access control.

## Step 2: Estimates

Assume 100 million users, 10 million DAU, 15 GB free quota with an average of 5 GB used.

- Storage: 100M x 5 GB = **500 PB** raw. With deduplication and compression it is less, but replicated or erasure coded it needs hundreds of PB. Object storage with erasure coding (about 1.4 to 1.5x overhead instead of 3x replication) is the economical answer.
- Files per user about 200, so 20 billion file records. Metadata at 1 KB each is about 20 TB, which is sharded SQL territory ([Sharding](/chapters/sharding-partitioning)).
- Upload traffic: 10M DAU x 2 files x 1 MB average = 20 TB/day, about 230 MB/s average; peaks several times that. Downloads are somewhat higher. Large but not extreme; spread across object storage and CDN ([CDN & Object Storage](/chapters/cdn-object-storage)).
- Metadata QPS: each device polls or is notified, and syncs touch metadata often: tens of thousands of QPS, mostly reads.

Method: [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation).

## Step 3: API

```http
POST /v1/files/uploads            { path, size, chunkHashes: [h1,h2,...] }
   -> { uploadId, missingChunks: [h2], uploadUrls: { h2: "https://storage/...signed" } }     # dedup: only missing ones
PUT  <signed url>                 (chunk bytes, directly to object storage)
POST /v1/files/uploads/{id}/commit -> { fileId, version: 7 }                                # makes the new version visible, atomically
GET  /v1/files/{id}               -> metadata + chunk list (or signed download URLs)
GET  /v1/changes?cursor=9981      -> { changes: [...], nextCursor }                         # sync feed
POST /v1/files/{id}/share         { principal, role }
```

The two-step upload-then-commit is the crux: bytes arrive first, and only the `commit` call, which verifies all chunks exist, creates the new version in metadata. A half-uploaded file is therefore never visible. Commit is idempotent ([Idempotency](/chapters/idempotency)).

## Step 4: Data model

| Store | Content | Notes |
|---|---|---|
| `file` | id, owner, parent_id, name, type, current_version, deleted | Folder tree as parent pointers; shard by owner/user id |
| `file_version` | file_id, version, size, chunk_list (ordered hashes), created_by, device | Immutable; history for free |
| `chunk` | hash (primary key), size, storage_location, refcount | Global dedup index |
| `permission` | file_id, principal (user/group/link), role | Inherited down the folder tree |
| `change_log` | user_id, seq (monotonic), file_id, op | The sync feed; per-user ordered |
| Object storage | chunk bytes keyed by hash | Immutable objects |

Folder tree: parent pointers are simple and make rename and move O(1) (one row changes). Listing a folder is `WHERE parent_id = ?`. Deep "all descendants" queries need materialised paths or a closure table. See [Data Modeling](/chapters/data-modeling-schema-design) and [SQL vs NoSQL](/chapters/sql-vs-nosql): a sharded relational store gives the transactions metadata needs.

## Step 5: High-level design

```mermaid
flowchart LR
    DC["Desktop / mobile client"] -- "metadata API" --> GW["API gateway"]
    GW --> MS["Metadata service"]
    MS --> MDB[("Metadata DB (sharded by user)")]
    MS --> CACHE[("Redis cache")]
    DC -- "chunk PUT/GET via signed URLs" --> OBJ[("Object storage (erasure coded, multi-AZ)")]
    MS --> Q["Event queue / log"]
    Q --> NS["Notification service (long poll / WebSocket)"]
    NS -- "something changed" --> DC
    Q --> IDX["Search indexer"]
    Q --> AV["Virus scan, thumbnailer, previews"]
    Q --> GC["Garbage collector (refcounts)"]
```

Block servers are optional: some designs run a **block service** that chunks, compresses and encrypts on behalf of the client, but the modern default is client-side chunking with direct-to-storage transfer.

## Step 6: Deep dives

### Chunking, dedup and delta sync

A client splits a file into chunks and computes a hash (SHA-256) per chunk.

- **Fixed-size chunks** are simple, but inserting one byte at the start shifts every boundary, so every chunk changes. **Content-defined chunking** (a rolling hash such as Rabin fingerprinting chooses boundaries) keeps boundaries stable after insertions, so only nearby chunks change. Dropbox-style systems use fixed 4 MB blocks; rsync-style tools and backup systems use content-defined chunking.
- **Delta sync**: on edit, hash again; only chunks whose hash is new are uploaded. Editing a 1 GB file's last page uploads one chunk, not 1 GB.
- **Deduplication**: the `upload` request lists chunk hashes; the server replies with only the missing ones. Same chunk uploaded by anyone is stored once. Global cross-user dedup can leak information ("does anyone already have this file?" side channel) and conflicts with per-user encryption, so many services dedupe only within an account or only for non-sensitive content.
- **Resumable**: an interrupted upload resumes by asking which chunks are missing.
- **Integrity**: the hash doubles as a checksum; verify on upload and download.

```js
// client: chunk a file and ask the server what is missing
const crypto = require('node:crypto');
const fs = require('node:fs');
async function planUpload(path, chunkSize = 4 * 1024 * 1024) {
  const hashes = [];
  for await (const buf of fs.createReadStream(path, { highWaterMark: chunkSize })) {
    hashes.push(crypto.createHash('sha256').update(buf).digest('hex'));
  }
  return hashes; // POST /uploads { chunkHashes } -> server returns missingChunks + signed URLs
}
```

### Sync: change feed and notifications

Every metadata change appends a record to the user's `change_log` with a monotonically increasing sequence number. A device stores its **cursor**, the last sequence it applied. To sync: `GET /changes?cursor=N` returns everything after N. To avoid polling constantly, the device holds a **long-poll** or WebSocket connection ([Long Polling](/chapters/long-polling), [WebSockets](/chapters/websockets-real-time)); the server only says "changes available", and the client then pulls. The pull model keeps notifications tiny and makes missed notifications harmless: the next pull catches up. Shared folders write change records for each participant (fan-out on write, see [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull)); for folders shared with thousands of people, fan out lazily or use pull.

```mermaid
sequenceDiagram
    autonumber
    participant A as Device A
    participant M as Metadata service
    participant S as Object storage
    participant B as Device B
    A->>M: begin upload (chunk hashes)
    M-->>A: missing chunks + signed URLs
    A->>S: PUT chunk h2
    A->>M: commit (file, base version 6)
    M->>M: txn: verify chunks, insert version 7, append change_log
    M-->>B: notify (long poll returns)
    B->>M: GET /changes?cursor=9981
    M-->>B: file 42 now v7, chunks [h1,h2,h3]
    B->>S: GET chunk h2 (others cached locally)
    B->>B: reassemble file
```

### Conflicts

Device A and B edit the same file offline from version 6. A commits first (version 7). B commits with `base version 6`: the server sees `current_version != base` and rejects with a conflict, an **optimistic concurrency** check ([Optimistic vs Pessimistic Locking](/chapters/optimistic-vs-pessimistic-locking)). Policy: keep both. B's copy becomes "report (conflicted copy from B).docx" and syncs as a new file; the user merges. Automatic merging only works for formats the system understands (text, or collaborative documents using OT/CRDT). Deleting while another device edits follows a similar rule: a delete of an old version loses to a newer edit.

### Metadata consistency

Metadata operations (rename, move, delete, share) need atomicity within an owner's tree. Shard metadata by user so most operations are single-shard transactions ([ACID Transactions](/chapters/acid-transactions)). Cross-user operations (share a folder) write permission rows and a change-log entry on the recipient's shard via an event, with idempotent handlers ([Transactional Outbox](/chapters/transactional-outbox)). Cache hot metadata (folder listings, permission checks) in Redis with invalidation on writes ([Cache Invalidation & TTL](/chapters/cache-invalidation-ttl)).

### Durability, storage tiers and garbage collection

- Object storage replicates or erasure-codes chunks across zones, with periodic checksum scrubbing. Add cross-region replication for disaster recovery ([Disaster Recovery](/chapters/disaster-recovery)).
- Versions share chunks, so deleting a version cannot delete its chunks blindly. Keep a **reference count** (or run mark-and-sweep garbage collection) and delete a chunk only when no version references it, and only after a grace period to avoid racing a concurrent upload that is about to reference it.
- Tier old, unaccessed versions to colder storage; keep recent versions hot. Trash retention (30 days) delays physical deletion.
- Back up the metadata database separately: lost metadata means chunks without names.

### Sharing and permissions

Permissions attach to a file or folder and inherit downward. Checking "can user U read file F" walks up the ancestors, so cache the effective permission or denormalise a path of ancestor ids. Link sharing uses an unguessable random token with an optional expiry and password. Downloads go through short-lived signed URLs after the check; the object store never sees user identity. See [Authentication vs Authorization](/chapters/authentication-vs-authorization) and [RBAC](/chapters/rbac).

### Security

Encrypt chunks at rest with per-file or per-user data keys, protected by a key management service (envelope encryption). True end-to-end encryption, where the server cannot read content, breaks server-side dedup, search, previews and virus scanning, so it is a product decision. Scan uploads asynchronously for malware, and rate limit abusive clients ([Rate Limiting](/chapters/rate-limiting)).

## Step 7: Scaling and bottlenecks

- Metadata DB: shard by user id; hot shared folders and enterprise accounts need special handling.
- Object storage scales horizontally by design; use multipart upload, and avoid hot key prefixes where the store limits per-prefix request rates (hash-prefix the keys).
- Large file transfer: parallel chunk upload, adaptive concurrency, bandwidth throttling on clients.
- Notification fan-out: shard connection servers by user id with a connection registry ([Load Balancing](/chapters/load-balancing)).
- Downloads of popular shared files go through the CDN with signed URLs ([HTTP Caching](/chapters/http-caching)).
- Background workers (thumbnails, scanning, indexing) are queue-driven and autoscaled ([Async Processing & Background Jobs](/chapters/async-processing-background-jobs)).

## Real-world examples

- **Dropbox** pioneered block-level sync with 4 MB blocks, content hashing, dedup and a metadata store ("Edgestore") separate from block storage ("Magic Pocket", its own exabyte-scale storage system built after leaving S3).
- **Google Drive** stores bytes in Google's distributed storage (Colossus) with metadata in Spanner-class systems; native Docs use real-time collaboration via operational transformation.
- **Amazon S3** is the usual building block: eleven nines durability, multipart upload, pre-signed URLs, versioning and lifecycle rules.
- **rsync and git** show the same ideas at smaller scale: delta transfer and content-addressed storage.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Chunking | Fixed-size: simple, poor on insertions | Content-defined: stable boundaries, more CPU and complexity |
| Chunk size | Small: better dedup and delta, more metadata and requests | Large: less overhead, wasteful re-uploads |
| Dedup scope | Global: biggest savings, privacy side channel | Per-user: safer, less saving |
| Sync | Pull with notification hint: robust | Push full change payloads: faster, fragile |
| Conflicts | Keep both copies: never loses data | Last writer wins: simple, silently loses edits |
| Storage durability | 3x replication: simple, fast reads | Erasure coding: cheaper, costlier repair/reads |

## Common pitfalls

- Streaming file bytes through application servers instead of signed URLs.
- Making a file visible before all chunks are verified.
- Last-writer-wins conflict resolution that silently destroys edits.
- Deleting shared chunks when one version is deleted (no refcount or grace period).
- Fixed-size chunks with a naive insert-shifts-everything pattern for text files.
- Polling the metadata API every second from millions of devices.
- Recursive permission checks without caching.
- Forgetting upload cleanup: abandoned multipart uploads and unreferenced chunks cost real money.

## Interview questions

**1. How do you upload a 5 GB file reliably over a flaky connection?**
Chunk it, upload chunks directly to object storage in parallel with signed URLs, track which chunks exist, resume by uploading missing ones, then commit atomically.

**2. How does the system sync only what changed?**
Hash chunks; upload only unseen hashes; metadata version lists the chunk hashes; other devices download only chunks they do not already have.

**3. How do you detect and handle edit conflicts?**
Commits carry a base version; mismatch returns conflict (optimistic concurrency); keep both copies and let the user reconcile, or merge for structured formats.

**4. How do you keep metadata and blobs consistent?**
Blob first, then metadata commit that verifies the blobs. Orphan blobs from failed commits are garbage collected; metadata never points at missing chunks.

**5. How does device sync know there is news?**
Per-user monotonic change log with cursors, with long-poll or WebSocket notifications as a hint to pull.

**6. How do you delete data safely with deduplication?**
Reference counts or mark-and-sweep with a grace period; only physically delete unreferenced chunks, after trash retention.

**7. Where would you add real-time collaboration?**
A separate document service using OT or CRDTs over WebSockets, storing periodic snapshots as normal file versions.

## Further reading

- [CDN & Object Storage](/chapters/cdn-object-storage), [Design YouTube / Video Streaming](/chapters/design-video-streaming), [Design Chat System](/chapters/design-chat-system), [Consistent Hashing](/chapters/consistent-hashing).
- Dropbox Tech Blog on Magic Pocket and sync engine; Amazon S3 documentation; the rsync algorithm paper by Tridgell and Mackerras.

## Hands-on practice

Build a tiny Dropbox-style store that splits files into content-addressed chunks, deduplicates them, and uploads only the chunks that changed. It exercises the chapter's chunking, hashing, and metadata-versus-blob separation.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `store.mjs` with `chunk(buffer, size=1024*1024)` returning an array of buffers and `hash(buf)` using `node:crypto` SHA-256.
2. Implement a blob store as a directory `blobs/<hash>`; `putChunk` writes only if the file does not already exist.
3. Implement a metadata store as a JSON file mapping `path -> {version, chunks: [hash...]}`. `upload(path, buffer)` chunks, stores missing chunks only, and appends a new version.
4. Implement `download(path, version)` that reassembles chunks and verify it with a hash comparison against the original.
5. Test: upload a 20 MB random file, change 100 bytes in the middle, upload again. Print how many chunks were new.
6. In `design.md` draw a Mermaid diagram of client, metadata service, and blob store, and note what you would change for fixed-size versus content-defined chunking.

### Done when

- [ ] Re-uploading an identical file writes 0 new chunks.
- [ ] Changing a few bytes in one place writes only the affected chunk(s) (note: inserting bytes shifts all later fixed-size chunks).
- [ ] Download of any version returns bytes with a matching SHA-256.
- [ ] You can explain the insert-shift problem in your own words and why content-defined chunking fixes it.

### Stretch

- Implement a simple rolling-hash content-defined chunker and compare new-chunk counts for an insertion.
- Add reference counting so deleting a version garbage-collects unreferenced chunks.
