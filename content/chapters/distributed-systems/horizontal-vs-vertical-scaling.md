---
title: Horizontal vs Vertical Scaling
slug: horizontal-vs-vertical-scaling
category: distributed-systems
order: 1
must: true
xp: 20
summary: Scale up by buying a bigger machine or scale out by adding more machines, and why the second one forces you to make your services stateless.
readingMinutes: 17
exercises: []
---

## TL;DR

- **Vertical scaling (scale up)** means giving one machine more CPU, RAM, disk or network. **Horizontal scaling (scale out)** means running more machines and splitting the work between them.
- Vertical is the simplest thing that works: no code changes, no distributed-systems problems. It has a hard ceiling (the biggest instance you can rent), a price curve that bends upward, and one big **single point of failure**.
- Horizontal has a much higher ceiling and gives redundancy, but it only works if the work can be divided. For stateless web servers that is easy (put a [load balancer](/chapters/load-balancing) in front). For state (databases, sessions, caches, locks) it is the hard part of backend engineering.
- The practical recipe is: scale up first while it is cheap, make the application tier **stateless**, scale it out behind a load balancer, then deal with the stateful tier separately using [replication](/chapters/replication) (for reads) and [sharding](/chapters/sharding-partitioning) (for writes and data size).
- Neither is "better". Interviewers want you to name the bottleneck first (CPU, memory, I/O, connections, a single hot row), then pick the cheapest change that removes it.

## The two directions

Imagine an API server that is saturating its CPU at 800 requests per second.

```mermaid
flowchart LR
    subgraph V["Vertical: one bigger box"]
        A1["App server<br/>4 vCPU / 16 GB"] --> A2["App server<br/>32 vCPU / 128 GB"]
    end
    subgraph H["Horizontal: more boxes"]
        LB["Load balancer"] --> S1["App 4 vCPU"]
        LB --> S2["App 4 vCPU"]
        LB --> S3["App 4 vCPU"]
        LB --> S4["App 4 vCPU"]
    end
```
*Figure: the same capacity goal reached by growing one node or by multiplying nodes.*

| Aspect | Vertical (scale up) | Horizontal (scale out) |
|--------|--------------------|------------------------|
| Change needed in code | None, usually | Often: statelessness, idempotency, partitioning |
| Upper limit | The largest machine available | Practically the budget and your operational skill |
| Failure behaviour | One machine down = outage | One machine down = reduced capacity |
| Cost curve | Superlinear at the top end (big instances cost disproportionately more) | Roughly linear per node, plus overhead |
| Downtime to scale | Often a restart or resize (some downtime) | None: add nodes while serving traffic |
| Latency | Local memory and local calls, no network hops | Network hops between nodes, coordination cost |
| Consistency | Single node, trivially consistent | Requires thinking about [consistency](/chapters/strong-vs-eventual-consistency) |
| Operational complexity | Low | Higher: deployment, discovery, monitoring across many nodes |

## Vertical scaling in depth

Vertical scaling is not only "buy RAM". Each resource helps different bottlenecks:

- **CPU**: more cores help CPU-bound work, but only if the software uses them. A single Node.js process runs your JavaScript on one thread, so 32 cores do nothing for one process unless you use `cluster`, `worker_threads` or several processes.
- **Memory**: bigger working sets, bigger page cache, bigger in-memory caches. For a database, "the hot data fits in RAM" is often the single biggest performance step.
- **Disk**: faster storage (NVMe instead of network disks) and more IOPS. Databases are often I/O bound long before they are CPU bound.
- **Network**: higher bandwidth, which matters for proxies, streaming and file serving.

Why teams start here:

1. **No architectural cost.** The application does not change. You resize, restart, done.
2. **Strong guarantees stay cheap.** One Postgres primary gives you full [ACID transactions](/chapters/acid-transactions) with zero coordination. Splitting the data across nodes gives that up or makes it expensive.
3. **Modern single machines are huge.** Cloud providers rent machines with hundreds of vCPUs and multiple terabytes of RAM. A surprising number of products never outgrow one well-tuned database primary.

Why it stops:

- **Ceiling.** There is a biggest instance. When you have bought it, the next step is a rewrite.
- **Diminishing returns.** Doubling cores rarely doubles throughput. Lock contention, memory bandwidth and NUMA effects eat the gain. Amdahl's law says that if 10% of the work is serial, you can never get more than a 10x speed-up no matter how many cores you add.
- **Blast radius.** Everything lives on one machine. Hardware failure, a kernel bug or a bad deploy takes down the entire service.
- **Resize downtime.** Changing instance type typically stops the machine (managed databases can reduce this with failover, but there is still a blip).

## Horizontal scaling in depth

Horizontal scaling spreads work across several nodes. Two very different problems hide under the same name.

### Scaling the stateless tier

A stateless service keeps no per-user data in its own memory or disk between requests. Any request can go to any instance, so you can run N copies and put a load balancer in front. This is the easy case, and it is how most web/API tiers scale.

To make a service stateless, move state out of the process:

| State | Where it lives in a stateless design |
|-------|--------------------------------------|
| User sessions | Signed tokens ([session vs JWT](/chapters/session-vs-jwt)) or a shared store like Redis ([Redis basics](/chapters/redis-basics)) |
| Uploaded files | Object storage ([CDN and object storage](/chapters/cdn-object-storage)), not local disk |
| Caches | A shared [distributed cache](/chapters/distributed-caching), or accept per-instance caches that are only optimisations |
| Scheduled jobs | A single scheduler or a job queue with [distributed locking](/chapters/distributed-locking) so only one instance runs each job |
| Configuration | Environment or a config service, identical for all instances |
| Long-lived connections | The hard exception: WebSockets pin a client to an instance, see [WebSockets](/chapters/websockets-real-time) |

A minimal illustration of a bug that only appears when you scale out:

```js
// BAD: works with one instance, breaks with two.
const express = require("express");
const app = express();
const carts = new Map(); // state stored in this process's memory

app.post("/cart/:user/items", express.json(), (req, res) => {
  const items = carts.get(req.params.user) ?? [];
  items.push(req.body.sku);
  carts.set(req.params.user, items);
  res.json(items);
});
// Request 1 lands on instance A, request 2 on instance B: the cart "loses" an item.
// Fix: keep the cart in Redis or the database, keyed by user id.
```

### Scaling the stateful tier

Databases cannot just be cloned, because each copy would hold different data. There are three standard moves, usually applied in this order:

1. **Vertical first**, plus tuning ([indexing](/chapters/indexing), [query optimization](/chapters/query-optimization), [connection pooling](/chapters/connection-pooling)).
2. **Read replicas** ([replication](/chapters/replication)): one primary takes writes, N replicas serve reads. This scales read throughput and adds failover capacity, at the price of replication lag.
3. **Sharding** ([sharding and partitioning](/chapters/sharding-partitioning)): split the dataset by a key so each node holds a slice. This scales writes and data volume, but cross-shard queries and transactions become expensive. The key question is how keys map to nodes, which leads to [consistent hashing](/chapters/consistent-hashing).

```mermaid
flowchart TB
    C["Clients"] --> LB["Load balancer"]
    LB --> A1["Stateless app 1"]
    LB --> A2["Stateless app 2"]
    LB --> A3["Stateless app N"]
    A1 & A2 & A3 --> R["Redis: sessions, cache"]
    A1 & A2 & A3 --> P["Primary DB (writes)"]
    A1 & A2 & A3 -. reads .-> RR1["Read replica 1"]
    A1 & A2 & A3 -. reads .-> RR2["Read replica 2"]
    P -- replication --> RR1
    P -- replication --> RR2
```
*Figure: a typical scaled-out architecture. The app tier is cloned freely, the data tier needs replicas and eventually shards.*

## Choosing: start from the bottleneck

Do not choose a direction in the abstract. Measure first ([latency percentiles](/chapters/latency-percentiles), [load testing](/chapters/load-testing)), then ask what is saturated.

| Symptom | Likely bottleneck | First move |
|---------|-------------------|------------|
| CPU at 100% on app servers, DB idle | App compute | Scale out the app tier (cheap, stateless) |
| DB CPU high, slow queries | Missing index or bad query | Fix the query before buying hardware |
| DB read QPS too high, writes fine | Read volume | Cache ([caching strategies](/chapters/caching-strategies)), then read replicas |
| DB write throughput or disk full | Write volume or data size | Vertical first, then shard |
| "too many connections" errors | Connection count, not compute | Pooling, a proxy such as PgBouncer, fewer app instances per DB |
| One row or key is hot | Contention on one item | Neither direction helps; redesign ([hot keys](/chapters/hot-keys)) |
| Memory pressure on a cache | Working set too large | Bigger instance, or cluster with consistent hashing |

Notice the last two rows. Some bottlenecks are not about machine size at all. Adding servers to a system limited by one contended row makes it slower, because now more clients fight over the same lock.

### Scalability is not only throughput

- **Throughput scaling**: more requests per second. Both directions help.
- **Data scaling**: more data than one node can hold. Needs horizontal partitioning.
- **Availability scaling**: surviving failures. Needs more than one node, so it needs horizontal, even if one node could handle the load. Two small machines in different zones beat one huge one for uptime.

## Cost and efficiency

Cloud pricing makes this concrete. Within an instance family, price roughly scales with size, but the largest sizes and memory-optimised or GPU variants often carry a premium, and there is no bigger one to buy afterward. On the other hand, horizontal scaling has overhead: every node costs idle headroom, you pay for load balancers, inter-node traffic and the engineers who operate it all.

Horizontal scaling also pairs with **elasticity**: [autoscaling](/chapters/autoscaling) adds nodes at peak and removes them at night, so you pay for what you use. Vertical scaling usually cannot shrink and grow within minutes.

Rule of thumb for **headroom**: run each node at 50-70% peak utilisation so that if one of N nodes dies, the survivors absorb its share. With N=3, losing one node moves 50% extra load onto the other two, so each must stay below about 66%. With N=10, each survivor only gets about 11% extra, which is why more, smaller nodes give better failure economics.

## Real-world examples

- **Stack Overflow** famously served very large traffic from a small number of powerful, vertically scaled SQL Server machines plus caching, showing how far scale-up can go with good engineering.
- **Stateless web tier at any large company**: Netflix, Amazon and others run thousands of identical instances behind load balancers and replace instances freely (the "cattle, not pets" model).
- **Instagram and Pinterest** sharded their PostgreSQL/MySQL data horizontally once a single primary could not hold writes and data volume.
- **Amazon DynamoDB, Cassandra, and Redis Cluster** are built to scale out from day one, partitioning data by key across nodes using [consistent hashing](/chapters/consistent-hashing)-style schemes.
- **Kubernetes** [horizontal pod autoscaler](/chapters/kubernetes-basics) is horizontal scaling automated: add replicas when CPU or a custom metric rises. The vertical pod autoscaler adjusts requests and limits per pod instead.
- **Node.js cluster mode and PM2** use vertical headroom on one host by running one process per core, a halfway house: horizontal across processes, vertical across the host.

## Trade-offs

- **Simplicity vs ceiling**: vertical keeps everything simple but caps out; horizontal removes the cap and adds distributed-systems problems (partial failure, [consistency](/chapters/strong-vs-eventual-consistency), coordination).
- **Consistency vs scale**: one node gives easy [ACID](/chapters/acid-transactions); many nodes force you to pick, as in the [CAP theorem](/chapters/cap-theorem).
- **Availability**: horizontal gives redundancy, vertical gives a single point of failure (unless you also add a standby, which is a form of horizontal scaling for availability).
- **Latency**: vertical keeps calls in-process; horizontal adds network hops and, for sharded data, scatter-gather queries.
- **Cost model**: vertical is cheap early and expensive late; horizontal has a fixed overhead early and a gentler slope later.
- **Operational burden**: more machines means more to deploy, monitor, patch and debug. Tooling ([Docker](/chapters/docker-containers), [Kubernetes](/chapters/kubernetes-basics), [CI/CD](/chapters/ci-cd-pipelines)) reduces but never removes it.

## Common pitfalls

1. **Scaling out a stateful app without moving state out**: sticky sessions hide the problem until an instance is replaced and every user logs out.
2. **Scaling the app tier and forgetting the database**: ten app servers with 100 connections each is 1,000 DB connections. The database falls over before the app does.
3. **Ignoring the shared bottleneck**: adding servers behind a single lock, a single queue partition or a single hot key does not help.
4. **Premature sharding**: sharding is hard to undo. Exhaust caching, indexing, replicas and a bigger instance first.
5. **Assuming linear scaling**: measure. Coordination, serial sections and shared resources make 2x nodes yield less than 2x capacity.
6. **No headroom for failure**: running every node at 90% means one failure cascades into an overload of the rest.
7. **Equating Node.js with single-core**: you can scale a Node.js service across cores on one box with `cluster` before you need a second box.
8. **Thundering herd after scale-out**: new nodes start with cold caches and can stampede the database (see [cache stampede](/chapters/cache-stampede)).

## Interview questions

**1. What is the difference between horizontal and vertical scaling, and when do you pick each?**
Vertical adds resources to one machine, horizontal adds machines. Pick vertical when the system is not yet large, the simplicity matters, or the component is stateful and hard to split (a relational primary). Pick horizontal for stateless tiers, when you need redundancy, or when you will outgrow the largest machine. Most real systems do both: scale up the database a long way, scale out the app tier.

**2. Why is scaling out a stateless service easy and a database hard?**
Any instance of a stateless service can handle any request, so clones are interchangeable and a load balancer is enough. A database holds the data, so copies diverge unless kept in sync (replication) or each node owns a distinct slice (sharding), which brings lag, rebalancing and cross-node queries.

**3. A service is slow under load. What do you do before adding servers?**
Find the bottleneck: check CPU, memory, I/O, connection counts and queue depths with metrics and traces, find slow queries, and look for contention on shared resources. Often the fix is an index, a cache, a connection pool or removing an N+1 query ([N+1 problem](/chapters/n-plus-one-query-problem)), not more hardware.

**4. How would you scale a relational database?**
Tune and scale up first, add caching, add read replicas for read-heavy loads (accepting replication lag), then partition (shard) by a key chosen for even distribution and for query locality. Mention the cost: cross-shard joins, transactions and resharding.

**5. What does "stateless" mean and how do you achieve it?**
No request-affecting data is stored in the instance. Move sessions to tokens or a shared store, files to object storage, caches to shared caches, and make configuration external. Then instances can be added, killed and replaced at will.

**6. What is Amdahl's law and why does it matter here?**
Speed-up from parallelism is limited by the serial fraction. With a serial fraction s, the maximum speed-up is 1/s. It explains why adding cores or nodes stops helping once locks, a single database or a serial step dominate.

**7. How much spare capacity do you keep and why?**
Enough to survive the loss of a node or zone. For N nodes tolerating one failure, each should run below (N-1)/N of its capacity at peak, and in practice lower to leave room for traffic spikes. See [fault tolerance and failover](/chapters/fault-tolerance-failover).

**8. Can one Node.js server use a 16-core machine?**
Not with a single process. Use the `cluster` module, `worker_threads` for CPU-heavy tasks, or run several processes (or containers) per host behind a local load balancer. See [thread pools and non-blocking I/O](/chapters/thread-pools-non-blocking-io).

## Further reading

- *Designing Data-Intensive Applications*, Martin Kleppmann, chapter 1 (scalability, load parameters) and chapters 5-6 (replication, partitioning).
- *The Twelve-Factor App*: factor VI (processes are stateless) and factor VIII (concurrency via the process model), at 12factor.net.
- Google SRE Book, chapter "Addressing Cascading Failures", for headroom and overload behaviour.
- Related chapters: [load balancing](/chapters/load-balancing), [consistent hashing](/chapters/consistent-hashing), [sharding and partitioning](/chapters/sharding-partitioning), [autoscaling](/chapters/autoscaling).

## Hands-on practice

You will scale a CPU-bound Node service two ways on your machine: more power for one process (not possible beyond one core, so you measure it) and more processes using `node:cluster`. Then you will see what breaks when state lives in process memory. This exercises the chapter's point that horizontal scaling needs stateless instances.

### Setup

- Node.js 24, no dependencies. Create `server.js` and `load.js`.
- Check your core count: `node -e "console.log(require('os').availableParallelism())"`.

### Steps

1. In `server.js`, create an HTTP server with `GET /work` that runs a CPU loop (for example hashing a string 200,000 times with `node:crypto`) and `GET /count` that increments and returns a module-level counter.
2. In `load.js`, fire 200 requests to `/work` with a concurrency of 20 using `fetch` and `Promise.all` in batches. Print total time and requests per second.
3. Run it against a single process. This is your baseline.
4. Wrap the server with `node:cluster` so the primary forks `WORKERS` workers (env var), each listening on the same port. Rerun the load with `WORKERS=2`, `4`, and your core count.
5. Call `/count` ten times against the cluster. Note the numbers you get from different workers.
6. Fix the counter without adding a dependency: have workers send an IPC message to the primary, which owns the count. Rerun and compare. Explain what you would use in a real multi-machine deployment.

### Done when

- [ ] Throughput rises roughly in line with workers up to your core count, then flattens or drops.
- [ ] With in-memory state, `/count` returns inconsistent sequences across calls in the cluster.
- [ ] With the primary owning the counter, it increases by exactly one per call.
- [ ] You wrote down the throughput table for 1, 2, 4 and N workers.

### Stretch

- Compare latency percentiles (p50, p99) at each worker count, not only throughput.
- Kill a worker and let the primary refork it; check that requests keep succeeding.
