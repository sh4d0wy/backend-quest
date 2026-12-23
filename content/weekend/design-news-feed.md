---
question: "A customer follows events and sees the newest shows on one screen. Do you build every follower's feed when a show is created, or assemble it when they open the app? What changes for an event with 5 followers and for one with 5 million, and what happens to page 2 of the feed while new items arrive?"
---

You will build the hybrid feed that real systems use and write the design behind it. Read [Design Instagram News Feed](/chapters/design-news-feed) first. Needs `fan-out-push-vs-pull` and `pagination`. It is a stretch task.

### What to build

**1. `FEED_MODE=hybrid`** (next to `pull` and `push`; the default stays `pull`) and `FEED_PUSH_MAX_FOLLOWERS` (default `1000`).

- On `show.created`, `workers/feed.js` counts the followers of the event. With at most `FEED_PUSH_MAX_FOLLOWERS` it inserts a `feed_items` row for each of them (push, as in `fan-out-push-vs-pull`). With more it inserts nothing: those events are pulled at read time.
- `GET /v1/me/feed` merges both: the rows of `feed_items` of the caller and the newest shows of followed events that are above the threshold, newest first (`createdAt` desc, then `showId`). Every item is `{showId, eventId, createdAt, via}` with `via` `"push"` or `"pull"`.
- The feed is now cursor-paginated like `/v1/events`: `limit` (default 20, at most 50) and `cursor`, response `{"items": [...], "nextCursor": "..."}`, `nextCursor` is `null` on the last page. The cursor encodes the position `(createdAt, showId)` of the last item, never an offset, so items that arrive between two page requests do not shift page 2.
- `pull` and `push` keep their behaviour; they now also take `limit` and `cursor`.

**2. The document** `docs/design/news-feed.md` with the headings of `system-design-interview-framework`. Numbers: an event with 5 million followers and one new show: how many writes does push cost, how long does it take at 20,000 inserts per second, and what does a pull cost per feed open for a user who follows 200 events? Explain the celebrity problem in your own platform's terms, where the threshold should sit, what happens to old `feed_items` rows when an event crosses it, and how you would rank instead of sorting by time.

Needs: container `ticketing-kafka` and the worker of `fan-out-push-vs-pull`. Stop any feed worker still running first (`pkill -f 'node workers/feed' || true`). Restart with `KAFKA_BROKERS=localhost:9094 FEED_MODE=hybrid FEED_PUSH_MAX_FOLLOWERS=2 RESET_DB=1 node src/app.js`, wait for it. In another terminal, run `KAFKA_BROKERS=localhost:9094 FEED_MODE=hybrid FEED_PUSH_MAX_FOLLOWERS=2 node workers/feed.js`. RESET_DB recreates the topics as before, so start the worker after the app. Earlier checks do not change.

### Done when

Run `setup`, then prepare two events: `$A` has one follower (alice), `$B` has three (alice, bob, admin), above the threshold of 2. Each gets two shows, created by olga.

```bash
mk() { ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d "{\"title\":\"$1\",\"category\":\"movie\"}" | field id; }
show() { ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$1\",\"venueId\":\"$VENUE\",\"startsAt\":\"2027-01-0$2T10:00:00.000Z\",\"priceCents\":10000}" | field id; }
waitfor() { for i in $(seq 50); do eval "$1" >/dev/null 2>&1 && return 0; sleep 0.2; done; echo "gave up: $1"; return 1; }
A=$(mk "Small fan base"); B=$(mk "Huge fan base")
AT=$(login alice); BT=$(login bob); XT=$(login admin)
for T in $AT; do curl -s -o /dev/null -X PUT localhost:3000/v1/events/$A/follow -H "Authorization: Bearer $T"; done
for T in $AT $BT $XT; do curl -s -o /dev/null -X PUT localhost:3000/v1/events/$B/follow -H "Authorization: Bearer $T"; done
S1=$(show $A 1); S2=$(show $B 2); S3=$(show $A 3); S4=$(show $B 4)
feed() { curl -s -H "Authorization: Bearer $AT" "localhost:3000/v1/me/feed?$1"; }
ids() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(i=>i.showId).join(' ')"; }
via() { node -pe "const i=JSON.parse(require('fs').readFileSync(0,'utf8')).items; ['push','pull'].map(v=>v+':'+i.filter(x=>x.via===v).length).join(' ')"; }
```

- [ ] Small events are pushed, big ones pulled. Alice's feed shows both, and the table holds rows only for the small event. Expected: `push:2 pull:2`, then `2 0` (rows of `$A`, then of `$B`):

  ```bash
  waitfor "[ \"\$(feed limit=50 | via)\" = 'push:2 pull:2' ]"; feed limit=50 | via
  echo "$(sql "SELECT count(*) FROM feed_items WHERE event_id='$A'") $(sql "SELECT count(*) FROM feed_items WHERE event_id='$B'")"
  ```
- [ ] The feed is newest first and pages join up. With `limit=3` the first page has 3 items and a cursor, the second has 1 and `null`, and together they are the four shows, newest first. Expected: `3 1 null`, then `same`:

  ```bash
  cur() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).nextCursor"; }
  P1=$(feed limit=3); P2=$(feed "limit=3&cursor=$(echo "$P1" | cur)")
  echo "$(echo "$P1" | ids | wc -w | tr -d ' ') $(echo "$P2" | ids | wc -w | tr -d ' ') $(echo "$P2" | cur)"
  [ "$(echo $(echo "$P1" | ids) $(echo "$P2" | ids))" = "$S4 $S3 $S2 $S1" ] && echo same
  ```
- [ ] New items do not shift page 2. Take page 1 with `limit=2` (it holds `$S4` and `$S3`), then create a newer show of `$A` and wait until alice sees it as a push item, then read page 2 with the old cursor: it is still exactly the two older shows, with no repeat of page 1 and not the new one. Expected: `same`:

  ```bash
  Q1=$(feed limit=2); C=$(echo "$Q1" | cur)
  S5=$(show $A 5)
  waitfor "feed limit=50 | ids | grep -q $S5"
  Q2=$(feed "limit=2&cursor=$C")
  [ "$(echo $(echo "$Q2" | ids))" = "$S2 $S1" ] && echo same
  ```
- [ ] The document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/news-feed.md --mention celebrity,"fan-out",cursor
  ```
