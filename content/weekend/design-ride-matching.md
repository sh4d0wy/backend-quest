---
question: "A customer opens the app and wants the venues within 5 km, nearest first, out of 50,000 venues, with 20,000 such queries per second at peak. How do you index two numbers, latitude and longitude, so this is not a full scan? Compare a geohash, a quadtree and S2: what does each get wrong near a cell edge?"
---

You will add a nearby search for venues and write the design behind it. Read [Design Uber / Ride Matching](/chapters/design-ride-matching) first. Needs `redis-basics`. It is a stretch task. (The real problem of matching drivers to riders moves; here the points do not move, which keeps the index simple. The document must say what changes when they do.)

### What to build

**1. Coordinates.** A new migration `venue_geo` adds `venues.lat` and `venues.lon` (double precision, null allowed). The seed gives every venue coordinates in India (for example Mumbai `19.0760, 72.8777`).

**2. The index.** With `REDIS_URL` set, the server builds a Redis GEO index `tk:geo:venues` (members are venue ids) from the `venues` table at every start, replacing what was there (venues without coordinates are left out), and adds or updates a member whenever a venue gets coordinates.

**3. The query.** `GET /v1/venues/nearby?lat=&lon=&radiusKm=` (public, a new path under `/v1/venues`; make sure `/v1/venues/{id}` does not swallow `nearby`) returns `{"items": [{"id", "name", "city", "distanceKm"}]}` of the venues inside the radius, nearest first, `distanceKm` rounded to 1 decimal. `lat` must be in `-90..90`, `lon` in `-180..180`, `radiusKm` greater than 0 and at most 1000 (default `10`): anything else is `400`. Without Redis the path answers `501` problem+json, like `/v1/trending/events`.

**4. The document** `docs/design/ride-matching.md` with the headings of `system-design-interview-framework`. Numbers: 50,000 venues at 16 bytes of index each, 20,000 queries per second and the cost of one `GEOSEARCH`; then the same questions for 1 million drivers who report their position every 4 seconds (writes per second, and why a database row update per ping is the wrong store). Compare geohash, quadtree and S2: precision per length or level, the edge problem (two close points with different prefixes, and how you search the 8 neighbours), and dense cities against empty countryside. Say what you would do with a radius that crosses the antimeridian.

Needs: container `ticketing-redis`. Restart with `REDIS_URL=redis://localhost:6380 RESET_DB=1 node src/app.js`. RESET_DB flushes Redis as before. Earlier checks do not change.

### Done when

Run `setup` after the restart above. The seed has at least two venues, `$V1` and `$V2`. Put them in Mumbai and Delhi, take the coordinates away from any other venue, then restart with `REDIS_URL=redis://localhost:6380 RESET_DB= node src/app.js` (the empty `RESET_DB=` keeps the data; the index is rebuilt from the table at start):

```bash
V1=$(curl -s localhost:3000/v1/venues | node -pe "const v=JSON.parse(require('fs').readFileSync(0,'utf8')); (v.items||v)[0].id")
V2=$(curl -s localhost:3000/v1/venues | node -pe "const v=JSON.parse(require('fs').readFileSync(0,'utf8')); (v.items||v)[1].id")
sql "UPDATE venues SET lat=19.0760, lon=72.8777 WHERE id='$V1'" >/dev/null
sql "UPDATE venues SET lat=28.6139, lon=77.2090 WHERE id='$V2'" >/dev/null
sql "UPDATE venues SET lat=NULL, lon=NULL WHERE id NOT IN ('$V1','$V2')" >/dev/null
near() { curl -s "localhost:3000/v1/venues/nearby?$1" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); r.items.map(i=>(i.id==='$V1'?'mumbai':'delhi')+':'+Math.round(i.distanceKm)).join(' ')"; }
```

- [ ] The radius filters. From Pune (`18.5204, 73.8567`) Mumbai is about 120 km away and Delhi about 1173 km. Expected: `mumbai:120`, then `mumbai:120 delhi:1173`, then an empty line for a radius of 50 km:

  ```bash
  near 'lat=18.5204&lon=73.8567&radiusKm=200'
  near 'lat=18.5204&lon=73.8567&radiusKm=2000'
  near 'lat=18.5204&lon=73.8567&radiusKm=50'
  ```
- [ ] The order depends on where you stand, not on the table. From Jaipur (`26.9124, 75.7873`) Delhi comes first. Expected: `delhi:235 mumbai:921`:

  ```bash
  near 'lat=26.9124&lon=75.7873&radiusKm=2000'
  ```
- [ ] Bad input is refused and the path is not taken for an id. Expected: `400 400 400 400`, then `200`:

  ```bash
  for Q in 'lat=91&lon=0' 'lat=0&lon=181' 'lat=18&lon=73&radiusKm=0' 'lat=abc&lon=73'; do curl -s -o /dev/null -w '%{http_code} ' "localhost:3000/v1/venues/nearby?$Q"; done
  curl -s -o /dev/null -w '%{http_code}\n' "localhost:3000/v1/venues/nearby?lat=18&lon=73&radiusKm=1000"
  ```
- [ ] The index is in Redis and the document passes. Expected: `2` (members, the two venues you placed), then `ok`:

  ```bash
  rcli ZCARD tk:geo:venues
  node scripts/check-design-doc.js docs/design/ride-matching.md --mention geohash,quadtree,S2,neighbo
  ```
