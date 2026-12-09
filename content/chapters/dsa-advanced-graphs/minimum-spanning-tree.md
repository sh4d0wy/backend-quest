---
title: Minimum Spanning Tree
slug: minimum-spanning-tree
category: dsa-advanced-graphs
order: 2
must: false
xp: 10
summary: Connect every node of a weighted undirected graph with the cheapest set of edges using Kruskal's or Prim's algorithm.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **spanning tree** connects all V nodes using exactly V - 1 edges and no cycles. A **minimum spanning tree (MST)** is the one with the smallest total edge weight.
- **Kruskal**: sort edges by weight, take each edge if it connects two different components (check with [Union-Find](/chapters/union-find)), stop at V - 1 edges.
- **Prim**: grow one tree from any start node; repeatedly add the cheapest edge leaving the tree (min-heap).
- Both are greedy and both are correct because of the **cut property**: the cheapest edge crossing any split of the nodes into two sets belongs to some MST.
- Time O(E log E) for Kruskal, O(E log V) for Prim with a heap.

## Intuition

You must lay cable to connect every office in a city, and each possible link has a cost. You do not need shortest routes between offices; you need everyone connected for the least total cable. Never build a link between two offices that are already connected (that would be a wasteful cycle). So: consider cheapest links first, build it unless it is redundant.

This differs from [Dijkstra](/chapters/dijkstra-shortest-path): Dijkstra minimizes the distance from *one source* to each node; MST minimizes the *total* weight of the whole network. The cheapest tree is generally not a shortest-path tree.

## How it works

```mermaid
graph LR
  A((A)) -- 1 --- B((B))
  B -- 2 --- C((C))
  A -- 4 --- C
  C -- 3 --- D((D))
  B -- 5 --- D
```

*Figure: weighted undirected graph; the MST is A-B (1), B-C (2), C-D (3), total 6.*

Kruskal on it: sorted edges are 1 (A-B), 2 (B-C), 3 (C-D), 4 (A-C), 5 (B-D).

1. A-B: different components, take it.
2. B-C: take it.
3. C-D: take it. Now 3 edges = V - 1, stop.
(Had we looked at A-C: A and C are already connected through B, so it would be skipped.)

Prim from A: tree {A}; cheapest crossing edge is A-B (1); then B-C (2); then C-D (3). Same result.

| | Kruskal | Prim |
|---|---|---|
| Works on | Edge list | Adjacency list |
| Needs | Sort + Union-Find | Min-heap |
| Time | O(E log E) | O(E log V) |
| Best for | Sparse graphs | Dense graphs, or implicit graphs (complete graph of points) |

## Template

```js
// Kruskal. Uses the UnionFind class from the Union-Find chapter.
function kruskal(n, edges) {            // edges: [u, v, w]
  const uf = new UnionFind(n);
  let total = 0, used = 0;
  for (const [u, v, w] of [...edges].sort((a, b) => a[2] - b[2])) {
    if (uf.union(u, v)) { total += w; if (++used === n - 1) break; }
  }
  return used === n - 1 ? total : -1;   // -1: graph is disconnected
}

// Prim, lazy version, with the MinHeap from the Dijkstra chapter.
function prim(n, adj) {                 // adj[u] = [[v, w], ...]
  const seen = Array(n).fill(false), heap = new MinHeap();
  heap.push([0, 0]);                    // [cost to attach, node]
  let total = 0, count = 0;
  while (heap.size && count < n) {
    const [w, u] = heap.pop();
    if (seen[u]) continue;
    seen[u] = true; total += w; count++;
    for (const [v, wt] of adj[u]) if (!seen[v]) heap.push([wt, v]);
  }
  return count === n ? total : -1;
}
```

For "connect all points with Manhattan-distance cost" the graph is complete, so Prim with an O(V²) array scan (no heap) is the clean choice: O(V²) beats sorting V² edges.

## Complexity

- **Kruskal**: sorting dominates, O(E log E) = O(E log V). Union-Find adds almost-linear work.
- **Prim** with a binary heap: O(E log V). Space O(V + E).
- A tree on V nodes always has exactly V - 1 edges, which is the early-stop condition and the connectivity check.

## Recognizing the pattern

Signals: "connect all", "minimum total cost to link everything", "cheapest network", "minimum cost to supply water/cables", undirected weighted graph, result is a total weight, not a path.

- A path between two specific nodes: Dijkstra, not MST.
- Directed graph with a root (arborescence): a different, harder algorithm, rarely asked.
- Unweighted connectivity: just [DFS/BFS or Union-Find](/chapters/graph-representation-grid-traversal).

## Common pitfalls

- Confusing MST with shortest paths.
- Kruskal without cycle detection (you must skip edges within the same component).
- Not handling a **disconnected** graph: fewer than V - 1 edges means no spanning tree exists.
- Prim without a `seen` check on pop: you will add a node twice and double count cost.
- Sorting with default `.sort()` (string order) instead of a numeric comparator.
- Generating all V² edges for a large point set when Prim's O(V²) scan avoids storing them.

## Interview talking points

- "I need the cheapest way to connect everything: that is an MST."
- Pick one and justify: Kruskal for edge-list inputs, Prim for dense or implicit graphs.
- Mention the cut property as why greedy is safe, in one sentence.
- State that the total is unique even if the MST itself is not, when weights tie.
- Real-world tie-ins: network cabling, clustering (stop Kruskal early at k components), approximating travelling salesman.

## Further reading

- [Union-Find](/chapters/union-find) and [Dijkstra's Shortest Path](/chapters/dijkstra-shortest-path).
- CLRS chapter 23; cp-algorithms "Minimum spanning tree".
