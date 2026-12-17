# Curriculum

Owner: content. Transcribed from `topics_to_cover/*.png` (10 category screenshots numbered 01/10 ... 10/10, plus one "Asked in interviews = ★ MUST" summary).
Totals: 129 topics (128 from the screenshots plus `logging-monitoring-tools`, added by user request), 66 ★ MUST (per-category MUST counts below match the badges on every screenshot).

Conventions:
- `#` is the topic number as printed on the screenshot; it is the chapter's `order` within its category.
- Slugs are stable kebab-case IDs, unique across the whole course. Chapter file: `content/chapters/<category-slug>/<topic-slug>.md`. Don't rename a slug once a chapter exists (progress is keyed on it).
- `(?)` marks text completed by guess because the screenshot cut it off at the right edge.
- Category numbers (`## NN`, summary table) are the course order (D41), not the screenshot numbers; the order is api-design, auth-security, database-design, backend-architecture, then the rest as screenshotted.
- Writing order: course order (category 01 topic 01, 02, ..., then category 02, ...), because chapters unlock strictly sequentially (contracts.md, "Unlocking"). ★ MUST only affects depth and XP, not order.

| # | Category | Category slug | Topics | ★ MUST |
|---|----------|---------------|--------|--------|
| 01 | API Design & Communication | api-design | 14 | 11 |
| 02 | Authentication & Security | auth-security | 12 | 8 |
| 03 | Database Design & Management | database-design | 14 | 10 |
| 04 | Backend Architecture | backend-architecture | 12 | 4 |
| 05 | Caching Architecture | caching | 11 | 5 |
| 06 | Distributed Systems & Scalability | distributed-systems | 12 | 9 |
| 07 | Message Queues & Event-Driven Systems | messaging | 13 | 8 |
| 08 | Performance & Reliability | performance-reliability | 12 | 4 |
| 09 | DevOps, Deployment & Observability | devops-observability | 12 | 5 |
| 10 | Real-World System Design | system-design | 17 | 2 |
| | **Total** | | **129** | **66** |

## 01 API Design & Communication (`api-design`, 14 topics, 11 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | REST API Design | rest-api-design |
| 02 | ★ | HTTP Methods & Status Codes | http-methods-status-codes |
| 03 | ★ | Pagination (Offset vs Cursor) | pagination |
| 04 | ★ | Idempotency | idempotency |
| 05 | ★ | Rate Limiting | rate-limiting |
| 06 | ★ | API Versioning | api-versioning |
| 07 | ★ | GraphQL | graphql |
| 08 | ★ | gRPC | grpc |
| 09 | ★ | WebSockets & Real-Time Updates | websockets-real-time |
| 10 | | Server-Sent Events (SSE) | server-sent-events |
| 11 | | Long Polling | long-polling |
| 12 | ★ | Webhooks | webhooks |
| 13 | ★ | Request Validation & Error Handling | request-validation-error-handling |
| 14 | | API Documentation (OpenAPI (?)) | api-documentation-openapi |

## 02 Authentication & Security (`auth-security`, 12 topics, 8 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Authentication vs Authorization | authentication-vs-authorization |
| 02 | ★ | Session vs JWT Authentication | session-vs-jwt |
| 03 | ★ | OAuth 2.0 & OpenID Connect | oauth2-openid-connect |
| 04 | | Refresh Tokens | refresh-tokens |
| 05 | ★ | Role-Based Access Control (RBAC) | rbac |
| 06 | | API Keys | api-keys |
| 07 | ★ | Password Hashing (bcrypt, Argon2) | password-hashing |
| 08 | ★ | HTTPS & TLS | https-tls |
| 09 | | Encryption at Rest | encryption-at-rest |
| 10 | ★ | SQL Injection | sql-injection |
| 11 | ★ | XSS & CSRF | xss-csrf |
| 12 | | Secrets Management | secrets-management |

## 03 Database Design & Management (`database-design`, 14 topics, 10 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | SQL vs NoSQL | sql-vs-nosql |
| 02 | | Data Modeling & Schema Design | data-modeling-schema-design |
| 03 | ★ | Normalization vs Denormalization | normalization-vs-denormalization |
| 04 | ★ | Indexing (B-tree, Composite, Covering (?)) | indexing |
| 05 | ★ | Replication (Leader–Follower, Multi-Leader (?)) | replication |
| 06 | ★ | Sharding & Partitioning | sharding-partitioning |
| 07 | ★ | ACID & Transactions | acid-transactions |
| 08 | ★ | Isolation Levels | isolation-levels |
| 09 | ★ | Optimistic vs Pessimistic Locking | optimistic-vs-pessimistic-locking |
| 10 | ★ | Connection Pooling | connection-pooling |
| 11 | ★ | N+1 Query Problem | n-plus-one-query-problem |
| 12 | | B-tree vs LSM Storage | btree-vs-lsm-storage |
| 13 | | Change Data Capture (CDC) | change-data-capture |
| 14 | | Database Migrations | database-migrations |

## 04 Backend Architecture (`backend-architecture`, 12 topics, 4 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Monolith vs Microservices | monolith-vs-microservices |
| 02 | | Modular Monolith | modular-monolith |
| 03 | ★ | API Gateway | api-gateway |
| 04 | | Backend for Frontend (BFF) | backend-for-frontend |
| 05 | ★ | Service Discovery | service-discovery |
| 06 | | Service Mesh | service-mesh |
| 07 | ★ | Event-Driven Architecture | event-driven-architecture |
| 08 | | Layered Architecture | layered-architecture |
| 09 | | Clean / Hexagonal Architecture | clean-hexagonal-architecture |
| 10 | | Domain-Driven Design (DDD) | domain-driven-design |
| 11 | | Multi-Tenant Architecture | multi-tenant-architecture |
| 12 | | Serverless (AWS Lambda) | serverless |

## 05 Caching Architecture (`caching`, 11 topics, 5 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Caching Strategies (Cache-Aside, Write-Through, Write-Back) | caching-strategies |
| 02 | ★ | Cache Invalidation & TTL | cache-invalidation-ttl |
| 03 | ★ | Eviction Policies (LRU, LFU) | eviction-policies |
| 04 | ★ | Redis Basics & Data Structures | redis-basics |
| 05 | | Distributed Caching | distributed-caching |
| 06 | ★ | CDN & Object Storage (S3) | cdn-object-storage |
| 07 | | Client-Side / HTTP Caching | http-caching |
| 08 | | Cache Stampede | cache-stampede |
| 09 | | Hot Keys | hot-keys |
| 10 | | Cache Consistency | cache-consistency |
| 11 | | Redis vs Memcached | redis-vs-memcached |

## 06 Distributed Systems & Scalability (`distributed-systems`, 12 topics, 9 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Horizontal vs Vertical Scaling | horizontal-vs-vertical-scaling |
| 02 | ★ | Load Balancing | load-balancing |
| 03 | ★ | Consistent Hashing | consistent-hashing |
| 04 | ★ | CAP Theorem | cap-theorem |
| 05 | ★ | Strong vs Eventual Consistency | strong-vs-eventual-consistency |
| 06 | ★ | Distributed Locking | distributed-locking |
| 07 | ★ | Saga Pattern | saga-pattern |
| 08 | ★ | Two-Phase Commit (2PC) | two-phase-commit |
| 09 | | Leader Election & Consensus (Raft, Paxos (?)) | leader-election-consensus |
| 10 | | Quorum (R + W > N) | quorum |
| 11 | ★ | Unique ID Generation (Snowflake, UUID (?)) | unique-id-generation |
| 12 | | Fault Tolerance & Failover | fault-tolerance-failover |

## 07 Message Queues & Event-Driven Systems (`messaging`, 13 topics, 8 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Message Queues & Kafka Basics | message-queues-kafka-basics |
| 02 | ★ | Kafka vs RabbitMQ vs SQS | kafka-vs-rabbitmq-vs-sqs |
| 03 | ★ | Pub/Sub Pattern | pub-sub-pattern |
| 04 | ★ | Consumer Groups & Partitions | consumer-groups-partitions |
| 05 | ★ | Delivery Guarantees & Idempotent Consumers | delivery-guarantees-idempotent-consumers |
| 06 | | Message Ordering | message-ordering |
| 07 | ★ | Dead Letter Queue (DLQ) | dead-letter-queue |
| 08 | ★ | Fan-out (Push vs Pull) | fan-out-push-vs-pull |
| 09 | | Transactional Outbox | transactional-outbox |
| 10 | | Event Sourcing | event-sourcing |
| 11 | ★ | CQRS | cqrs |
| 12 | | Stream Processing | stream-processing |
| 13 | | Backpressure | backpressure |

## 08 Performance & Reliability (`performance-reliability`, 12 topics, 4 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Timeouts, Retries & Circuit Breakers | timeouts-retries-circuit-breakers |
| 02 | | Bulkhead Pattern | bulkhead-pattern |
| 03 | | Graceful Degradation | graceful-degradation |
| 04 | ★ | Async Processing & Background Jobs | async-processing-background-jobs |
| 05 | ★ | Query Optimization | query-optimization |
| 06 | ★ | Thread Pools & Non-Blocking I/O | thread-pools-non-blocking-io |
| 07 | | Load Shedding | load-shedding |
| 08 | | Health Checks | health-checks |
| 09 | | Graceful Shutdown | graceful-shutdown |
| 10 | | Latency Percentiles (p50, p95, p99 (?)) | latency-percentiles |
| 11 | | Load Testing | load-testing |
| 12 | | Disaster Recovery (RPO, RTO) | disaster-recovery |

## 09 DevOps, Deployment & Observability (`devops-observability`, 12 topics, 5 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Logging, Metrics & Tracing | logging-metrics-tracing |
| 02 | | Logging & Monitoring Tools: Morgan, Prometheus & Grafana | logging-monitoring-tools |
| 03 | | SLOs, SLAs & Alerting | slos-slas-alerting |
| 04 | ★ | Docker & Containers | docker-containers |
| 05 | | Kubernetes Basics | kubernetes-basics |
| 06 | | Autoscaling | autoscaling |
| 07 | ★ | CI/CD Pipelines | ci-cd-pipelines |
| 08 | ★ | Blue-Green Deployment | blue-green-deployment |
| 09 | ★ | Canary Releases | canary-releases |
| 10 | | Feature Flags | feature-flags |
| 11 | | Infrastructure as Code | infrastructure-as-code |
| 12 | | Multi-Region Deployment | multi-region-deployment |

## 10 Real-World System Design (`system-design`, 17 topics, 2 MUST)

The screenshot groups these as "Start here" (01-02) and "Top 10 designs to practise" (03-12), then says "+ 5 more designs in the PDF" without naming them. Topics 13-17 below are placeholders picked by content, not from the screenshots; replace them if the real list turns up (no chapters exist for them yet, so renaming is free).

| # | ★ | Topic | Example (from screenshot) | Slug |
|---|---|-------|---------------------------|------|
| 01 | ★ | System Design Interview Framework | | system-design-interview-framework |
| 02 | ★ | Back-of-the-Envelope Estimation | | back-of-the-envelope-estimation |
| 03 | | Design URL Shortener (Bitly) | | design-url-shortener |
| 04 | | Design Rate Limiter | IRCTC Tatkal | design-rate-limiter |
| 05 | | Design WhatsApp / Chat System | | design-chat-system |
| 06 | | Design Instagram News Feed | | design-news-feed |
| 07 | | Design Notification System | OTP, order updates | design-notification-system |
| 08 | | Design Ticket Booking | BookMyShow, IRCTC | design-ticket-booking |
| 09 | | Design Uber / Ride Matching | Ola, Rapido | design-ride-matching |
| 10 | | Design YouTube / Video Streaming | Hotstar live | design-video-streaming |
| 11 | | Design Payment System | UPI checkout | design-payment-system |
| 12 | | Design Google Drive / File Storage | | design-file-storage |
| 13 | | (?) Design Web Crawler | not in screenshots | design-web-crawler |
| 14 | | (?) Design Search Autocomplete / Typeahead | not in screenshots | design-search-autocomplete |
| 15 | | (?) Design Distributed Key-Value Store | not in screenshots | design-key-value-store |
| 16 | | (?) Design Food Delivery (Swiggy, Zomato) | not in screenshots | design-food-delivery |
| 17 | | (?) Design Leaderboard / Top-K | not in screenshots | design-leaderboard |

## Cross-check against the "Asked in interviews = ★ MUST" summary

The summary card says "66 of 128 topics · do these first" and shows only its first 12 rows: API Gateway, Service Discovery, SQL vs NoSQL, Sharding & Partitioning, Optimistic vs Pessimistic Locking, N+1 Query Problem, Idempotency, Rate Limiting, Consistent Hashing, CAP Theorem, Kafka vs RabbitMQ vs SQS, SQL Injection. All 12 are ★ above, and the per-category badges (4+10+11+5+9+8+8+4+5+2) add up to 66.


# DSA

Owner: content. Entry-level, interview-ready DSA course following the NeetCode roadmap order. No judged exercises: each chapter is theory, and practice is the LeetCode problems in `content/problems.json`. ★ MUST = core patterns asked in entry-level interviews.

| # | Category | Category slug | Topics | ★ MUST |
|---|----------|---------------|--------|--------|
| 01 | DSA Foundations | dsa-foundations | 4 | 3 |
| 02 | Arrays & Hashing | dsa-arrays-hashing | 4 | 3 |
| 03 | Two Pointers | dsa-two-pointers | 2 | 2 |
| 04 | Sliding Window | dsa-sliding-window | 2 | 2 |
| 05 | Stack | dsa-stack | 2 | 2 |
| 06 | Binary Search | dsa-binary-search | 3 | 2 |
| 07 | Linked List | dsa-linked-list | 3 | 2 |
| 08 | Trees | dsa-trees | 4 | 3 |
| 09 | Tries | dsa-tries | 2 | 1 |
| 10 | Heap / Priority Queue | dsa-heap-priority-queue | 2 | 1 |
| 11 | Backtracking | dsa-backtracking | 2 | 1 |
| 12 | Graphs | dsa-graphs | 3 | 3 |
| 13 | Advanced Graphs | dsa-advanced-graphs | 3 | 1 |
| 14 | 1-D Dynamic Programming | dsa-1d-dp | 3 | 2 |
| 15 | 2-D Dynamic Programming | dsa-2d-dp | 3 | 2 |
| 16 | Greedy | dsa-greedy | 2 | 1 |
| 17 | Intervals | dsa-intervals | 2 | 1 |
| 18 | Math & Geometry | dsa-math-geometry | 2 | 1 |
| 19 | Bit Manipulation | dsa-bit-manipulation | 2 | 0 |
| | **Total** | | **50** | **33** |

## 01 DSA Foundations (`dsa-foundations`, 4 topics, 3 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Big-O & Complexity Analysis | big-o-complexity |
| 02 | ★ | Arrays & Strings Essentials | arrays-and-strings |
| 03 | ★ | Recursion Basics | recursion-basics |
| 04 |  | Sorting Basics | sorting-basics |

## 02 Arrays & Hashing (`dsa-arrays-hashing`, 4 topics, 3 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Hash Maps & Sets | hash-maps-and-sets |
| 02 | ★ | Frequency Counting & Bucket Sort | frequency-counting-bucket-sort |
| 03 | ★ | Prefix Sums & Products | prefix-sums-and-products |
| 04 |  | String Encoding & Parsing | string-encoding-parsing |

## 03 Two Pointers (`dsa-two-pointers`, 2 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Two Pointers: Opposite Ends | two-pointers-opposite-ends |
| 02 | ★ | Two Pointers: 3Sum & K-Sum | two-pointers-k-sum |

## 04 Sliding Window (`dsa-sliding-window`, 2 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Fixed-Size Sliding Window | fixed-size-sliding-window |
| 02 | ★ | Variable-Size Sliding Window | variable-size-sliding-window |

## 05 Stack (`dsa-stack`, 2 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Stack Basics | stack-basics |
| 02 | ★ | Monotonic Stack | monotonic-stack |

## 06 Binary Search (`dsa-binary-search`, 3 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Binary Search: The Classic | binary-search-classic |
| 02 | ★ | Binary Search on Rotated Arrays | rotated-sorted-array-search |
| 03 |  | Binary Search on the Answer | binary-search-on-answer |

## 07 Linked List (`dsa-linked-list`, 3 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Linked List Basics & Reversal | linked-list-basics-reversal |
| 02 | ★ | Fast & Slow Pointers | fast-slow-pointers |
| 03 |  | Linked List Merging & LRU Cache Design | linked-list-merge-and-lru |

## 08 Trees (`dsa-trees`, 4 topics, 3 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Tree DFS & Traversals | tree-dfs-traversals |
| 02 | ★ | Tree BFS & Level Order | tree-bfs-level-order |
| 03 | ★ | Binary Search Trees | binary-search-tree |
| 04 |  | Tree Construction & Path Problems | tree-construction-and-paths |

## 09 Tries (`dsa-tries`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Trie (Prefix Tree) Basics | trie-basics |
| 02 |  | Trie: Wildcards & Grid Word Search | trie-wildcard-and-grid-search |

## 10 Heap / Priority Queue (`dsa-heap-priority-queue`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Heap Basics & Top-K | heap-basics-top-k |
| 02 |  | Two Heaps & Scheduling | two-heaps-scheduling |

## 11 Backtracking (`dsa-backtracking`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Subsets, Combinations & Permutations | subsets-combinations-permutations |
| 02 |  | Backtracking: Grid & Constraint Search | grid-and-constraint-search |

## 12 Graphs (`dsa-graphs`, 3 topics, 3 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Graph Representation & Grid BFS/DFS | graph-representation-grid-traversal |
| 02 | ★ | Topological Sort | topological-sort |
| 03 | ★ | Union-Find (Disjoint Set) | union-find |

## 13 Advanced Graphs (`dsa-advanced-graphs`, 3 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Dijkstra's Shortest Path | dijkstra-shortest-path |
| 02 |  | Minimum Spanning Tree | minimum-spanning-tree |
| 03 |  | Bellman-Ford & Euler Paths | bellman-ford-and-euler-paths |

## 14 1-D Dynamic Programming (`dsa-1d-dp`, 3 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | DP: Memoization vs Tabulation | dp-memoization-vs-tabulation |
| 02 | ★ | 1-D DP Patterns | dp-one-dimensional-patterns |
| 03 |  | DP: Sequences, Strings & Partitions | dp-sequence-and-partition |

## 15 2-D Dynamic Programming (`dsa-2d-dp`, 3 topics, 2 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Grid DP | grid-dp |
| 02 | ★ | String DP: LCS & Edit Distance | string-dp-lcs-edit-distance |
| 03 |  | Knapsack & State-Machine DP | dp-knapsack-and-state-machines |

## 16 Greedy (`dsa-greedy`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Greedy: Local Choice & Exchange Argument | greedy-choice-and-exchange |
| 02 |  | Greedy: Jumps & Partitions | greedy-jump-and-partition |

## 17 Intervals (`dsa-intervals`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 | ★ | Merge Intervals Pattern | merge-intervals-pattern |
| 02 |  | Interval Scheduling & Sweep Line | interval-scheduling-sweep |

## 18 Math & Geometry (`dsa-math-geometry`, 2 topics, 1 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 |  | Math & Number Tricks | math-number-tricks |
| 02 | ★ | Matrix Manipulation | matrix-manipulation |

## 19 Bit Manipulation (`dsa-bit-manipulation`, 2 topics, 0 MUST)

| # | ★ | Topic | Slug |
|---|---|-------|------|
| 01 |  | Bitwise Operators & XOR Tricks | bitwise-operators-and-xor |
| 02 |  | Bit Counting & Masks | bit-counting-and-masks |
