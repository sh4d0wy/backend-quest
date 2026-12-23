---
question: "Every event has a trailer of 50 MB and 100,000 people watch it at once; half of them seek to the middle. How does a browser ask for just the part it needs, why must your server answer with 206 and not send the whole file, and which bytes should come from the server at all and which from a CDN?"
---

You will serve event trailers from object storage with byte ranges and write the design behind it. Read [Design YouTube / Video Streaming](/chapters/design-video-streaming) first. Needs `cdn-object-storage` (MinIO, the presigned flow of the poster upload). It is a stretch task.

### What to build

**1. Upload, the way posters are uploaded.** A new migration `event_trailer` adds `events.trailer_key`.

- `POST /v1/events/{id}/trailer-upload` (owner or admin; `{"contentType": "video/mp4", "sizeBytes": 3145728}`) returns `{"url", "key"}`: a presigned `PUT` valid for 5 minutes and a key `trailers/<eventId>/<random>.mp4`. Any other content type, or a size above `TRAILER_MAX_BYTES` (default `52428800`), is `422`.
- `PUT /v1/events/{id}/trailer` (`{"key"}`, same permission) checks with a `HEAD` that the object exists, lives under `trailers/<eventId>/` and is `video/mp4`, then stores the key. It answers `200`; a key of another event, or of an object that was never uploaded, is `422`.

**2. Playback.** `GET /v1/events/{id}/trailer` (public; `404` when the event has no trailer) reads from object storage and honours `Range`:

- No `Range`: `200`, `Content-Type: video/mp4`, `Content-Length` and `Accept-Ranges: bytes`.
- One range (`bytes=0-99`, `bytes=100-`, `bytes=-10`): `206` with `Content-Range: bytes <first>-<last>/<size>`, `Content-Length` of the part, `Accept-Ranges: bytes`, and only those bytes. Ask S3 for the range (`GetObject` with `Range`); do not download the whole object and cut it. A last byte beyond the end is cut to the end.
- A range that starts at or after the end of the file: `416` with `Content-Range: bytes */<size>`. A header with several ranges is answered as if there were none.
- The body is a stream from storage to the client, not a buffer: a trailer of 50 MB must not become 50 MB in the memory of the server.

**3. The document** `docs/design/video-streaming.md` with the headings of `system-design-interview-framework`. Numbers: 100,000 viewers at 4 Mbit/s is how many Gbit/s at the origin, and how many with a CDN at a 98% hit ratio? One hour of video in four renditions (240p to 1080p) is how many GB? Explain adaptive bitrate streaming (HLS: segments of a few seconds and a playlist), why you transcode after upload with a queue and what happens when a worker dies, why a range request on one big file is the simple version of it, and the cost of storing, transcoding and sending.

Needs: container `ticketing-minio` (9010/9011) and `ticketing-pg`. Restart with `S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1 RESET_DB=1 node src/app.js`. RESET_DB empties the bucket as before. Earlier checks do not change.

### Done when

Run `setup` after the restart. `$EVENT` is an event owned by olga. Make a 3 MiB file of random bytes and prepare a helper that asks for a range and prints the status, the number of bytes and the `Content-Range`:

```bash
head -c 3145728 /dev/urandom > out/trailer.mp4
rng() { curl -s -o out/part.bin -D out/h.txt -w '%{http_code} %{size_download} ' -H "Range: $1" localhost:3000/v1/events/$EVENT/trailer; tr -d '\r' < out/h.txt | awk 'tolower($1)=="content-range:"{print $2, $3}'; }
```

- [ ] Upload works through the presigned flow, and oversized or foreign uploads are refused. Expected: `200` (the `PUT` to storage), `200` (registering the trailer), then `422 422`:

  ```bash
  UP=$(ocurl -s -X POST localhost:3000/v1/events/$EVENT/trailer-upload -H 'content-type: application/json' -d '{"contentType":"video/mp4","sizeBytes":3145728}')
  URL=$(echo "$UP" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).url"); KEY=$(echo "$UP" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).key")
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT -H 'Content-Type: video/mp4' --data-binary @out/trailer.mp4 "$URL"
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/$EVENT/trailer -H 'content-type: application/json' -d "{\"key\":\"$KEY\"}"
  ocurl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/events/$EVENT/trailer-upload -H 'content-type: application/json' -d '{"contentType":"video/mp4","sizeBytes":99999999999}'
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/$EVENT/trailer -H 'content-type: application/json' -d '{"key":"trailers/other/x.mp4"}'
  ```
- [ ] Without `Range` the whole file comes back and says it supports ranges. Expected: `200 3145728 bytes`, then `same`:

  ```bash
  curl -s -o out/full.bin -D out/h.txt -w '%{http_code} %{size_download} ' localhost:3000/v1/events/$EVENT/trailer; tr -d '\r' < out/h.txt | awk 'tolower($1)=="accept-ranges:"{print $2}'
  cmp -s out/full.bin out/trailer.mp4 && echo same
  ```
- [ ] Ranges return exactly those bytes. Expected: `206 100 bytes 0-99/3145728`, `same`, then `206 10 bytes 3145718-3145727/3145728`, `same`, then `206 28 bytes 3145700-3145727/3145728`:

  ```bash
  rng 'bytes=0-99'; head -c 100 out/trailer.mp4 | cmp -s - out/part.bin && echo same
  rng 'bytes=-10'; tail -c 10 out/trailer.mp4 | cmp -s - out/part.bin && echo same
  rng 'bytes=3145700-'
  ```
- [ ] A range past the end is `416` with the size, an event without a trailer is `404`, and the document passes. Expected: `416 bytes */3145728`, `404`, `ok`:

  ```bash
  curl -s -o /dev/null -D - -H 'Range: bytes=3145728-' localhost:3000/v1/events/$EVENT/trailer | tr -d '\r' | awk 'NR==1{printf "%s ", $2} tolower($1)=="content-range:"{print $2, $3}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/events/$(curl -s 'localhost:3000/v1/events?limit=3' | node -pe "const e=JSON.parse(require('fs').readFileSync(0,'utf8')).items; e.find(x=>x.id!=='$EVENT').id")/trailer
  node scripts/check-design-doc.js docs/design/video-streaming.md --mention HLS,bitrate,transcod,CDN
  ```
