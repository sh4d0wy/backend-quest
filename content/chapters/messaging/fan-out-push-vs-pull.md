---
title: Fan-out (Push vs Pull)
slug: fan-out-push-vs-pull
category: messaging
order: 8
must: true
xp: 20
summary: Deliver one write to many readers either by pushing copies at write time or by pulling and merging at read time, and why real systems mix both.
readingMinutes: 18
exercises: []
---

## TL;DR

- **Fan-out** means one event (a tweet, a notification, an order update) must reach many recipients. The design question is *when* you pay for the multiplication: at **write time** or at **read time**.
- **Fan-out on write (push):** when an author posts, copy a reference into every follower's precomputed feed. Reads are one cheap lookup; writes cost `O(followers)`.
- **Fan-out on read (pull):** store the post once under the author. When a reader opens the feed, fetch the recent posts of everyone they follow and merge them. Writes are `O(1)`; reads cost `O(following)`.
- Push wins when reads vastly outnumber writes and fan-out is small. Pull wins for **celebrities** (millions of followers), inactive users and rarely read data.
- Production systems are **hybrid**: push for normal authors, pull for high-follower accounts, merged at read time. This is the classic Twitter timeline design.
- The same trade-off appears in notifications, pub/sub, WebSocket broadcast, and message brokers (a fan-out exchange is push, a consumer polling a log is pull).

## The problem

A social feed looks innocent: "show me the latest posts from the people I follow." With 300 million users, each following 200 accounts and opening the app 10 times a day, the read path dominates traffic by orders of magnitude. But a single account with 50 million followers turns one write into 50 million units of work.

The **fan-out factor** is the number of recipients per event. Every fan-out design chooses where to put that multiplication:

| | Fan-out on write (push) | Fan-out on read (pull) |
|---|---|---|
| Write cost | `O(followers)` | `O(1)` |
| Read cost | `O(1)` (read a prebuilt list) | `O(following)` plus a merge |
| Storage | Duplicated: one entry per follower per post | Single copy per post |
| Read latency | Very low, predictable | Higher, grows with following count |
| Freshness | Delay = time for the fan-out job to finish | Always fresh at read time |
| Wasted work | Feeds built for users who never log in | None |
| Bad case | Celebrity post (huge write storm) | Heavy reader following thousands |

## Fan-out on write (push)

When user A posts, a worker looks up A's followers and inserts the post ID into each follower's **timeline** (typically a capped Redis list or sorted set keyed `timeline:<userId>`, holding the latest ~800 post IDs).

```mermaid
flowchart LR
    A[Author posts] --> API[Post API]
    API --> PS[(Post store)]
    API --> Q[[Fan-out queue]]
    Q --> W1[Fan-out worker 1]
    Q --> W2[Fan-out worker 2]
    W1 --> T1[(timeline:follower1)]
    W1 --> T2[(timeline:follower2)]
    W2 --> T3[(timeline:follower3)]
    W2 --> T4[(timeline:followerN)]
    R[Reader opens app] --> TL[(timeline:reader)]
    TL --> H[Hydrate post IDs from post store]
```
*Figure: push model. The write is amplified into N timeline inserts done asynchronously; the read is a single list fetch plus hydration of post IDs.*

Key details:

- The timeline holds **IDs, not full posts**. Hydration (batch `MGET` against a post cache) means edits and deletes apply everywhere without rewriting N timelines.
- Fan-out is done **asynchronously** via a queue. The author's request returns as soon as the post is durably stored and the fan-out job is enqueued. Followers see the post after a short delay (seconds). This is [eventual consistency](/chapters/strong-vs-eventual-consistency) by design.
- Work is split into **batches of followers** (say 1,000 per message) so one huge job spreads across many workers and a failure retries only one batch.
- Fan-out workers must be [idempotent consumers](/chapters/delivery-guarantees-idempotent-consumers): the queue is at-least-once, and a redelivered batch must not insert duplicates. Using a sorted set keyed by post ID makes the insert naturally idempotent (`ZADD` of the same member is a no-op for membership).
- **Skip inactive users.** Only push to followers active in the last N days; rebuild a stale timeline lazily on next login (a pull). This often cuts the write amplification by half or more.

## Fan-out on read (pull)

The post is stored once, indexed by author. The reader's request does the work:

1. Load the list of accounts the reader follows.
2. For each, fetch the latest K posts (parallel, from a per-author cache).
3. Merge by time (a k-way merge with a heap), take the top page.

```mermaid
sequenceDiagram
    participant R as Reader
    participant F as Feed service
    participant G as Follow graph
    participant P as Post store (by author)
    R->>F: GET /feed
    F->>G: who does R follow?
    G-->>F: [a1, a2, ... a200]
    par for each followed author
        F->>P: latest K posts of a_i
        P-->>F: posts
    end
    F->>F: k-way merge by time, take top 20
    F-->>R: feed page
```
*Figure: pull model. The cost lands on the read path and grows with the number of accounts followed.*

Pull is simple and always fresh, and the write path is trivial. Its weakness is read amplification: 200 follows means 200 lookups per feed load, repeated for every refresh. Caching per-author recent posts helps because each author's cache entry is shared by all their followers, which is the saving pull has over naive per-reader queries.

## The celebrity problem and the hybrid

Pure push breaks for accounts with millions of followers. One post by a user with 30 million followers means 30 million timeline writes: minutes of queue lag, a thundering herd on Redis, and the "I replied before I saw the original" effect. Worse, most of those writes are wasted on users who won't open the app soon.

Pure pull breaks for the median user because feed reads dominate.

The hybrid, widely documented for Twitter's home timeline (Raffi Krikorian's 2013 talk "Timelines at Scale"), splits by author:

- **Normal authors** (below a follower threshold, e.g. 10k to 100k): push into followers' timelines.
- **Celebrity authors** (above the threshold): do **not** fan out. Store only in the author's own post list.
- **At read time:** fetch the reader's precomputed timeline (push part), look up which *celebrities* the reader follows (a small set, typically a handful), pull their recent posts, and merge.

```mermaid
flowchart TD
    W[New post] --> D{Author followers > threshold?}
    D -- no --> PUSH[Push post ID to each follower timeline]
    D -- yes --> ONLY[Store in author's post list only]
    RD[Feed read] --> TLR[Read precomputed timeline]
    RD --> CEL[Pull recent posts of followed celebrities]
    TLR --> M[Merge + rank + hydrate]
    CEL --> M
    M --> OUT[Feed response]
```
*Figure: hybrid fan-out. The read merges a precomputed push timeline with a small pull set for celebrity accounts.*

The threshold is tunable and can be adaptive. You can also treat it per pair: push to followers who are highly active, pull for dormant ones.

## Sketching it in Node.js

A minimal in-memory model that shows the shapes (real systems use Redis and a broker):

```js
const timelines = new Map();   // userId -> array of {postId, ts}, newest first
const posts = new Map();       // postId -> post
const byAuthor = new Map();    // authorId -> array of postIds
const followers = new Map();   // authorId -> Set(userId)
const following = new Map();   // userId -> Set(authorId)
const CELEB = 10_000;
const TL_MAX = 800;

function publish(author, post) {
  posts.set(post.id, post);
  (byAuthor.get(author) ?? byAuthor.set(author, []).get(author)).unshift(post.id);
  const fs = followers.get(author) ?? new Set();
  if (fs.size > CELEB) return;               // celebrity: pull at read time
  for (const f of fs) {                      // normal author: push
    const tl = timelines.get(f) ?? timelines.set(f, []).get(f);
    tl.unshift({ postId: post.id, ts: post.ts });
    if (tl.length > TL_MAX) tl.pop();        // cap the timeline
  }
}

function readFeed(user, limit = 20) {
  const items = [...(timelines.get(user) ?? [])];
  for (const a of following.get(user) ?? []) {
    if ((followers.get(a)?.size ?? 0) > CELEB) {   // pull only celebrities
      for (const id of (byAuthor.get(a) ?? []).slice(0, limit)) {
        items.push({ postId: id, ts: posts.get(id).ts });
      }
    }
  }
  return items.sort((x, y) => y.ts - x.ts).slice(0, limit).map(i => posts.get(i.postId));
}
```

In production, the `for (const f of fs)` loop becomes batches on a queue, the maps become Redis structures, and the follower set is paged from a graph store.

## Beyond feeds: other fan-out systems

Fan-out is a general shape, and the same push/pull question reappears:

- **[Pub/sub](/chapters/pub-sub-pattern)** is push fan-out: the broker copies one published message to every subscription. A RabbitMQ **fanout exchange** copies a message into every bound queue (push, copies stored per queue). A Kafka topic is closer to pull: one log is stored once and each [consumer group](/chapters/consumer-groups-partitions) pulls at its own offset, so adding a subscriber costs no extra writes. See [Kafka vs RabbitMQ vs SQS](/chapters/kafka-vs-rabbitmq-vs-sqs).
- **SNS to SQS** is the AWS fan-out idiom: publish once to an SNS topic, which pushes into several SQS queues, one per downstream service, each with its own retries and [DLQ](/chapters/dead-letter-queue).
- **Notifications:** an order-shipped event fans out to email, push, SMS and webhooks. Each channel is its own consumer so a slow SMS provider doesn't delay email.
- **Real-time broadcast** (live scores, chat rooms): the server pushes over [WebSockets](/chapters/websockets-real-time) or [SSE](/chapters/server-sent-events). A live match watched by millions needs a tiered fan-out tree: the origin pushes to edge servers, which push to their connected clients, so no single node holds all connections.
- **Cache invalidation across nodes** is fan-out too: one write must reach every cache that holds the key.

## Real-world examples

- **Twitter / X home timeline.** Push into per-user Redis timelines for most accounts; celebrities are merged in at read time. Krikorian's talk described roughly 300k timeline reads per second against about 5k tweet writes per second, which is why optimizing the read side with push made sense.
- **Instagram and Facebook feeds.** Facebook's News Feed leans on pull plus ranking: the candidate set is gathered at read time and scored by ML models, because ranking must use fresh signals that a precomputed list can't contain. This is a reminder that **ranked feeds push you toward pull**: if the order depends on the reader and the moment, you can only precompute candidates, not the final order.
- **Hotstar / live sports.** Score and chat updates reach millions of concurrent viewers with a tiered push hierarchy rather than each viewer polling a single origin.
- **IRCTC Tatkal / OTP and order updates.** Event-driven status notifications use a fan-out of one state change to SMS, email and app push through independent consumers.
- **Slack / Discord.** A message in a channel fans out to all connected members' sockets; large channels switch to lazy delivery (only for online users, others pull history on open).

## Trade-offs

- **Write amplification vs read latency.** Push spends storage and CPU up front to buy fast reads. Choose it when reads outnumber writes by 10x or more.
- **Freshness vs cost.** Pull is always current; push lags by the queue delay and can show a deleted or edited item until cleanup unless you hydrate by ID.
- **Storage.** Push stores N references per post. Storing IDs (8 bytes) keeps this cheap: 5k followers x 8 bytes = 40 KB per post.
- **Complexity.** Hybrid is the most efficient and also the hardest to operate: two code paths, a threshold to tune, a merge step, and consistency bugs at the boundary (a user crosses the threshold, or follows a celebrity and wants their older posts).
- **Personalization.** Precomputed timelines are the same for everyone who follows the same set in the same order. Ranked or filtered feeds need read-time work.
- **Failure modes.** Push needs retries and idempotency to avoid missing or duplicate entries; pull needs per-request timeouts and partial results when one author lookup is slow.

## Common pitfalls

- **Doing the fan-out inside the request.** A synchronous loop over 100k followers makes the author's POST time out. Always enqueue.
- **One giant job per post.** Chunk followers into batches so work parallelizes and retries are cheap.
- **No cap on timelines.** Unbounded lists grow forever. Cap and trim (for example latest 800).
- **Fan-out to dead accounts.** Wasting writes on users inactive for months; push only to recently active users and rebuild on return.
- **Copying content instead of IDs.** Edits, deletes and privacy changes then require touching every copy.
- **Ignoring deletes and unfollows.** Removing a post or unfollowing must also scrub timelines (or filter at hydration time using a tombstone check).
- **Hard threshold flapping.** An author hovering around the celebrity threshold flips modes; add hysteresis or evaluate per post with a cached follower count.
- **Thundering herd on a hot key.** A viral post is read by millions; cache the hydrated post and protect the origin (see [cache stampede](/chapters/cache-stampede) and [hot keys](/chapters/hot-keys)).

## Interview questions

### Q: Design a news feed. Push or pull?

Start from the access pattern: reads far exceed writes, so precompute (push) for most users. State the numbers (followers per user, feed opens per day). Then raise the celebrity problem and propose the hybrid: push for normal authors via an async queue into capped per-user Redis lists of post IDs, pull-and-merge for authors above a follower threshold at read time. Mention hydration by ID, skipping inactive users, and that ranking may require read-time scoring.

### Q: Why is fan-out on write a problem for celebrities?

One post triggers tens of millions of inserts, which causes queue backlog, hot spots in the timeline store, delayed delivery (followers see it minutes late, out of order with replies) and wasted writes on inactive followers. Making celebrity content pull-based bounds write cost, and the read-side extra work is small because each reader follows only a few celebrities.

### Q: How do you make fan-out reliable?

Persist the post first, then enqueue a fan-out job (use a [transactional outbox](/chapters/transactional-outbox) so the enqueue can't be lost if the process dies between the two). Split into follower batches, make workers idempotent (sorted-set insert by post ID), retry with backoff, and send poison batches to a [DLQ](/chapters/dead-letter-queue). Add a reconciliation path: if a timeline is missing, rebuild it by pulling.

### Q: A user follows a celebrity for the first time. What should their feed show?

Older posts of that celebrity are not in the user's timeline, because push never ran for them. With hybrid, the read path pulls the celebrity's recent posts anyway, so they appear immediately. For a normal author you would backfill the last few posts into the timeline at follow time.

### Q: How does fan-out relate to Kafka and RabbitMQ?

A RabbitMQ fanout exchange pushes a copy into every bound queue, so storage and write work scale with subscribers. Kafka stores a message once and each consumer group pulls independently, so extra subscribers add reads but not writes. Pull-style brokers also give consumers natural [backpressure](/chapters/backpressure) because they fetch at their own pace.

### Q: How would you deliver a live score update to 5 million connected clients?

Not from one server. Use a tiered tree: publish to a broker, edge/gateway nodes subscribe, each holds tens of thousands of WebSocket or SSE connections and pushes to them. Coalesce updates (send the latest state, not every intermediate), and let clients that reconnect pull the current snapshot.

### Q: How do you handle a post being deleted after it was fanned out?

Timelines store IDs only. At hydration the post store returns a tombstone or missing record and the feed service filters it out. A background job can lazily trim IDs. This is cheaper and more reliable than hunting down N copies.

## Further reading

- Raffi Krikorian, "Timelines at Scale" (QCon / InfoQ, 2013).
- Martin Kleppmann, *Designing Data-Intensive Applications*, chapter 1 ("Describing Load": the Twitter timeline example).
- Alex Xu, *System Design Interview*, "Design a News Feed System".
- AWS docs, "Fanout to Amazon SQS queues" (SNS + SQS fan-out pattern).
- RabbitMQ tutorials, "Publish/Subscribe" (fanout exchange).

## Hands-on practice

Build a tiny social feed in Node.js with Redis and measure fan-out on write against fan-out on read, then combine them into a hybrid that handles a celebrity. It exercises the write amplification vs read latency trade-off.

### Setup

Node.js 24, Docker, and `npm i ioredis`.

```bash
docker run -d --name redis -p 6379:6379 redis:8
```

### Steps

1. Seed 1000 users. Each follows 50 random others, except `celebrity` who has 20,000 followers. Store follower lists in Redis sets (`followers:<id>`, `following:<id>`).
2. Implement push: `postPush(author, text)` does `LPUSH feed:<follower>` for every follower (pipeline them) and trims each to 200 entries. `readPush(user)` is one `LRANGE`.
3. Implement pull: `postPull` just writes to `posts:<author>` (a sorted set by time). `readPull(user)` fetches the latest posts from each followed author and merges them by time.
4. Time 100 posts from a normal user and 5 posts from the celebrity under both strategies, and time 1000 reads under each. Record the numbers in a small table.
5. Implement the hybrid: push for authors with fewer than 1000 followers, pull for the rest, and have `readHybrid` merge the pushed feed with recent posts from followed celebrities.
6. Verify all three read functions return the same ordered posts for a given user.

### Done when

- [ ] You have a measured table showing push write cost exploding for the celebrity while its read stays cheap.
- [ ] Pull reads get slower as the number of followed authors grows.
- [ ] The hybrid keeps both celebrity posts and normal write cost low.
- [ ] All three strategies return identical feeds for a test user.

### Stretch

- Skip fan-out to inactive followers and rebuild their feed lazily on next login.
- Show what happens to a pushed feed when a user unfollows someone.
