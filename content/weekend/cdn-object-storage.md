---
question: "Organizers upload posters, and 200,000 people open the event page in a minute. Where do the image bytes go, why should the upload not pass through your API servers, and who serves the downloads? How do you stop a client from uploading a 2 GB file or an executable, how long may the upload link live, and how do you cache a file at the edge forever without ever serving a stale one?"
---

You will let organizers upload posters straight to object storage with a presigned URL, and serve them through a small edge cache. Read [CDN and Object Storage](/chapters/cdn-object-storage) first. The server never touches the image bytes.

### Run object storage (a fixture, not the task)

MinIO speaks the S3 protocol, so the code you write is the code you would use on S3. The second command creates the bucket `ticketing` and lets anybody read objects under `posters/` (and nothing else). That public prefix is a shortcut for this local fixture, so the edge cache below can fetch without credentials. In production the bucket stays private (Block Public Access) and only the CDN may read it (Origin Access Control), as the chapter says:

```bash
docker run -d --name ticketing-minio --network ticketing-net -p 9010:9000 -p 9011:9001 -e MINIO_ROOT_USER=minio -e MINIO_ROOT_PASSWORD=minio-secret-1 minio/minio server /data --console-address ":9001"
until curl -sf localhost:9010/minio/health/live >/dev/null; do sleep 1; done
docker run --rm --network ticketing-net --entrypoint sh minio/mc -c "mc alias set l http://ticketing-minio:9000 minio minio-secret-1 && mc mb -p l/ticketing && mc anonymous set download l/ticketing/posters"
```

To throw it away: `docker rm -f -v ticketing-minio`. The console is on `http://localhost:9011`.

### What to build

**1. Settings.** `S3_ENDPOINT` (`http://localhost:9010`), `S3_BUCKET` (`ticketing`), `S3_ACCESS_KEY` (`minio`) and `S3_SECRET_KEY` (`minio-secret-1`), which is a secret: read it from the environment and never log it. (If you built the secrets task, also add it to `SECRET_NAMES` in `src/config.js`, so `S3_SECRET_KEY_FILE` works too. No check uses `_FILE`.) Install `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` (path-style addressing, region `us-east-1`). `POSTER_MAX_BYTES` defaults to `2097152`, `CDN_BASE_URL` to `http://localhost:8082`. Without `S3_ENDPOINT` the poster routes answer `501`.

**2. Ask for an upload link.** `POST /v1/events/{id}/poster-upload` (the owner of the event or an admin; others get `403`) takes `{"contentType": "image/png" | "image/jpeg", "sizeBytes": n}`. Another type, a missing field, or a size over `POSTER_MAX_BYTES` (or not above 0) is `422`. It returns `{"uploadUrl", "key", "expiresInSeconds": 300}`: a presigned `PUT` that works for 5 minutes, signed for exactly that content type and length, and the object key `posters/<eventId>/<sha256>.<ext>`, where `<sha256>` is the 64 hex characters of the SHA-256 of 16 fresh random bytes (a new, unguessable name for every upload, so a URL's content never changes). The client sends the file straight to `uploadUrl` with `PUT`.

**3. Attach it.** `PUT /v1/events/{id}/poster` with `{"key"}` (same login rule) checks the object before it believes the client: the key starts with `posters/<eventId>/`, and a `HEAD` request to the bucket says the object exists, is at most `POSTER_MAX_BYTES` and has an image content type. Otherwise `422`, and nothing is stored. On success it stores the key in the new column `events.poster_key` (a new migration `event_poster`: take the next free number, as the migrations task says) and answers `200` with the event.

**4. Tell the client where to look.** The event JSON gets `posterUrl`: `CDN_BASE_URL` + `/` + the key, or `null` when there is no poster. The event is served from the cache of the earlier tasks, so storing a poster must refresh or delete the cached event like a `PATCH` does.

**5. The edge.** `cdn/server.js` (run with `node cdn/server.js`, port `CDN_PORT`, default `8082`) is a tiny edge cache in front of the bucket: for `GET /<key>` it fetches `S3_ENDPOINT/S3_BUCKET/<key>` on a miss, keeps the body and the content type in memory, and answers with `X-Cache: MISS` the first time and `X-Cache: HIT` after it, always with `Cache-Control: public, max-age=31536000, immutable`. A key that is not in the bucket answers `404` and is not kept. It needs no login: the objects under `posters/` are public.

**6. `RESET_DB` empties the bucket.** A start with `RESET_DB=1` and `S3_ENDPOINT` set deletes every object in the bucket (like it resets Postgres and Redis).

In your notes file say why the file name contains a hash and never changes, which is what makes `immutable` safe. Also write down that the public `posters/` prefix is a local shortcut, and what you would change in production (a private bucket and an edge that signs or is allowed to read it).

### Done when

After the fixture above, start the server with `S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1 RESET_DB=1 node src/app.js` and run `setup`. In another terminal, run `node cdn/server.js` (with the same `S3_ENDPOINT` and `S3_BUCKET`). The file for the checks is a 1x1 PNG, made once:

```bash
mkdir -p out && node -e "require('fs').writeFileSync('out/poster.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))"
SIZE=$(wc -c < out/poster.png | tr -d ' ')
```

- [ ] The whole flow: ask for a link, upload the bytes to it, attach the key, and read the poster address from the event. The key has the required shape. Expected: `200`, `1`, `200`, `true` (the last line compares `posterUrl` with `http://localhost:8082/<key>`):

  ```bash
  RES=$(ocurl -s -X POST localhost:3000/v1/events/$EVENT/poster-upload -H 'content-type: application/json' -d "{\"contentType\":\"image/png\",\"sizeBytes\":$SIZE}")
  URL=$(echo "$RES" | field uploadUrl); KEY=$(echo "$RES" | field key)
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT "$URL" -H 'content-type: image/png' --data-binary @out/poster.png
  echo "$KEY" | grep -Ec "^posters/$EVENT/[0-9a-f]{64}\.png$"
  ocurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/$EVENT/poster -H 'content-type: application/json' -d "{\"key\":\"$KEY\"}"
  [ "$(curl -s localhost:3000/v1/events/$EVENT | field posterUrl)" = "http://localhost:8082/$KEY" ] && echo true
  ```
- [ ] The server refuses what it must not sign or attach. Restart with `POSTER_MAX_BYTES=100 RESET_DB= S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1 node src/app.js` (empty `RESET_DB`: the data and the bucket stay), run `setup`. A size over the limit, a type that is not an image, a customer who does not own the event, and a key that points outside the event's folder or at nothing. Expected: `422 422 403 422 422`:

  ```bash
  for B in '{"contentType":"image/png","sizeBytes":101}' '{"contentType":"text/html","sizeBytes":50}'; do ocurl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/events/$EVENT/poster-upload -H 'content-type: application/json' -d "$B"; done
  acurl -s -o /dev/null -w '%{http_code} ' -X POST localhost:3000/v1/events/$EVENT/poster-upload -H 'content-type: application/json' -d '{"contentType":"image/png","sizeBytes":50}'
  for K in "posters/other/$(printf '0%.0s' $(seq 64)).png" "posters/$EVENT/$(printf '0%.0s' $(seq 64)).png"; do ocurl -s -o /dev/null -w '%{http_code} ' -X PUT localhost:3000/v1/events/$EVENT/poster -H 'content-type: application/json' -d "{\"key\":\"$K\"}"; done; echo
  ```
- [ ] The link lives 5 minutes and the object is public only where it should be. The upload URL says `X-Amz-Expires=300`; in this local fixture anybody can read the poster straight from the bucket (the shortcut above, not what production does), but not another prefix and not the listing. Expected: `X-Amz-Expires=300`, then `200 403 403`:

  ```bash
  echo "$URL" | grep -o 'X-Amz-Expires=[0-9]*'
  for P in "$KEY" 'secret.png' ''; do curl -s -o /dev/null -w '%{http_code} ' "localhost:9010/ticketing/$P"; done; echo
  ```
- [ ] The edge: first request a `MISS`, second a `HIT`, the same bytes and the long cache header. Then stop MinIO: the edge still answers from its memory. Start MinIO again afterwards (`docker start ticketing-minio`). Expected: `MISS HIT`, `public, max-age=31536000, immutable`, `true`, `200`:

  ```bash
  for i in 1 2; do curl -s -D - -o out/edge.png localhost:8082/$KEY | tr -d '\r' | awk 'tolower($1)=="x-cache:"{print $2}'; done | tr '\n' ' '; echo
  curl -s -D - -o /dev/null localhost:8082/$KEY | tr -d '\r' | awk 'tolower($1)=="cache-control:"{$1=""; print substr($0,2)}'
  cmp out/poster.png out/edge.png && echo true
  docker stop ticketing-minio >/dev/null
  curl -s -o /dev/null -w '%{http_code}\n' localhost:8082/$KEY
  docker start ticketing-minio >/dev/null
  for i in $(seq 60); do curl -sf localhost:9010/minio/health/live >/dev/null && break; sleep 1; done
  ```
- [ ] `RESET_DB=1` empties the bucket. Restart with `S3_ENDPOINT=http://localhost:9010 S3_BUCKET=ticketing S3_ACCESS_KEY=minio S3_SECRET_KEY=minio-secret-1 RESET_DB=1 node src/app.js`. The poster that was public a moment ago is gone from the bucket. Expected: `404`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' "localhost:9010/ticketing/$KEY"
  ```
