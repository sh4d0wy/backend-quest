---
question: "Organizers upload a 2 GB press kit, then fix one slide and upload it again. How do you avoid sending 2 GB twice, what if the upload dies at 90%, and how do you store a million near-identical files once? What does chunking cost you, and what does a single inserted byte do to fixed-size chunks?"
---

You will write a chunked, resumable, deduplicating uploader against object storage and the design behind it. Read [Design Google Drive / File Storage](/chapters/design-file-storage) first. Needs `cdn-object-storage` (MinIO). It is a stretch task.

### What to build

**1. `scripts/upload-chunked.js <file>`.** It reads the settings `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` from the environment (the same as the server).

- It cuts the file into chunks of 1 MiB (the last one is shorter), and handles them **one after the other, in order** (a real client would upload several in parallel; keep it simple here).
- A chunk is stored under the key `chunks/<sha256 of the chunk, hex>`. Before uploading a chunk it asks the store with a `HEAD` request and skips it when it exists. Same bytes, same key, so the same chunk of two different files exists once.
- When every chunk is stored it uploads the manifest `manifests/<sha256 of the whole file, hex>.json` with `{"name", "size", "chunks": ["<sha256>", ...]}`. The manifest is the **last** thing it writes, so a manifest never points at a missing chunk.
- It prints one JSON line `{"chunks": 6, "uploaded": 4, "skipped": 2, "manifest": "manifests/..."}` and exits `0`.
- `UPLOAD_FAIL_AFTER=<n>` (default off) makes it exit with code `1` after it has uploaded `n` chunks, before the manifest, as if the connection died.
- `node scripts/upload-chunked.js --download <manifestKey> <outFile>` reads the manifest, fetches the chunks in order, checks each against its hash (exit `1` on a mismatch) and writes the file.

**2. The document** `docs/design/file-storage.md` with the headings of `system-design-interview-framework`. Numbers: 100 million users with 2 GB each is how many PB before deduplication, and how many with 30% of the chunks shared? 1 MiB against 4 MiB chunks for a 2 GB file: manifest size, requests per upload, the cost of the `HEAD` per chunk. Explain what a **single inserted byte at the start of a file** does to fixed-size chunks, and how content-defined chunking (a rolling hash picks the cut points) fixes it and what it costs. Cover metadata against blobs (what lives in Postgres, what in the object store), sync conflicts, sharing permissions, and deleting a chunk that other files still use (reference counts or garbage collection).

Needs: container `ticketing-minio` on 9010. The app is not needed, except to empty the bucket: start it once with `S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1 RESET_DB=1 node src/app.js`, then stop it. Earlier checks do not change.

### Done when

Make a file of 5 MiB and 100 bytes, so 6 chunks, and a copy that differs in the third chunk only:

```bash
export S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1
head -c 5242980 /dev/urandom > out/f1.bin
cp out/f1.bin out/f2.bin; printf '\0\0\0\0\0\0\0\0' | dd of=out/f2.bin bs=1 seek=2097162 conv=notrunc 2>/dev/null
(printf 'X'; cat out/f1.bin) > out/f3.bin
up() { node scripts/upload-chunked.js "$@" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); [r.chunks, r.uploaded, r.skipped].join(' ')"; }
```

- [ ] An upload that dies halfway leaves no manifest, and the retry sends only what is missing. With `UPLOAD_FAIL_AFTER=2` the script exits with `1`; the retry uploads the other 4 and skips the 2 that are there. Expected: `1`, then `6 4 2`:

  ```bash
  UPLOAD_FAIL_AFTER=2 node scripts/upload-chunked.js out/f1.bin >/dev/null 2>&1; echo $?
  up out/f1.bin
  ```
- [ ] The same file again sends nothing. A file with one changed chunk sends exactly one. Expected: `6 0 6`, then `6 1 5`:

  ```bash
  up out/f1.bin
  up out/f2.bin
  ```
- [ ] The known limit of fixed-size chunks: one byte added at the front moves every boundary, so nothing is shared. Expected: `6 6 0`:

  ```bash
  up out/f3.bin
  ```
- [ ] Download rebuilds the file bit for bit, from the manifest only. Expected: `same`:

  ```bash
  M=$(node scripts/upload-chunked.js out/f2.bin | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).manifest")
  node scripts/upload-chunked.js --download "$M" out/back.bin && cmp -s out/back.bin out/f2.bin && echo same
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/file-storage.md --mention dedup,"content-defined",manifest,"reference count"
  ```
