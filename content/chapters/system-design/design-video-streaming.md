---
title: Design YouTube / Video Streaming
slug: design-video-streaming
category: system-design
order: 10
must: false
xp: 10
summary: Upload, transcode and deliver video at planet scale with adaptive bitrate streaming, a CDN, and a separate path for live streams.
readingMinutes: 15
exercises: []
---

## TL;DR

- A video platform has two very different paths: the **upload and processing pipeline** (write-heavy, asynchronous, CPU-bound) and the **playback path** (read-heavy, latency-sensitive, served almost entirely by a **CDN**).
- Uploaded video is **transcoded** into many resolutions and bitrates, then cut into short **segments** (2 to 10 seconds) described by a manifest. Players use **adaptive bitrate streaming (ABR)**, HLS or MPEG-DASH, switching quality per segment as bandwidth changes.
- Bytes go to **object storage**; metadata (title, owner, view counts) goes to a database. Never stream video through your application servers.
- Bandwidth is the dominant cost, so the design is mostly about CDN hit ratio, cache tiers and pushing popular content close to users.
- **Live streaming** (Hotstar cricket) adds a strict latency budget and an enormous synchronous audience: ingest, real-time transcode, segment, and fan out through a CDN with request collapsing.

## Step 1: Requirements

**Functional**
- Upload videos (up to several GB); the system processes them for playback on any device.
- Watch with fast start and no buffering; seek; quality adapts to network.
- Search, recommendations, comments, likes, view counts (often descoped; ask).
- Optionally live streaming.

**Non-functional**
- Smooth playback: start in under 2 seconds, rebuffering rare.
- Highly available playback; upload and processing can be slower but must be reliable and resumable.
- Scalable: billions of views, huge storage growth, petabytes of egress.
- Cost-efficient: egress and storage are where the money goes.
- Eventual consistency is fine for counts and recommendations.

## Step 2: Estimates

Assume 500 million DAU, each watching 5 videos a day averaging 5 minutes, at an average delivered bitrate of about 2.5 Mbps (roughly 0.3 MB/s).

- Watch time: 500M x 5 x 5 min = 12.5 billion minutes per day.
- Egress: 12.5B min x 60 s x 0.3 MB/s = about 225 billion MB = **225 PB per day**, or around 21 Tbps average. Peak is perhaps 2 to 3 times that. This is why a CDN is non-negotiable; see [CDN & Object Storage](/chapters/cdn-object-storage).
- Uploads: say 500,000 new hours per day (YouTube publicly cited around 500 hours of video uploaded **per minute**, which is about 720,000 hours per day; the exact figure changes). At a 1 GB per hour original, that is roughly 0.5 to 0.7 PB of raw uploads per day. After transcoding to a ladder of renditions the stored size is roughly 2 to 3 times the original.
- Storage grows by on the order of 1 to 2 PB per day, forever. Tiering old, rarely watched videos to cheaper storage matters.

See [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation) for the method. The takeaway: reads (egress) dwarf everything, and the long tail of videos is rarely watched.

## Step 3: API

```http
POST /v1/videos                      { title, description }  -> 201 { videoId, uploadUrl }   (creates metadata + resumable upload session)
PUT  <uploadUrl>                     (chunked / resumable upload straight to object storage, bypasses app servers)
GET  /v1/videos/{id}                 -> metadata + manifestUrl + status (PROCESSING | READY | FAILED)
GET  <cdn>/v/{id}/master.m3u8        -> HLS master playlist  (segments: .../720p/seg_0001.ts|m4s)
GET  /v1/search?q=...   |   POST /v1/videos/{id}/view   |   POST /v1/videos/{id}/like
```

Issue a **pre-signed URL** so the client uploads directly to object storage; application servers only coordinate. For large files use multipart / resumable uploads (e.g. S3 multipart, tus protocol) so a dropped connection resumes from the last chunk. See [Design Google Drive / File Storage](/chapters/design-file-storage) for chunking details.

## Step 4: Data model

- **Metadata DB** (video id, owner, title, status, duration, renditions, created_at): relational or wide-column; sharded by video id; heavily cached. See [Data Modeling](/chapters/data-modeling-schema-design) and [Sharding](/chapters/sharding-partitioning).
- **Object storage**: originals and every rendition and segment, keyed `videos/{id}/{rendition}/{segment}`.
- **Counters** (views, likes): high-write; accumulate in Redis or a stream and flush in batches ([Hot Keys](/chapters/hot-keys)). Approximate is acceptable.
- **Search index** (Elasticsearch/OpenSearch) fed by [change data capture](/chapters/change-data-capture).

## Step 5: High-level design

```mermaid
flowchart TB
    subgraph Upload path
      C1["Creator client"] -- "resumable upload (pre-signed URL)" --> OS[("Object storage: originals")]
      OS -- "upload complete event" --> Q["Queue (Kafka / SQS)"]
      Q --> SPLIT["Splitter: GOP-aligned chunks"]
      SPLIT --> TW["Transcode workers (CPU/GPU fleet): 240p to 4K, H.264/VP9/AV1"]
      TW --> PK["Packager: HLS/DASH segments + manifest"]
      PK --> OS2[("Object storage: renditions")]
      PK --> META[("Metadata DB: status READY")]
    end
    subgraph Playback path
      V["Viewer player"] --> API["API: metadata, auth, signed URLs"]
      API --> META
      V -- "manifest + segments" --> CDN["CDN edge"]
      CDN -- "miss" --> SH["Origin shield / regional cache"]
      SH -- "miss" --> OS2
    end
```

## Step 6: Deep dives

### Transcoding pipeline

Raw uploads are unplayable at scale: wrong codec, huge bitrate, one resolution. The pipeline produces a **bitrate ladder**, e.g. 240p, 360p, 480p, 720p, 1080p, 4K, in one or more codecs (H.264 for compatibility; VP9 or AV1 for better compression at higher CPU cost).

Transcoding is embarrassingly parallel if you split the source at keyframe boundaries (GOP-aligned chunks) and process chunks on many workers, then stitch. Model it as a DAG of tasks (inspect, split, transcode per rendition, generate thumbnails, package, update metadata) driven by a queue. Workers are stateless and idempotent: re-running a chunk overwrites the same output key. Failures retry, with a [dead-letter queue](/chapters/dead-letter-queue) for poison videos. See [Async Processing & Background Jobs](/chapters/async-processing-background-jobs) and [Delivery Guarantees & Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers).

Publish a low-resolution rendition first so the video is watchable quickly, then add higher ones. Popular codecs like AV1 are only worth the encode cost for videos likely to get many views, so platforms encode expensive codecs lazily based on view counts.

### Adaptive bitrate streaming (HLS / DASH)

The packager cuts each rendition into segments of about 2 to 6 seconds and writes a **manifest** listing them. HLS uses an `.m3u8` playlist (a master playlist lists variants, each variant playlist lists segments); DASH uses an `.mpd` file.

The **player** measures throughput and buffer level and picks the rendition for the next segment. If bandwidth drops, it switches down seamlessly at the next segment boundary. Because everything is plain HTTP file fetches, it rides on ordinary CDNs and caches: no special streaming server.

```mermaid
sequenceDiagram
    autonumber
    participant P as Player
    participant CDN as CDN edge
    participant O as Origin storage
    P->>CDN: GET master.m3u8
    CDN->>O: (cache miss) fetch
    O-->>CDN: playlist
    CDN-->>P: variants: 360p, 720p, 1080p
    P->>CDN: GET 720p/seg_001 (start at a safe quality)
    CDN-->>P: segment (cached)
    Note over P: measures throughput and buffer
    P->>CDN: GET 1080p/seg_002 (bandwidth improved)
    P->>CDN: GET 480p/seg_003 (bandwidth dropped)
```

### CDN strategy

Reads are the whole game. Layers: **edge caches** near users (many small locations), **regional/origin shield** caches that collapse misses so origin storage sees each segment once, then object storage. Video popularity is heavily skewed (a Zipf-like long tail): a small fraction of videos gets most views, so a modest edge cache has a high hit ratio for the head, and tail videos are served from regional or origin tiers. Large platforms go further: Netflix Open Connect places appliances inside ISP networks and pre-positions popular titles overnight; YouTube/Google runs similar edge caches (GGC).

Protect content with **signed URLs or tokens** with short expiry, and DRM (Widevine, FairPlay, PlayReady) for premium content. See [HTTP Caching](/chapters/http-caching) and [Caching Strategies](/chapters/caching-strategies): segments are immutable, so they carry very long `Cache-Control` lifetimes, while manifests (especially for live) get short ones.

### Metadata, views and recommendations

The metadata API is a classic cached read path. View counts: increment a counter per play event, aggregate through a stream ([Stream Processing](/chapters/stream-processing)), and flush periodically; do not do `UPDATE videos SET views = views + 1` per view on a hot row. Recommendations and search are separate services consuming event streams; they are out of core scope but name them.

### Live streaming (the Hotstar case)

Live differs in that content is produced and consumed in real time:

1. Encoder at the venue sends **RTMP/SRT** to an ingest point.
2. A live transcoder produces the bitrate ladder in real time.
3. A packager writes short segments (1 to 6 s; "low-latency HLS/DASH" uses partial segments) and continually updates the manifest.
4. The CDN serves segments to millions of viewers fetching the same new segment within a second.

Key problems: **origin protection**. When a new segment appears, every edge cache misses simultaneously. Use request collapsing at edge and shield tiers so one request per segment reaches the origin: this is a [cache stampede](/chapters/cache-stampede) by design. Latency is traded against stability: typical HLS live is 10 to 30 seconds behind real time, low-latency modes reach 2 to 5 seconds, WebRTC reaches sub-second but does not scale cheaply to millions. **Scaling the audience** is almost purely a CDN problem; the surge at a big match (tens of millions of concurrent viewers on Hotstar) needs capacity pre-warmed and [autoscaling](/chapters/autoscaling) for the API and auth tier driven by scheduled events, not just reactive metrics. Plan [graceful degradation](/chapters/graceful-degradation): drop to lower bitrates, turn off non-essential features like live comments or recommendations before the video path suffers. See also [Load Shedding](/chapters/load-shedding) and [Load Testing](/chapters/load-testing).

### Reliability

Keep originals (cheap cold storage) so you can re-encode when new codecs appear. Replicate object storage across zones or regions ([Multi-Region Deployment](/chapters/multi-region-deployment)). Uploads are resumable; processing is retryable; playback survives an origin outage because the CDN keeps serving cached segments.

## Step 7: Scaling and bottlenecks

- **Bandwidth/egress cost**: maximise hit ratio, use the cheapest efficient codec for popular content, negotiate peering or place caches inside ISPs.
- **Transcoding compute**: autoscale a spot/preemptible worker fleet from queue depth; prioritise queues (new popular creators first).
- **Storage growth**: lifecycle policies to colder tiers; dedupe re-uploads by content hash; delete abandoned partial uploads.
- **Metadata hot rows**: cache aggressively, shard by id, batch counters.
- **Thundering herds on premiere or live start**: pre-warm caches, schedule manifests, request collapsing.

## Real-world examples

- **YouTube**: uploads are transcoded into multiple formats; DASH-based adaptive streaming; global Google edge cache network.
- **Netflix**: encodes each title into many renditions (per-title and per-shot optimisation), pre-positions content on Open Connect appliances at ISPs, and uses its control plane in AWS for browse, auth and licensing while the data plane (video bytes) is the CDN.
- **Hotstar (JioHotstar)**: live sports with tens of millions of concurrent viewers; pre-scaled capacity, aggressive CDN use and degradation modes during peaks.
- **Twitch**: live ingest over RTMP with transcoding into a ladder and HLS delivery.

## Trade-offs

| Decision | Option A | Option B |
|---|---|---|
| Segment length | Short (2 s): faster switching, lower live latency, more requests | Long (10 s): fewer requests, better compression, slower adaptation |
| Codec | H.264: plays everywhere, larger files | AV1/VP9: ~30% smaller, costly encode, patchy device support |
| Transcode timing | Eager all renditions: simple, expensive | Lazy for tail videos: saves compute, slower first view of rare quality |
| Protocol | HLS/DASH over HTTP: CDN-friendly, seconds of latency | WebRTC: sub-second, hard to scale |
| Storage | Hot for all: simple | Tiered by popularity: cheaper, retrieval latency for old content |

## Common pitfalls

- Serving video through application servers instead of the CDN.
- Uploading through the API instead of direct to object storage, or no resumable uploads.
- Synchronous transcoding inside the upload request.
- One monolithic transcode job per video instead of parallel chunks.
- Long cache lifetimes on live manifests, or short ones on immutable segments.
- Updating a hot counter row per view.
- Ignoring origin load on live: everyone requests the newest segment at once.
- Forgetting content protection (unsigned, forever-valid URLs).

## Interview questions

**1. How does a video start playing quickly and adapt to bad networks?**
Pre-encoded bitrate ladder, segmented with a manifest; player starts with a conservative rendition and picks the next segment's quality from measured throughput and buffer.

**2. Why not stream from your servers?**
Cost, bandwidth and latency: a CDN with caches near users serves immutable segments cheaply, and origin only sees misses.

**3. How would you speed up processing of a 2-hour upload?**
Split on keyframes into chunks, transcode chunks in parallel across a worker pool via a queue, then package; make tasks idempotent.

**4. Design view counts.**
Emit view events to a stream, aggregate in memory or Redis, flush batches; accept approximate real-time counts and reconcile later.

**5. What changes for live?**
Real-time ingest and transcode, short segments, rapidly changing manifest, request collapsing at the CDN, pre-scaling for known events, and a latency/stability trade-off.

**6. How do you control cost?**
CDN hit ratio, codec choice by popularity, storage tiering, spot instances for encoding, dedupe, and deleting unused renditions.

## Further reading

- [CDN & Object Storage](/chapters/cdn-object-storage), [HTTP Caching](/chapters/http-caching), [Cache Stampede](/chapters/cache-stampede), [Design Google Drive / File Storage](/chapters/design-file-storage).
- Apple HLS authoring specification; MPEG-DASH overview; Netflix Tech Blog on Open Connect and per-title encoding.

## Hands-on practice

Produce an adaptive-bitrate HLS ladder from a local video and serve it with a tiny Node.js server that supports range requests and a simulated CDN cache. It exercises the chapter's transcoding into segments, manifests, and edge caching.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
ffmpeg -version   # install ffmpeg via your package manager if missing
```

Use any short local `.mp4` file (10 to 30 seconds is plenty). Node.js 24 is assumed.

### Steps

1. Generate two renditions and HLS segments: `ffmpeg -i in.mp4 -vf scale=-2:360 -hls_time 4 -hls_playlist_type vod out360/index.m3u8`, then repeat for 720.
2. Write a master playlist `master.m3u8` listing both renditions with `BANDWIDTH` and `RESOLUTION`.
3. Write an origin server with `node:http` that serves the files with correct content types and logs each request.
4. Write an `edge.mjs` proxy on another port that caches segments in a `Map`, adds an `X-Cache: HIT|MISS` header, and forwards misses to the origin.
5. Play it: open the master URL in Safari or in a browser page with hls.js, or fetch all segments with a script that simulates a client choosing the rendition by measured throughput.
6. Request every segment twice through the edge and print the hit ratio.
7. In `design.md` estimate storage for 1 million videos of 10 minutes at your ladder bitrates and say what you would keep on cold storage.

### Done when

- [ ] Both renditions have segments of about 4 seconds and a valid playlist.
- [ ] The second pass through the edge is all HITs.
- [ ] Your simulated client switches to the lower rendition when you throttle it.
- [ ] `design.md` has a storage estimate computed from the real bitrates of your output files.

### Stretch

- Support HTTP `Range` requests on the origin.
- Add a 3-rendition ladder and compare file sizes.
