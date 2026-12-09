---
title: Dijkstra's Shortest Path
slug: dijkstra-shortest-path
category: dsa-advanced-graphs
order: 1
must: true
xp: 20
summary: Find shortest paths from one source in a graph with non-negative weights by repeatedly settling the closest node with a min-heap.
readingMinutes: 20
exercises: []
---

## TL;DR

- Dijkstra finds the **minimum-cost path from one source to every node** in a graph whose edge weights are all **non-negative**.
- Greedy idea: keep a min-heap of `(distance, node)`. Pop the closest unsettled node; its distance is now final. Try to **relax** each outgoing edge: if `dist[u] + w < dist[v]`, update `dist[v]` and push.
- It is BFS with a priority queue instead of a plain queue. On unweighted graphs, plain [BFS](/chapters/graph-representation-grid-traversal) is enough.
- Time **O((V + E) log V)** with a binary heap.
- **Negative edges break it.** Use [Bellman-Ford](/chapters/bellman-ford-and-euler-paths) there.
- JavaScript has no built-in heap. Write a small one, or use LeetCode's preloaded `MinPriorityQueue`.

## Intuition

You want the fastest route from home to every town. Start at home (cost 0). Of all towns you can currently reach, the one with the smallest known cost **cannot be improved** by any detour: any other route to it must first pass through some other frontier town that already costs at least as much, and adding a non-negative road cannot make it cheaper. So you lock it in, then see whether going through it gives cheaper routes to its neighbours. Repeat.

That "cannot be improved" argument is exactly why negative edges break the algorithm: a later negative road could undercut a cost you already locked in.

## How it works

```mermaid
graph LR
  A((A)) -- 4 --> B((B))
  A -- 1 --> C((C))
  C -- 2 --> B
  B -- 1 --> D((D))
  C -- 5 --> D
```

*Figure: weighted directed graph; the shortest A to D path is A, C, B, D with cost 4.*

Run from A. Heap holds `(dist, node)`.

| Step | Pop | Relaxations | dist (A,B,C,D) |
|---|---|---|---|
| 0 | | start | 0, inf, inf, inf |
| 1 | (0, A) | B: 4, C: 1 | 0, 4, 1, inf |
| 2 | (1, C) | B: 1+2=3 (better than 4), D: 1+5=6 | 0, 3, 1, 6 |
| 3 | (3, B) | D: 3+1=4 (better than 6) | 0, 3, 1, 4 |
| 4 | (4, D) | none | final |

Stale entries such as `(4, B)` and `(6, D)` remain in the heap. When popped, `d > dist[node]` tells us they are outdated, so we skip them ("lazy deletion").

```mermaid
flowchart TD
  I[dist all inf, dist source 0, push 0 source] --> L{Heap empty?}
  L -- no --> P[Pop d, u]
  P --> S{d greater than dist u?}
  S -- yes --> L
  S -- no --> R[For each edge u to v with weight w]
  R --> U{d + w less than dist v?}
  U -- yes --> PU[dist v = d + w, push]
  U -- no --> R
  PU --> R
  R --> L
  L -- yes --> E[Done]
```

*Figure: Dijkstra's loop with lazy deletion of stale heap entries.*

## Template

```js
class MinHeap {                       // compact binary heap of [priority, value] pairs
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        let l = 2 * i + 1, r = l + 1, m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

// edges: [from, to, weight]; nodes 0..n-1. Returns dist array (Infinity = unreachable).
function dijkstra(n, edges, src) {
  const adj = Array.from({ length: n }, () => []);
  for (const [u, v, w] of edges) adj[u].push([v, w]);
  const dist = Array(n).fill(Infinity);
  dist[src] = 0;
  const heap = new MinHeap();
  heap.push([0, src]);
  while (heap.size) {
    const [d, u] = heap.pop();
    if (d > dist[u]) continue;               // stale entry
    for (const [v, w] of adj[u]) {
      if (d + w < dist[v]) { dist[v] = d + w; heap.push([dist[v], v]); }
    }
  }
  return dist;
}
```

On LeetCode you can replace `MinHeap` with the preloaded `MinPriorityQueue` (`pq.enqueue(node, priority)` / `pq.dequeue()`); in an interview, say you would use a library heap and sketch the interface.

**Grid variants**: nodes are cells, and the "weight" can be a step cost or a rule such as "the cost of a path is the max height along it". Path With Minimum Effort and Swim in Rising Water change only the relaxation formula: `Math.max(d, cellDiff)` instead of `d + w`. The skeleton is unchanged, because taking the max is still monotone (never decreases along a path).

## Complexity

- **Time O((V + E) log V)**: each edge can push at most one heap entry (O(log E) = O(log V)), and each node is expanded once thanks to the stale-entry check.
- **Space O(V + E)**: adjacency list, `dist`, heap.
- Array-scan version (no heap) is O(V²): fine for dense graphs with small V.
- For unweighted graphs, BFS does the same in O(V + E).

## Recognizing the pattern

Signals: "minimum cost / time / distance / effort", weighted edges, "shortest path from X", "time for a signal to reach all nodes" (Network Delay Time: answer is the **max** of all shortest distances, or -1 if any is unreachable).

- Weights all equal or 0/1: BFS (or 0-1 BFS with a deque).
- **Negative** weights or "at most K edges": [Bellman-Ford](/chapters/bellman-ford-and-euler-paths) or BFS with an extra state.
- Connect everything at the least total cost (not source-to-node paths): [Minimum Spanning Tree](/chapters/minimum-spanning-tree). This is a classic confusion.
- Count-all-paths or ordering of dependencies: not Dijkstra.

## Common pitfalls

- Using Dijkstra with **negative weights** (silently wrong answers).
- Missing the **stale-entry check**, which turns it into extra work, or worse, double counting.
- Initializing `dist` to a large magic number that real answers can exceed; use `Infinity`.
- Forgetting unreachable nodes: if any `dist` is `Infinity`, return -1 when asked for "all nodes".
- Heap entries ordered by the wrong field (`[node, dist]` instead of `[dist, node]`).
- Marking nodes visited when **pushed** (as in BFS) instead of when **popped**: in Dijkstra a node's best distance can improve after it was first pushed.
- Treating the graph as undirected when it is directed (or vice versa) while building adjacency.
- Off-by-one for 1-indexed node labels.

## Interview talking points

- "Weighted shortest path with non-negative edges, so Dijkstra." Name the condition.
- Explain the greedy invariant: the closest unsettled node's distance is final because all edges are non-negative.
- Walk through relaxation on a tiny graph, as in the table above.
- Complexity with a heap: O((V + E) log V). Mention O(V²) without a heap and when that is acceptable.
- Mention you need a heap in JavaScript, and what you would do (write one or use the preloaded one).
- To recover the actual path, keep a `prev[v]` array updated on each successful relaxation.
- Real-world tie-in: routing protocols (OSPF), maps, latency-aware routing.
- Follow-ups: A* (Dijkstra with a heuristic), negative edges (Bellman-Ford).

## Further reading

- [Graph Representation & Grid BFS/DFS](/chapters/graph-representation-grid-traversal): unweighted special case.
- [Bellman-Ford & Euler Paths](/chapters/bellman-ford-and-euler-paths) and [Minimum Spanning Tree](/chapters/minimum-spanning-tree).
- CLRS section 24.3; Red Blob Games "Introduction to A*".
