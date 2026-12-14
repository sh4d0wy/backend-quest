---
title: Thread Pools & Non-Blocking I/O
slug: thread-pools-non-blocking-io
category: performance-reliability
order: 6
must: true
xp: 20
summary: How servers handle thousands of concurrent requests, from thread-per-request to event loops, and how Node.js combines a single JS thread with a hidden thread pool.
readingMinutes: 20
exercises: []
---

## TL;DR

- A server must wait on slow things (network, disk, databases) while serving many clients. There are two classic answers: **blocking I/O with many threads** (thread-per-request, usually via a **thread pool**) and **non-blocking I/O with an event loop** (few threads, many connections).
- Threads are simple to reason about but cost memory (about 1 MB stack by default on 64-bit Linux JVMs), context switches and scheduling, and a **bounded pool** is your concurrency limit and back-pressure point.
- Event loops multiplex thousands of sockets on one thread using OS readiness APIs (`epoll` on Linux, `kqueue` on BSD/macOS, IOCP on Windows). They excel at **I/O-bound** work and fail badly when any callback **blocks or computes for long**.
- **Node.js** runs your JavaScript on a single thread with an event loop (libuv). Network I/O is non-blocking at the OS level; file system, DNS lookup (`getaddrinfo`), some crypto and zlib run on libuv's **thread pool** (default size 4, `UV_THREADPOOL_SIZE`). CPU-heavy JS needs **worker threads**, child processes or the `cluster` module.
- Sizing: for CPU-bound work, pool size is about the number of cores. For blocking-I/O work, use `cores x (1 + wait/compute)`, and verify with [Little's Law](/chapters/timeouts-retries-circuit-breakers) and load tests.

## The core problem: waiting is expensive

A request that needs 5 ms of CPU and 95 ms waiting on a database spends 95% of its life idle. How the server spends that idle time defines its scalability.

### Model 1: thread (or process) per request

Each connection gets an OS thread that blocks on `read()`. Simple sequential code, natural stack traces, easy use of blocking libraries. Problems:

- **Memory**: every thread has a stack (commonly 512 KB to 1 MB reserved) plus kernel structures; 10,000 threads means gigabytes.
- **Context switching**: the kernel saves/restores registers and thrashes CPU caches as thousands of threads become runnable.
- **Unbounded threads is an outage**: under a slow dependency, threads pile up until memory or the scheduler collapses (the C10K problem, the motivation for event-driven servers like nginx).

The standard mitigation is a **thread pool**: a fixed number of worker threads pulling tasks from a queue.

```mermaid
flowchart LR
    C1[Client 1] --> A[Acceptor]
    C2[Client 2] --> A
    C3[Client N] --> A
    A --> Q[(Bounded task queue)]
    Q --> T1[Worker thread 1]
    Q --> T2[Worker thread 2]
    Q --> T3[Worker thread K]
    T1 --> DB[(Database / blocking calls)]
    T2 --> DB
    T3 --> DB
    Q -. full .-> R[Reject: 503 / caller-runs]
```
*Figure: a thread pool. K workers run at most K tasks at once; the queue absorbs bursts and, when full, forces a rejection policy.*

### Model 2: event loop with non-blocking I/O

One thread registers interest in many sockets with the OS (`epoll_wait` returns the ones that are ready), runs the handler for each ready event, and never blocks on I/O: an operation that would wait registers a callback (or promise continuation) and returns immediately.

```mermaid
flowchart TD
    subgraph "Single JS thread"
        EL[Event loop] --> CB[Run ready callbacks / promise continuations]
        CB --> EL
    end
    OS["OS readiness API: epoll / kqueue / IOCP"] -- ready events --> EL
    EL -- register interest --> OS
    CB -- fs, dns, crypto, zlib --> TP["libuv thread pool (4 threads default)"]
    TP -- completion --> EL
    NET[(Sockets: HTTP, DB, Redis)] <--> OS
```
*Figure: Node.js architecture. Sockets are multiplexed by the OS; blocking-only operations are pushed to the libuv thread pool, and completions return to the single JS thread.*

Rule: **the event loop thread must never wait**. One handler doing 200 ms of CPU stalls every other connection for 200 ms.

### Blocking vs non-blocking, sync vs async

Two separate axes, often confused:

- **Blocking / non-blocking**: does the call park the calling thread until done, or return immediately (e.g. `EAGAIN`)?
- **Synchronous / asynchronous**: does the caller wait for the result inline, or get notified later (callback, future, event)?

Linux `epoll` gives non-blocking *readiness* notification (tell me when I can read without blocking); you still do the `read` yourself. `io_uring` and Windows IOCP provide true *completion*-based async I/O. libuv hides these differences.

## Node.js in detail

### One thread for JavaScript

Your code runs on one thread. Concurrency comes from interleaving callbacks, not parallel execution. That removes data races on JS objects (no locks) but means:

- Throughput scales with how little **synchronous time per request** you spend.
- A synchronous 50 ms handler caps a process at about 20 req/s regardless of connection count.

### The event loop phases

libuv cycles through phases: **timers** (`setTimeout`/`setInterval` callbacks that are due), **pending callbacks**, **poll** (retrieve new I/O events and run their callbacks, blocking here if nothing else is scheduled), **check** (`setImmediate`), and **close callbacks**. Between callbacks, Node drains the **`process.nextTick` queue** and then the **promise microtask queue**. Over-eager recursion with `nextTick` or promises can **starve** I/O because microtasks run to completion before the loop proceeds.

```js
// Blocks the loop: every other request waits
app.get('/hash', (req, res) => {
  const h = crypto.pbkdf2Sync(req.query.pw, salt, 600_000, 64, 'sha512'); // ~hundreds of ms
  res.send(h.toString('hex'));
});

// Better: async version runs on the libuv thread pool, loop stays free
app.get('/hash', (req, res) => {
  crypto.pbkdf2(req.query.pw, salt, 600_000, 64, 'sha512', (err, h) => res.send(h.toString('hex')));
});
```

### What uses the libuv thread pool

Not network sockets. The pool (default 4 threads, up to 1024 via `UV_THREADPOOL_SIZE`, which must be set before the pool is first used) services:

- Most `fs.*` async calls (file reads/writes).
- `dns.lookup` (used by default for `http` and `net` hostname resolution, via `getaddrinfo`); `dns.resolve*` uses c-ares and the network instead.
- CPU-ish native work: `crypto.pbkdf2`, `scrypt`, `randomBytes`, async `zlib`, and so on.

Consequence: four slow `fs` or `pbkdf2` operations occupy the whole pool, and unrelated work such as DNS lookups queues behind them, causing mysterious latency. Increase `UV_THREADPOOL_SIZE` for heavy fs/crypto workloads, but remember it is a shared pool for the whole process.

### CPU-bound work: worker threads, processes, cluster

| Tool | Isolation | Use for |
|------|-----------|---------|
| **`worker_threads`** | Separate V8 isolate and event loop in the same process; messages copied (or `SharedArrayBuffer`/transfer) | CPU-heavy tasks: image resize, parsing big payloads, hashing, compression |
| **`child_process`** | Separate OS process | Running other programs, stronger isolation |
| **`cluster`** (or PM2, containers) | N processes sharing a listening port | Using all cores for the HTTP server itself; each process has its own memory and event loop |

A worker pool for CPU tasks (a library like `piscina`, or your own) is exactly the thread-pool pattern, applied to the one place Node needs it.

```js
// main.js - offload CPU work to a bounded pool of workers (sketch)
const { Worker } = require('node:worker_threads');

class WorkerPool {
  constructor(file, size) {
    this.idle = []; this.queue = [];
    for (let i = 0; i < size; i++) this.idle.push(new Worker(file));
  }
  run(data) {
    return new Promise((resolve, reject) => {
      this.queue.push({ data, resolve, reject });
      this.#next();
    });
  }
  #next() {
    if (!this.idle.length || !this.queue.length) return;
    const w = this.idle.pop(), { data, resolve, reject } = this.queue.shift();
    const done = (fn) => (v) => {
      w.off('message', onMsg); w.off('error', onErr);
      this.idle.push(w); fn(v); this.#next();
    };
    const onMsg = done(resolve), onErr = done(reject);
    w.once('message', onMsg); w.once('error', onErr);
    w.postMessage(data);
  }
}
// const pool = new WorkerPool('./resize-worker.js', require('node:os').availableParallelism());
```

A worker that emits `error` may have exited; a production pool must replace it. This sketch omits that, so prefer `piscina` in real code.

### Detecting a blocked event loop

Measure **event loop delay** with `perf_hooks.monitorEventLoopDelay()` and alert on its p99. Common culprits: `JSON.parse` of multi-megabyte bodies, catastrophic regex backtracking (ReDoS), `*Sync` fs and crypto calls, large synchronous loops, and logging huge objects.

```js
const { monitorEventLoopDelay } = require('node:perf_hooks');
const h = monitorEventLoopDelay({ resolution: 20 }); h.enable();
setInterval(() => { console.log('loop delay p99 ms', h.percentile(99) / 1e6); h.reset(); }, 5000).unref();
```

## Sizing thread pools

For a pool of workers doing a mix of compute and waiting:

```
optimal threads ~= cores x target utilisation x (1 + wait time / compute time)
```

- **CPU-bound** (wait ~ 0): about the number of cores (maybe +1). More threads only add context switching.
- **I/O-bound with blocking calls**: if each task computes 5 ms and waits 95 ms on a DB, `wait/compute = 19`, so a 4-core box can keep about 80 threads busy.
- Cross-check with **Little's Law**: `threads needed = throughput x latency`. 500 req/s at 100 ms needs about 50 concurrent.
- Also bound by **downstream capacity**: if the database allows 100 connections total shared by 20 app instances, each instance's pool should not exceed about 5 (see [Connection Pooling](/chapters/connection-pooling)). A pool larger than its downstream is just a longer queue.

### Queue and rejection policy

The queue is where overload shows up. Choices:

- **Bounded queue + reject** (return 503 early; see [Load Shedding](/chapters/load-shedding)). The healthy default: latency stays bounded and callers get a clear signal ([Backpressure](/chapters/backpressure)).
- **Unbounded queue**: hides overload as memory growth and minutes of latency, then OOM. Avoid.
- **Caller-runs**: the submitting thread executes the task itself, slowing producers naturally.
- Separate pools per dependency to prevent one slow service starving others ([Bulkhead Pattern](/chapters/bulkhead-pattern)).

Common deadlock: tasks in a pool that **wait for other tasks in the same pool**. If all threads hold a waiting parent, nothing can run the children. Use separate pools or non-blocking composition.

## Comparing the models

| | Thread per request (pool) | Event loop (Node, nginx) | Hybrid / green threads |
|--|--------------------------|--------------------------|------------------------|
| Concurrency limit | Number of threads (hundreds to low thousands) | Connections (tens of thousands) | Very high (Go goroutines, Java 21 virtual threads, Erlang processes) |
| Code style | Sequential, blocking | Callbacks / `async`/`await` | Sequential code, runtime parks cheaply |
| CPU-bound work | Parallel across cores | Blocks the loop; needs workers | Parallel across cores |
| Memory per connection | High | Low | Low (KB-sized stacks) |
| Main risk | Pool exhaustion, context switching | Blocking the loop | Pinning, scheduler fairness, unbounded goroutines |
| Shared-state bugs | Races, locks | Rare in JS, but async interleaving (check-then-act across `await`) | Races, channels or locks |

Virtual threads (Java 21) and goroutines (Go) give thread-like code on top of non-blocking I/O: the runtime multiplexes many cheap tasks onto few OS threads, getting scalability without callback style.

## Real-world examples

- **nginx** and **HAProxy** use event-driven workers (roughly one per core), serving tens of thousands of connections each; Apache's classic prefork/worker MPMs used processes and threads.
- **Tomcat** historically used a bounded thread pool per connector (`maxThreads`, default 200) with an accept queue; Netty and Spring WebFlux use event loops; Java 21 virtual threads simplify the blocking style.
- **Node.js at LinkedIn and Netflix** adopted the model for I/O-heavy API layers (such as mobile backends), and their engineering posts describe event-loop-blocking incidents from big JSON or regex.
- **Go's net/http** starts a goroutine per connection, backed by an internal netpoller using epoll.
- **Databases** like Postgres use a process per connection, which is why [pooling](/chapters/connection-pooling) (PgBouncer) is essential at scale.

## Trade-offs

| Choice | Pros | Cons |
|--------|------|------|
| Larger thread pool | Hides more I/O wait | Memory, context switches, more load on downstream |
| Smaller pool + bounded queue | Predictable, protects downstream | Rejects or queues sooner under bursts |
| Event loop | Efficient memory, scales connections | Any blocking call hurts everyone, CPU parallelism needs extra machinery |
| Worker threads | True CPU parallelism in Node | Message-copy overhead, no shared JS objects, complexity |
| Multiple Node processes (cluster/containers) | Uses all cores, process-level fault isolation | Memory duplication, no shared in-process cache, need external state |

## Common pitfalls

- **Sync APIs in request paths**: `fs.readFileSync`, `crypto.pbkdf2Sync`, `execSync`, big `JSON.stringify`.
- **Assuming Node is single-threaded entirely**: ignoring the libuv pool, then hitting a 4-thread bottleneck on fs/crypto/DNS.
- **Unbounded `Promise.all`** over thousands of items, flooding a database or the network. Limit concurrency (a pool, `p-limit`).
- **Unbounded queues** and thread counts, turning overload into an out-of-memory crash.
- **Pool larger than the database connection limit**, causing contention and timeouts.
- **Thread pool deadlock** from tasks waiting on the same pool.
- **Treating `async` as parallel**: `await` frees the loop but does not run CPU work in parallel; an `async function` doing a hot loop still blocks.
- **Mixing blocking calls inside event-loop threads** in JVM reactive stacks (Netty, WebFlux), which stalls every connection on that loop.
- **Context-switch overhead ignored**: raising threads from 200 to 2000 often lowers throughput.
- **Not monitoring** event loop delay, pool queue depth, and active threads.

## Interview questions

### Q: How can Node.js handle thousands of concurrent connections on one thread?

Connections are multiplexed by the OS readiness API (`epoll`/`kqueue`/IOCP) through libuv. The JS thread never waits on I/O: it registers interest, returns to the loop, and runs a callback when data is ready. Per-connection cost is a small object, not a thread stack. It works because the work per request is mostly waiting; CPU-heavy requests break the model.

### Q: Is Node.js single-threaded?

Your JavaScript runs on one thread, but the process has more: libuv's thread pool (4 by default) for fs, DNS lookup, crypto and zlib, V8 helper threads (GC, compilation), and any `worker_threads` you create. "Single-threaded" describes the JS execution model only.

### Q: What blocks the event loop and how do you fix it?

Long synchronous work: sync fs/crypto calls, huge `JSON.parse`, regex backtracking, tight CPU loops. Fixes: use async APIs, chunk work and yield (`setImmediate`), offload to worker threads or a separate service, or fix the algorithm. Detect with event loop delay metrics.

### Q: Thread-per-request vs event loop: when would you choose each?

Event loop for high connection counts with I/O-bound work (proxies, API gateways, websockets, BFF). Threads (or virtual threads/goroutines) for CPU-heavy or mixed workloads, or ecosystems built on blocking libraries. Many systems combine: an event-loop front with worker pools for heavy tasks.

### Q: How do you size a thread pool?

CPU-bound: about the core count. I/O-bound: `cores x (1 + wait/compute)`, validated by Little's Law (`concurrency = throughput x latency`) and capped by downstream limits like DB connections. Then load test and adjust, watching queue depth and latency.

### Q: What happens when the pool and its queue are full?

Apply a rejection policy: reject fast (503, preferred), caller-runs, drop oldest, or block the submitter. Unbounded queues avoid rejections but trade them for unbounded latency and memory. Rejection is a feature: it signals backpressure.

### Q: Explain `process.nextTick` vs `setImmediate` vs `setTimeout(fn, 0)`.

`nextTick` callbacks run right after the current operation, before promise microtasks and before the loop continues, so recursion can starve I/O. Promise continuations are microtasks run next. `setImmediate` runs in the check phase after poll. `setTimeout(0)` runs in the timers phase after at least 1 ms. From the main module the order of the last two is nondeterministic; inside an I/O callback `setImmediate` always fires first.

### Q: Why does a request using `fs.readFile` sometimes slow down DNS lookups?

Both use the shared libuv thread pool. If its 4 threads are busy with file or crypto work, `dns.lookup` waits in the queue. Raise `UV_THREADPOOL_SIZE`, reduce pool use, or cache DNS results.

### Q: How do you use all cores with Node?

Run one process per core (cluster, PM2, or container replicas behind a load balancer, see [Load Balancing](/chapters/load-balancing)), and use worker threads for CPU-heavy tasks inside a process. State must then live outside the process (Redis, DB).

## Further reading

- Node.js docs: "The Node.js Event Loop, Timers, and process.nextTick()", `worker_threads`, `perf_hooks`.
- libuv design overview (docs.libuv.org), "Thread pool work scheduling".
- Dan Kegel, "The C10K problem".
- Brian Goetz et al., *Java Concurrency in Practice*, chapter 8 (sizing thread pools).
- JEP 444, Virtual Threads (Java 21).
- Martin Kleppmann, *Designing Data-Intensive Applications* (scalability and load).

## Hands-on practice

Demonstrate in Node.js how a blocked event loop, an exhausted libuv thread pool, and offloaded CPU work each affect latency, and size the pool with evidence. This is the chapter's core idea: know which work runs on the loop, which on the pool, and what happens when each saturates.

### Setup

```bash
mkdir loop-lab && cd loop-lab && npm init -y
node --version   # 24.x
```

Use `node:http`, `node:crypto`, `node:worker_threads`, `node:perf_hooks` and `npx autocannon`.

### Steps

1. Write `server.js` with `GET /ping` (instant) and `GET /sync` that runs a synchronous CPU loop for 200 ms. Log event-loop delay with `monitorEventLoopDelay`.
2. Run `npx autocannon -c 20 -d 10 http://localhost:3000/sync` while a second terminal does `curl -w '%{time_total}\n' localhost:3000/ping` repeatedly. Record the `/ping` latency.
3. Add `GET /hash` using the async `crypto.pbkdf2` (runs on the libuv pool). Fire 16 concurrent requests with the default `UV_THREADPOOL_SIZE=4` and note the total time (they run in waves of four).
4. Rerun with `UV_THREADPOOL_SIZE=8` and then `16` and compare, also noting your CPU core count (`os.availableParallelism()`).
5. Add `GET /cpu` that offloads the 200 ms loop to a `Worker` (or a small pool of them) and returns the result.
6. Repeat step 2 against `/cpu` and compare `/ping` latency and throughput with the `/sync` version.
7. Add `GET /io` using `await fetch` to a local slow server (100 ms) and show 500 concurrent requests finish in roughly 100 ms each without any threads.

### Done when

- [ ] `/ping` latency rises to hundreds of ms during `/sync` load and stays near 1 ms during `/cpu` load.
- [ ] The 16 hash requests visibly complete in waves of the pool size, and raising the pool size changes total time as predicted.
- [ ] Throughput stops improving once the pool size exceeds your core count.
- [ ] You can explain why 500 concurrent `/io` requests need no extra threads.

### Stretch

- Replace per-request `new Worker` with a fixed worker pool and measure the difference.
- Use `node --cpu-prof` to confirm where the time goes.
