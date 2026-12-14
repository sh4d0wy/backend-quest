---
title: CDN & Object Storage (S3)
slug: cdn-object-storage
category: caching
order: 6
must: true
xp: 20
summary: How a CDN serves content from the edge, how object storage like S3 stores blobs durably and cheaply, and how the two combine with signed URLs and direct uploads in real backends.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Object storage** (Amazon S3, Google Cloud Storage, Azure Blob, MinIO) stores immutable-ish **blobs** by key in flat buckets over HTTP: virtually unlimited, very durable (S3 advertises 11 nines), cheap, but high-latency per request and **not** a file system or a database.
- A **CDN** (CloudFront, Cloudflare, Fastly, Akamai) is a geographically distributed **read-through cache**: edge servers near users serve cached copies of static (and increasingly dynamic) responses and fetch from your **origin** only on a miss.
- The standard pattern: **upload to object storage, serve through a CDN**. The app server handles metadata and authorization, and never proxies big files.
- Control caching with `Cache-Control` headers, **content-hashed URLs** (immutable assets cached for a year), and purge or short TTLs for things that change. Private content uses **signed URLs/cookies**.
- Uploads use **pre-signed URLs** so the browser sends bytes straight to S3, with multipart upload for big files. Keep the object key in your database.

## The problem they solve

A Node.js API in one region serving a 2 MB image to a user 10,000 km away is slow (round trips, TCP slow start, long-haul congestion) and expensive (your compute and egress carry every byte). Storing uploads on the app server's disk fails the moment you have two servers, a redeploy or autoscaling (instances are disposable).

So you split responsibilities:

- **Where bytes live durably**: object storage.
- **Where bytes are served fast**: a CDN edge near the user.
- **What the app does**: metadata, authorization, issuing short-lived URLs.

```mermaid
flowchart LR
    U[User browser] -->|1. GET /img/logo.3f9a.png| E[CDN edge, nearest PoP]
    E -->|hit: serve from edge cache| U
    E -->|2. miss| S[CDN regional shield cache]
    S -->|3. miss| O[(Origin: S3 bucket)]
    O -->|4. object + Cache-Control| S --> E
    E -->|5. cached for next users| U
    A[API server] -. presigned URLs, metadata .-> U
```
*Figure: a request travels edge, shield, origin. Most never reach the origin.*

## Object storage

### Model

- **Bucket** (a namespace, globally unique name in S3) containing **objects**: key (`users/42/avatar.png`), bytes, metadata (content type, custom headers), optional tags and version.
- **Flat namespace**: `/` in keys is only a convention; "folders" are key prefixes. Listing by prefix is paged (1000 keys per call) and slow for huge buckets, so never use it as a database.
- Accessed through an HTTP API (`PUT`, `GET`, `DELETE`, `HEAD`, `LIST`), authenticated with IAM credentials or signed requests.
- Objects are **replaced whole**, not edited in place. No append, no partial update (the multipart upload assembles a new object). Max single object 5 TB in S3.
- **Consistency**: S3 provides **strong read-after-write consistency** for new objects, overwrites and deletes (since December 2020). Older material describing eventual consistency for overwrites is outdated.
- **Durability** is multi-AZ replication (11 nines of durability) versus **availability** (S3 Standard 99.99% designed): these are different numbers.

### Storage classes and lifecycle

| Class | Use | Trade-off |
|-------|-----|-----------|
| Standard | Hot data | Highest storage price, no retrieval fee |
| Infrequent Access / One Zone IA | Rarely read | Cheaper storage, retrieval fee, minimum duration |
| Intelligent-Tiering | Unknown pattern | Automatic movement, small monitoring fee |
| Glacier (Instant / Flexible / Deep Archive) | Archives, compliance | Very cheap, retrieval takes minutes to hours |

**Lifecycle rules** transition or expire objects automatically (logs to Glacier after 30 days, delete after a year, abort incomplete multipart uploads). **Versioning** keeps old versions (protection against accidental deletes) and **replication** copies across regions.

### Cost model (a frequent interview angle)

You pay for storage (GB-month), requests (per 1000 `PUT`/`GET`), and **data transfer out** to the internet; transfer in is free, and traffic from S3 to CloudFront is free. The egress charge is why serving popular media directly from S3 is expensive and why a CDN with a high hit ratio is often cheaper as well as faster.

### Why not store files in the database?

Blobs bloat tables and backups, blow out the buffer pool, are slow to replicate, and cost database-grade storage prices. Store the **key and metadata** (size, content type, owner, checksum) in the database and the bytes in object storage. The trade-off: no transactional guarantee between the two, so handle orphans (a lifecycle rule or a cleanup job removes objects with no row).

### Pre-signed URLs and direct uploads

A pre-signed URL embeds a signature that grants a specific action on a specific key for a limited time, without sharing credentials.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as API server
    participant S as S3
    participant DB as Database
    B->>A: POST /uploads (filename, type, size)
    A->>A: authorize, validate type and size, choose key uploads/uuid
    A->>DB: INSERT file (status pending, key)
    A-->>B: presigned PUT URL (expires in 5 min)
    B->>S: PUT bytes directly to the URL
    S-->>B: 200
    B->>A: POST /uploads/:id/complete
    A->>S: HEAD object (verify size)
    A->>DB: UPDATE file status ready
```
*Figure: direct-to-S3 upload. The API never touches the bytes, so it needs no bandwidth or memory for them.*

```js
// AWS SDK v3
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';

const s3 = new S3Client({ region: 'eu-west-1' });

export async function createUploadUrl(userId, contentType) {
  const key = `uploads/${userId}/${randomUUID()}`;       // never trust a client filename as the key
  const url = await getSignedUrl(
    s3,
    new PutObjectCommand({ Bucket: process.env.BUCKET, Key: key, ContentType: contentType }),
    { expiresIn: 300 },
  );
  return { key, url };
}

export const createDownloadUrl = (key) =>
  getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.BUCKET, Key: key }), { expiresIn: 60 });
```

Design points: restrict content type and size (use a presigned **POST** policy with `content-length-range` if you need an enforced size limit), keep buckets **private** (Block Public Access on), validate after upload (scan, check magic bytes, resize in an async worker triggered by an S3 event), use **multipart upload** for files above ~100 MB (parallel parts, resumable, required above 5 GB), and configure **CORS** on the bucket for browser uploads.

## CDN

### What it does

A CDN has many **points of presence (PoPs)**. DNS or **anycast** routes the user to a nearby one. The edge server caches responses keyed by URL (plus selected headers or query params, the **cache key**). It also terminates TLS close to the user (faster handshakes), reuses long-lived connections to the origin, compresses (gzip/Brotli), and absorbs traffic spikes and some DDoS.

Benefits: lower latency, offloaded origin, higher availability (stale content can be served if the origin is down with `stale-if-error`), lower egress cost.

### Pull vs push

- **Pull CDN** (default): the first request misses, the edge fetches from the origin and caches it. Zero deployment work.
- **Push CDN**: you upload content to the CDN's storage in advance; suits large static libraries (software downloads) and avoids cold misses.

### Controlling the cache: headers

```
Cache-Control: public, max-age=31536000, immutable      # fingerprinted asset: cache a year
Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=30
Cache-Control: private, no-store                        # per-user data: never at shared caches
ETag: "9a3f..."      Vary: Accept-Encoding
```

- `max-age` applies to browsers and shared caches; `s-maxage` only to shared caches (CDNs) and overrides `max-age` there.
- `public` / `private`: whether shared caches may store it. `no-store` means do not keep it anywhere; `no-cache` means store but revalidate every time.
- `stale-while-revalidate` / `stale-if-error`: serve stale while refreshing, or when the origin is failing.
- `Vary` splits the cache by a request header (`Accept-Encoding`, `Accept-Language`). A careless `Vary: Cookie` or `Vary: User-Agent` destroys the hit ratio.

The full semantics are in [Client-Side / HTTP Caching](/chapters/http-caching). The CDN is the "shared cache" of that model.

### Invalidation: fingerprint, don't purge

```mermaid
flowchart TD
    D[Deploy new version] --> B[Build hashes file contents]
    B --> F[app.3f9a1c.js, logo.77be20.png]
    F --> H[HTML references new hashed URLs, short TTL]
    H --> N[Old URLs untouched, new URLs miss once, then are cached for a year]
```
*Figure: content-hashed filenames make a deploy an instant, free invalidation, because a new file has a new URL.*

- **Immutable, fingerprinted assets**: `Cache-Control: max-age=31536000, immutable`; never purge.
- **Mutable URLs** (an HTML page, `/avatars/42`): short TTL with revalidation, or an explicit **purge** (by URL, wildcard or **tag/surrogate key**). Purges take seconds, may be rate-limited or billed, and can miss browser copies. See [Cache Invalidation & TTL](/chapters/cache-invalidation-ttl).
- A common pitfall: a user replaces `avatar.png` at the same key but the CDN keeps serving the old one. Fix by writing to a **new key** (`avatars/42/<version>.png`) and updating the DB pointer.

### Private content

- **Signed URLs** (CloudFront signed URL, S3 presigned URL) are valid for a time window and a path; **signed cookies** grant access to many objects (video segments). CloudFront **Origin Access Control** lets only the CDN read the private bucket, so users cannot bypass the CDN or its signing.
- Keep a signed URL's expiry short, and note that a signed URL is a **bearer token**: anyone who has it can use it. Because each signed URL differs, make sure the CDN cache key ignores the signature query parameters, otherwise every user misses.

### Dynamic content and the edge

CDNs also accelerate **dynamic** APIs: TLS termination and connection reuse to the origin, short `s-maxage` on cacheable GETs (product listings), request collapsing (many simultaneous misses become one origin request, a defence against [stampedes](/chapters/cache-stampede)), and **edge compute** (Cloudflare Workers, CloudFront Functions, Lambda@Edge) for redirects, A/B tests, auth checks, header rewriting. They also front WAF and rate limiting. Also video: segments of HLS/DASH streams are small cacheable files, which is how streaming scales.

### Tiered caching ("origin shield")

A regional shield cache between edges and the origin means that when 200 PoPs all miss, the origin sees one request instead of 200. This is the same L1/L2 layering as in [Distributed Caching](/chapters/distributed-caching).

## Putting it together: a typical media app

1. Browser asks API for an upload URL, uploads straight to a private S3 bucket.
2. An S3 event triggers a worker that validates, strips EXIF, makes thumbnails and writes them back; the DB row becomes `ready`.
3. The API returns CDN URLs (`https://cdn.example.com/img/<id>/<version>_800.webp`) for public images, or short-lived signed URLs for private ones.
4. The CDN fetches from S3 (through Origin Access Control) once per PoP and serves millions of views.
5. Deleting a file marks the row deleted, removes the object (and purges the CDN if it is a mutable URL); lifecycle rules clean up leftovers.

## Real-world examples

- **Netflix Open Connect**: Netflix places its own cache appliances inside ISPs and pre-pushes popular titles during off-peak hours, a push CDN at the extreme.
- **Static front ends**: a React/Next build in S3 behind CloudFront or Cloudflare Pages; fingerprinted JS/CSS cached a year, `index.html` revalidated.
- **Dropbox, Slack, Instagram** store user files and images in object storage (Dropbox famously moved from S3 to its own "Magic Pocket" at scale) and serve them via CDN variants of the same image in different sizes.
- **npm, Docker Hub, Linux package mirrors** are mostly CDN-fronted object storage.
- **Data lakes**: Parquet files on S3 queried by Athena, Spark or Trino: object storage as the cheap, durable base layer for analytics.
- **Cloudflare/Fastly** absorb large volumetric DDoS at the edge, protecting origins.

## Trade-offs

- **Latency and cost vs staleness**: aggressive CDN caching is fastest and cheapest but harder to change; short TTLs and purges cost origin load.
- **Object storage vs file system or DB**: cheap, durable, scalable, but whole-object semantics, per-request latency (tens of ms), no atomic rename, no locking, and listing is slow.
- **Direct upload vs proxy through your server**: direct is scalable and cheap but you must validate afterwards and cannot easily inspect bytes in-flight.
- **Public vs signed access**: public URLs cache perfectly; signed URLs protect content but need cache-key care and expiry handling.
- **Vendor lock-in and egress cost**: S3 API is a de-facto standard (MinIO, R2, Backblaze B2 speak it), and Cloudflare R2 charges no egress fees, which changes the cost calculus.
- **Consistency**: CDNs are eventually consistent across PoPs; purge propagation is not instant.

## Common pitfalls

- **Public buckets** by mistake: a long list of data breaches. Keep Block Public Access on, serve via CDN with OAC, use least-privilege IAM.
- **Caching authenticated or personalized responses** at the CDN without `private`/`Vary` or a proper cache key, so one user's data is served to another.
- **Mutable URLs with long TTLs** and no purge plan; the site keeps showing the old logo.
- **Cache-key pollution**: tracking query parameters (`?utm_source=...`) each create a new cache entry; normalize or ignore them. Same for signed-URL parameters.
- **Uploading through the app server** so large files exhaust memory and workers; stream or use presigned URLs.
- **Using a user-supplied filename as the key** (path traversal-like overwrites, collisions, odd characters). Generate keys server-side.
- **No lifecycle rules**: abandoned multipart uploads and old logs accumulate cost forever.
- **Treating `LIST` as a query engine**, or hot prefixes with enormous request rates (S3 scales per prefix, roughly 3,500 writes and 5,500 reads per second per prefix; spread keys if needed).
- **Forgetting CORS** and `Content-Type` on uploads, which makes browsers reject or misinterpret files.
- **Ignoring the CDN as part of security**: not restricting origin access means attackers hit the origin directly and bypass WAF and rate limits.
- **No orphan cleanup** between the database and the bucket.

## Interview questions

### Q: What is a CDN and how does it speed up a site?

A network of geographically distributed edge servers that cache content. Users are routed (DNS/anycast) to a nearby edge, which serves cached objects without a long round trip to the origin, and fetches from the origin only on a miss. It also terminates TLS near users, reuses origin connections, compresses, and absorbs spikes, which lowers latency, origin load and egress cost.

### Q: Design the upload and delivery of user profile photos.

The client asks the API for a pre-signed PUT URL (after auth, content-type and size validation), uploads directly to a private S3 bucket under a server-generated key, then notifies the API to verify and mark it ready. A worker resizes it into several sizes. The database stores the key and metadata. Delivery goes through a CDN with the bucket as origin (Origin Access Control), using versioned keys so replacing a photo changes the URL and needs no purge. Add lifecycle rules for abandoned uploads and a cleanup for orphans.

### Q: How do you invalidate content on a CDN?

Prefer not to: use content-hashed URLs with a one-year `immutable` TTL for assets and short TTL or revalidation (`ETag`, `stale-while-revalidate`) for HTML and APIs. For urgent changes, purge by URL or surrogate key via the CDN API, knowing propagation takes seconds, is rate limited, and does not clear browsers.

### Q: What's the difference between `no-cache` and `no-store`?

`no-store` forbids storing the response anywhere. `no-cache` allows storing but requires revalidation with the origin before reuse (conditional request, often a cheap `304`). People often use `no-cache` when they mean `no-store`.

### Q: Why use pre-signed URLs?

They let the client talk directly to S3 for a single operation within a time window, without exposing credentials and without routing bytes through your servers, which saves bandwidth, memory and latency. The URL is a bearer token, so keep it short-lived, scoped to one key and method, and validate the result.

### Q: S3 vs EBS vs EFS?

S3 is object storage accessed over HTTP, virtually unlimited and cheap, whole-object operations. EBS is block storage attached to one EC2 instance (like a disk), low latency, for databases and boot volumes. EFS is a shared network file system (NFS) for many instances. Pick S3 for user uploads, backups, static assets and data lakes.

### Q: Is S3 eventually consistent?

Not any more: since December 2020, S3 provides strong read-after-write consistency for puts, overwrites, deletes and list operations. The CDN in front, however, is still eventually consistent, so a replaced object at the same URL may be stale at the edge until it expires or is purged.

### Q: How do you serve private files through a CDN?

Keep the bucket private, allow only the CDN to read it (OAC), and give users signed URLs or signed cookies with a short expiry. Exclude the signature parameters from the cache key so cached copies are shared, and ensure the CDN validates the signature before serving from cache.

### Q: How would you prevent the cache stampede when a popular object expires at the edge?

Use request collapsing/coalescing so concurrent misses make one origin fetch, an origin shield tier, `stale-while-revalidate` so users get the stale copy during refresh, and jittered TTLs. See [Cache Stampede](/chapters/cache-stampede).

## Further reading

- Amazon S3 User Guide: "Data consistency model", "Presigned URLs", "Storage classes", "Multipart upload".
- Amazon CloudFront Developer Guide: "Origin Access Control", "Cache key and origin requests", "Signed URLs and cookies".
- MDN, "HTTP caching" and RFC 9111 (`Cache-Control` semantics), RFC 8246 (`immutable`), RFC 5861 (`stale-while-revalidate`, `stale-if-error`).
- Netflix Technology Blog, "Open Connect".
- Cloudflare Learning Center, "What is a CDN?" and "Anycast".

## Hands-on practice

Run an S3-compatible object store locally, upload a file, and give out a time-limited pre-signed URL. This exercises the chapter's core idea: serve large static objects from object storage via signed URLs and cacheable headers, not through your app server.

### Setup

Docker and Node.js 24. Run `docker run -d --name minio -p 9000:9000 -p 9001:9001 -e MINIO_ROOT_USER=admin -e MINIO_ROOT_PASSWORD=password123 minio/minio server /data --console-address ":9001"`, then `npm i @aws-sdk/client-s3 @aws-sdk/s3-request-presigner`.

### Steps

1. Open `http://localhost:9001`, log in, and create a bucket named `media` (keep it private).
2. Create an `S3Client` with `endpoint: 'http://localhost:9000'`, `forcePathStyle: true` and the admin credentials.
3. Upload `logo.png` with `PutObjectCommand` and `CacheControl: 'public, max-age=31536000, immutable'`, using a content-hash filename such as `logo.3f2a.png`.
4. Generate a pre-signed GET URL with `getSignedUrl(client, new GetObjectCommand({...}), { expiresIn: 30 })` and download it with curl.
5. Wait 30 seconds and retry; record the error.
6. Request the object without a signature and record the status.
7. Run `curl -I` on the signed URL and check the `Cache-Control` and `ETag` headers.

### Done when

- [ ] The signed URL downloads the file before expiry and fails after.
- [ ] The unsigned request is rejected with 403.
- [ ] The object carries the immutable `Cache-Control` header you set.
- [ ] You can sketch where a CDN would sit in front of this bucket and what the cache key would be.

### Stretch

- Generate a pre-signed PUT URL and upload straight from curl.
- Put Nginx with `proxy_cache` in front of MinIO as a toy CDN and show an `X-Cache: HIT` header.
