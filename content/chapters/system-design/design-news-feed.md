---
title: Design Instagram News Feed
slug: design-news-feed
category: system-design
order: 6
must: false
xp: 10
summary: Design a personalised home feed for a social network, centred on the fan-out-on-write versus fan-out-on-read decision and the celebrity problem.
readingMinutes: 13
exercises: []
---

## TL;DR

- A news feed shows each user a ranked list of recent posts from accounts they follow. It is **extremely read-heavy** (everyone opens the feed, few post), so the design goal is to make reads cheap.
- The central decision is **fan-out**: **on write (push)** precomputes each follower's feed when a post is created; **on read (pull)** assembles the feed at request time. See [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull).
- Push gives fast reads but amplifies writes (a celebrity with 100M followers is a disaster). Pull gives cheap writes but slow, expensive reads. The industry answer is a **hybrid**: push for normal users, pull for celebrities merged at read time.
- Feeds are stored as **lists of post ids per user in Redis** (a materialised timeline); post content lives in a separate store and is fetched by id with heavy caching. Media goes to object storage plus CDN.
- Use **cursor pagination**, not offset, because the feed changes while scrolling (see [Pagination](/chapters/pagination)). Ranking can start as reverse-chronological and add an ML ranker later.

## 1. Requirements

**Functional**
1. Create a post (text, photo, video).
2. Follow and unfollow users.
3. View the home feed: posts from followed accounts, newest or ranked first, paginated with infinite scroll.
4. (Optional) likes, comments counts, stories.

**Non-functional**
- Feed load latency p99 under about 200 to 500 ms.
- High availability; **eventual consistency is acceptable**: a post may show up seconds late in followers' feeds.
- Scale: hundreds of millions of DAU, followers distribution with heavy tail (most users have hundreds, celebrities have tens of millions).
- Users should always see their own post immediately (read-your-writes).

## 2. Estimates

Assume 300M DAU, each opens the feed 10 times a day, each user posts 0.5 times a day, an average user has 200 followers, post metadata 1 KB, media average 500 KB (see [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation)).

| Metric | Calculation | Result |
|--------|-------------|--------|
| Feed read QPS | 300M x 10 / 10^5 | about 30K/s (peak about 100K/s) |
| Post write QPS | 150M posts / 10^5 | about 1.5K/s |
| Fan-out writes (push) | 1.5K x 200 followers | about 300K feed inserts/s average; peak about 1M/s |
| Metadata storage | 150M x 1 KB | 150 GB/day (about 55 TB/year) |
| Media storage | 150M x 500 KB | 75 TB/day, about 27 PB/year |
| Feed cache | 300M users x 500 post ids x 8 B | about 1.2 TB in Redis (shardable) |

Read:write is about 20:1 on requests, and fan-out multiplies the write side. Media dominates storage and bandwidth, which is why it is handled by [CDN and object storage](/chapters/cdn-object-storage).

## 3. API

```http
POST /v1/posts                     { "text": "...", "mediaIds": ["m_1"] }   -> 201 { "postId": "p_91" }
POST /v1/users/{id}/follow         -> 204
DELETE /v1/users/{id}/follow       -> 204
GET  /v1/feed?cursor=<opaque>&limit=20
  -> 200 { "items": [ {postId, author, text, media, likeCount, createdAt} ], "nextCursor": "<opaque>" }
```

The cursor encodes the position (for example the last post's `(score, postId)`), so inserting new posts at the top does not shift pages and cause duplicates or skips. Upload media separately via pre-signed URLs, then reference `mediaIds`. Make post creation [idempotent](/chapters/idempotency). See [REST API Design](/chapters/rest-api-design).

## 4. Data model

```text
users(user_id, name, ...)
follows(follower_id, followee_id, created_at)     -- two indexes/tables: who I follow, who follows me
posts(post_id, author_id, text, media_refs, created_at)   -- post_id time-sortable (Snowflake-style)
feed(user_id -> sorted list of (post_id, score))  -- Redis sorted set or list, capped at ~500-1000
post_stats(post_id, likes, comments)              -- counters, eventually consistent
```

- **Graph storage.** `follows` is queried both ways ("who does U follow" for pull, "who follows U" for push). Store it in a sharded relational DB or wide-column store with two tables, one keyed by follower and one by followee. A dedicated graph DB is not required at this scale.
- **Posts** are append-mostly with key lookup by id and by author (`author_id, created_at` index for profile pages). Shard by `post_id` or `author_id`. Time-sortable ids ([Unique ID Generation](/chapters/unique-id-generation)) let you sort by id instead of timestamp.
- **Feed** per user lives in Redis as a sorted set: `ZADD feed:{userId} <score> <postId>`, trimmed with `ZREMRANGEBYRANK` to the latest N. Only **ids** are stored, never post bodies, so the structure is tiny and a post edit or delete needs no fan-out. See [Redis Basics](/chapters/redis-basics).

See [SQL vs NoSQL](/chapters/sql-vs-nosql) and [Sharding and Partitioning](/chapters/sharding-partitioning).

## 5. Two fan-out models

### Fan-out on read (pull)

On feed request: fetch the list of followees, fetch each one's recent posts, merge by time (a k-way merge; see [Heap and Top-K](/chapters/heap-basics-top-k) for the merge technique), take the top N.

- Pros: writes are cheap (one insert); no wasted work for inactive users; always fresh; unfollow takes effect instantly.
- Cons: read cost grows with the number of followees (follow 1,000 accounts: 1,000 lookups per feed open). Slow, hard to cache, and read QPS is the dominant load.

### Fan-out on write (push)

On post creation: look up all followers and insert the post id into each follower's feed list.

- Pros: reading the feed is one Redis range read, O(1)-ish and fast.
- Cons: **write amplification**. A user with 10M followers triggers 10M inserts per post. Work is wasted on followers who never open the app. Latency from post to appearance in feeds is non-zero (seconds to minutes for huge accounts), and unfollow or delete needs cleanup (or lazy filtering at read time).

### Hybrid (what real systems do)

- Normal users (say under about 10K followers): **push**.
- Celebrities (above a threshold): **do not fan out**; at read time, fetch the celebrity posts for the accounts the viewer follows and **merge** into the precomputed feed.
- Inactive users: skip push for users who have not logged in for N days; rebuild their feed on return by pull.

```mermaid
flowchart TB
    subgraph Write path
      P[User posts] --> PS[Post service]
      PS --> PDB[(Posts DB)]
      PS --> MQ[[Fan-out queue]]
      MQ --> FW[Fan-out workers]
      FW --> FG[(Follower graph)]
      FW -->|push post id| FC[(Feed cache: Redis<br/>per-user sorted set)]
    end
    subgraph Read path
      R[Feed request] --> FS[Feed service]
      FS --> FC
      FS -->|celebrity follows: pull| PDB
      FS --> RK[Ranker / merge]
      RK --> HY[Hydrate: posts, authors, counts]
      HY --> PC[(Post cache)]
      HY --> R
    end
```
*Figure: write path pushes ids for normal authors; read path merges the precomputed feed with celebrity posts, then hydrates ids into full objects.*

## 6. Deep dives

### Fan-out worker design

Posting must be fast, so the post service writes the post, enqueues a fan-out job and returns. Workers consume jobs from a queue ([Message Queues and Kafka](/chapters/message-queues-kafka-basics)), fetch followers in pages, and write to Redis in batches (pipelines). For large follower lists, split the job by follower id range so many workers share the load and a failure retries only a slice. Jobs must be idempotent: `ZADD` of the same member is naturally idempotent (see [Idempotent Consumers](/chapters/delivery-guarantees-idempotent-consumers)). Failed batches go to a [dead letter queue](/chapters/dead-letter-queue).

```js
// fan-out worker sketch (ioredis); one job = one post and one slice of followers
async function fanOutSlice({ postId, authorId, score, afterFollowerId, pageSize = 1000 }) {
  const followers = await graph.followersPage(authorId, afterFollowerId, pageSize);
  const pipe = redis.pipeline();
  for (const f of followers) {
    if (!f.activeRecently) continue;                       // skip dormant users
    pipe.zadd(`feed:${f.id}`, score, postId);              // idempotent
    pipe.zremrangebyrank(`feed:${f.id}`, 0, -801);         // keep newest 800
  }
  await pipe.exec();
  if (followers.length === pageSize) {
    await queue.enqueue({ postId, authorId, score, afterFollowerId: followers.at(-1).id });
  }
}
```

### Feed read path

1. `ZREVRANGE feed:{me}` for the page, starting from the cursor.
2. Fetch the list of celebrities I follow (cached per user), get their recent post ids, merge.
3. **Hydrate**: batch-get post objects (multi-get from a post cache, falling back to the DB), author profiles, like and comment counts. Hydrating by id keeps the stored feed small and always shows current content.
4. Filter out deleted, blocked or private posts.
5. Rank, return items plus `nextCursor`.

### Ranking

Start with reverse chronological (sort by time-sortable id). Real products add an ML ranking stage: candidate generation (the merged feed plus recommendations), feature fetch (affinity with author, post age, engagement), scoring, diversity rules. Keep ranking a separate service so the feed pipeline (candidate retrieval) can evolve independently. Interview answers should mention it but not dive deep unless asked.

### Caching

Cache aggressively at three levels: the feed id lists (Redis), post objects (hot posts follow a power law), and user profile snippets. Counters like likes are updated through a write-behind or sharded counter to avoid hot rows. See [Caching Strategies](/chapters/caching-strategies), [Distributed Caching](/chapters/distributed-caching), [Hot Keys](/chapters/hot-keys). A viral post's cache key can be replicated or fronted by a local in-process cache. Media is served from CDN with cache-friendly immutable URLs ([HTTP Caching](/chapters/http-caching)).

### Consistency choices

Eventual consistency is acceptable for others' posts, but a user must see their own post immediately: on post creation insert it into the author's own feed synchronously (or merge "my recent posts" on read). Follow and unfollow: unfollow should remove that author's posts from the feed; either delete entries lazily (filter at read time against the current follow set) or run a cleanup job. Deletes use tombstones filtered during hydration. See [Strong vs Eventual Consistency](/chapters/strong-vs-eventual-consistency).

### New user or cold start

A new follower has no history in the feed: on follow, backfill by pulling the followee's last N posts into the follower's feed. A returning dormant user triggers a rebuild by pull.

### Choosing the threshold

Define celebrity by follower count and by cost: if followers x posts per day exceed a budget, switch to pull. Make the threshold dynamic; an account crossing it must be handled (existing feeds keep old pushed entries, new posts are pulled).

## 7. Scaling and bottlenecks

| Bottleneck | Mitigation |
|------------|-----------|
| Fan-out write storm | Hybrid model, queue, skip inactive users, shard by follower range |
| Redis memory | Cap feed length (about 500 to 1000), store ids only, expire dormant feeds, shard by user id with [consistent hashing](/chapters/consistent-hashing) |
| Follower graph reads | Cache follower lists, paginate, denormalise follower counts |
| Hot post / hot author | Local caches, replicated keys, CDN for media |
| Read latency | Parallel hydration with multi-get, tight timeouts, partial results ([Graceful Degradation](/chapters/graceful-degradation)) |
| DB growth | Shard posts by id, archive old data, media in object storage |
| Lagging fan-out | Monitor queue lag; merge recent posts of followees on read as fallback |

## Real-world examples

- **Twitter** described its home timeline as fan-out on write into Redis timelines, with a special path for high-follower accounts merged on read (the hybrid approach), in Raffi Krikorian's "Timelines at Scale" talk.
- **Instagram** originally used a chronological feed built from Postgres/Redis and later moved to ML ranking; its media is delivered through CDN.
- **Facebook News Feed** is heavily ranked (EdgeRank, later ML models) and relies on pull plus ranking at read time with aggressive caching.
- **LinkedIn** uses a feed service with candidate generation and ranking stages, plus Kafka for events.

## Trade-offs

| Decision | Push | Pull | Hybrid |
|----------|------|------|--------|
| Read latency | Very low | High | Low |
| Write cost | High (amplified) | Low | Medium |
| Freshness | Delayed for large accounts | Instant | Mostly instant |
| Complexity | Medium | Low | Highest |
| Wasted work | Inactive followers | None | Limited |

Other trade-offs: store ids only (cheap, requires hydration) versus whole objects (faster reads, expensive fan-out and stale on edits); chronological (predictable, simple) versus ranked (engagement, complexity, opacity); strict deletes (immediate, expensive) versus lazy filtering.

## Common pitfalls

1. **Pushing full post bodies** into every follower's feed.
2. **Ignoring celebrities**, which breaks pure push.
3. **Offset pagination**, which duplicates or skips items as new posts arrive.
4. **Unbounded feed lists** that blow up memory.
5. **Fan-out inside the post request**, making posting slow or failing it when the fan-out fails.
6. **Non-idempotent fan-out jobs**, producing duplicates on retries.
7. **Forgetting unfollow, delete and block semantics.**
8. **Treating the feed as strongly consistent**, over-paying for guarantees nobody notices.
9. **Fan-out to inactive users**, wasting most of the write budget.

## Interview questions

### Q: Fan-out on write or on read? Which would you choose?

Neither alone. Reads dominate, so precomputing feeds (push) for the majority of users gives fast reads. Accounts with huge follower counts would cause write storms, so for them use pull and merge at read time. Skip push for inactive users. State the numbers: with 200 average followers the push cost is manageable, with 50M followers it is not.

### Q: What do you store in the user's feed cache?

Only post ids with a score (time or rank), in a Redis sorted set capped at the latest few hundred. Content is hydrated on read from a post cache and DB. This keeps memory small and makes edits and deletes cheap.

### Q: How do you paginate?

Cursor-based: the cursor holds the last seen sort key (score and post id). Because the list changes while the user scrolls, offsets would skip or repeat items. See [Pagination](/chapters/pagination).

### Q: How do you handle a celebrity with 100M followers posting?

Do not fan out. The post is saved once. When a follower loads the feed, the feed service pulls recent posts of the celebrities they follow (from a hot cache) and merges with the precomputed feed. The post is also CDN/cache friendly because millions read the same object.

### Q: How would you add ranking?

Add a ranking service after candidate retrieval: gather the merged candidates, fetch features (author affinity, recency, engagement), score with a model, apply business rules and diversity, then return the top N. Candidate generation stays the same, so the chronological system is the foundation.

### Q: What if the fan-out queue falls behind?

Monitor lag. Scale workers horizontally (partition jobs by follower range), prioritise active users, and degrade gracefully: the read path also pulls recent posts from followees that it detects are missing, so users still see fresh content. Add backpressure and alerts.

### Q: How do you make it consistent for the poster?

Insert the post into the author's own feed synchronously (or merge their latest posts at read time), so the author sees it immediately even while follower fan-out is still in progress.

## Further reading

- Raffi Krikorian, "Timelines at Scale" (QCon/InfoQ talk) on Twitter's timeline architecture.
- Alex Xu, *System Design Interview Vol. 1*, "Design a news feed system".
- Instagram Engineering blog posts on feed and Postgres/Redis scaling.
- Martin Kleppmann, *Designing Data-Intensive Applications*, the Twitter timelines example in chapter 1.
- Related: [Fan-out: Push vs Pull](/chapters/fan-out-push-vs-pull), [Caching Strategies](/chapters/caching-strategies), [Design Chat System](/chapters/design-chat-system).

## Hands-on practice

Implement both fan-out-on-write and fan-out-on-read for a tiny social feed in memory and compare their costs for a normal user versus a celebrity. It exercises the chapter's central trade-off and the hybrid approach.

### Setup

```bash
mkdir sd-lab && cd sd-lab && npm init -y
node --version   # 24.x
```

Only Node.js 24 built-ins are used (`node:http`, `node:test`, `fetch`), so there is nothing else to install.

### Steps

1. Create `feed.mjs` with `follows: Map<user, Set<user>>` (followers per author), `posts: Map<id, {author, ts, text}>`, and `timelines: Map<user, id[]>`.
2. Implement `postWrite(author, text)` that stores the post and pushes its id onto every follower's timeline (fan-out on write). Count timeline writes in a counter.
3. Implement `readPull(user, followees)` that fetches the latest 20 posts from each followee and merges them by `ts` (fan-out on read). Count posts touched.
4. Generate a graph: 10000 users, a normal author with 200 followers, and one celebrity with 5000 followers. Have each author post 10 times.
5. Print writes (push) versus reads touched (pull) per post and per feed view for both author types.
6. Implement the hybrid: push for authors under 1000 followers, pull for celebrities at read time, merging both. Verify it returns the same feed as pure pull.
7. Draw the architecture as a Mermaid flowchart in `design.md`.

### Done when

- [ ] Push and pull produce identical top-20 feeds for a sample user.
- [ ] You have printed numbers showing the celebrity push cost blow-up.
- [ ] The hybrid feed matches pure pull for users who follow a mix of normal and celebrity accounts.
- [ ] `design.md` states the follower threshold you chose and why.

### Stretch

- Add pagination with a cursor `(ts, id)` and test that no post repeats.
- Handle unfollow and deleted posts in the timeline.
