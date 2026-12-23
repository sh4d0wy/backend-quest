---
question: "Customers follow events and want a feed of new shows. You can compute the feed when they open it (pull) or copy each new show into every follower's feed when it is created (push). Which do you choose for an event with 10 followers, and for one with 2 million? What does each cost on write and on read, and how do you mix them?"
---

You will build the same feed twice, once with each strategy, and prove they return the same items. Read [Fan-out (Push vs Pull)](/chapters/fan-out-push-vs-pull) first. You need the event task (`show.created` events with `data.showId`, `data.eventId`) and, for the push mode, the Kafka task (`message-queues-kafka-basics`: container `ticketing-kafka`, `KAFKA_BROKERS`, `workers/`, group names).

### What to build

**1. Data.** One migration named `follows_feed` creates `follows(user_id, event_id, created_at, PRIMARY KEY (user_id, event_id))` and `feed_items(user_id, show_id, event_id, created_at, PRIMARY KEY (user_id, show_id))`, and adds `shows.created_at timestamptz NOT NULL DEFAULT now()` (set it when the show is created).

**2. Follow.** `PUT /v1/events/{id}/follow` and `DELETE /v1/events/{id}/follow` (login needed). Both answer `204` and are idempotent: following twice leaves one row, unfollowing something you do not follow is still `204`. An unknown event is `404`, no login is `401`. Unfollowing also removes that event's items from the user's feed.

**3. The feed.** `GET /v1/me/feed?limit=` (login needed; `limit` default `20`, at most `100`) returns `{"items":[{"showId":..,"eventId":..,"createdAt":..}]}`: the shows of the events the user follows that were created after the user followed that event, newest first (ties broken by `showId`, descending). A show created before the follow is never in the feed.

**4. Two strategies behind one setting.** `FEED_MODE=pull|push` (default `pull`, anything else stops the server at start).
- `pull`: the feed is computed at read time from `follows` and `shows`. No worker, no Kafka needed.
- `push`: `workers/feed.js` is a Kafka consumer in the group `feed`. On every `show.created` it inserts one `feed_items` row for each follower who followed before the show was created (safe to repeat: the primary key plus `ON CONFLICT DO NOTHING`). The feed endpoint then reads only `feed_items`. The worker is a separate process (like every worker it uses `localhost:9094` when `KAFKA_BROKERS` is unset); its pid file and log follow the notifier's convention (`out/feed-<WORKER_ID>.pid`).

In your notes file write the follower count above which you would stop pushing, and how you would mix the two (push for normal events, pull for the huge ones, merged at read time).

Earlier checks do not change.

### Done when

Run the checks in order, with no feed worker running (`pkill -f 'node workers/feed' || true` stops any left over), on a server in pull mode: `FEED_MODE=pull RESET_DB=1 node src/app.js`, then `setup`, then `BOB=$(login bob)`. Helpers (`bcurl` is bob, `flow` runs the whole scenario once and prints `ok` or what the feed contained instead):

```bash
bcurl() { curl -H "Authorization: Bearer $BOB" "$@"; }
mkshow() { ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$1\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id; }
feed() { bcurl -s "localhost:3000/v1/me/feed$1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).items.map(i=>i.showId).join(' ')"; }
flow() {
  EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Followed","category":"concert"}' | field id)
  S0=$(mkshow $EV)
  bcurl -s -o /dev/null -X PUT localhost:3000/v1/events/$EV/follow
  S1=$(mkshow $EV); S2=$(mkshow $EV)
  for i in $(seq 50); do [ "$(feed)" = "$S2 $S1" ] && break; sleep 0.2; done
  if [ "$(feed)" = "$S2 $S1" ] && [ "$(feed '?limit=1')" = "$S2" ]; then echo ok; else echo "got: $(feed)"; fi
}
```

- [ ] Following is idempotent and validated. Expected: `204`, `204`, `404`, `401`, then `1`:

  ```bash
  for i in 1 2; do bcurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/$EVENT/follow; done
  bcurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/nope/follow
  curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/v1/events/$EVENT/follow
  sql "SELECT count(*) FROM follows WHERE user_id='bob' AND event_id='$EVENT'"
  ```
- [ ] Pull mode: the feed has the two shows created after the follow, newest first, not the one created before it, and `limit` works. Nothing is copied. Expected: `ok`, `0`:

  ```bash
  flow
  sql "SELECT count(*) FROM feed_items WHERE user_id='bob'"
  ```
- [ ] Unfollowing is idempotent and empties the feed of that event. Expected: `204`, `204`, `empty`:

  ```bash
  for i in 1 2; do bcurl -s -o /dev/null -w '%{http_code}\n' -X DELETE localhost:3000/v1/events/$EV/follow; done
  [ -z "$(feed)" ] && echo empty
  ```
- [ ] Push mode returns the same items, but from copies. Restart with `FEED_MODE=push KAFKA_BROKERS=localhost:9094 RESET_DB=1 node src/app.js` (the broker is up), run `setup` and `BOB=$(login bob)` again. In another terminal, run `node workers/feed.js`. Then run `flow` again, the unfollow, and count the copies. Expected: `ok`, `2`, `204`, `204`, `empty`, `0`:

  ```bash
  flow
  sql "SELECT count(*) FROM feed_items WHERE user_id='bob'"
  for i in 1 2; do bcurl -s -o /dev/null -w '%{http_code}\n' -X DELETE localhost:3000/v1/events/$EV/follow; done
  [ -z "$(feed)" ] && echo empty
  sql "SELECT count(*) FROM feed_items WHERE user_id='bob'"
  ```
