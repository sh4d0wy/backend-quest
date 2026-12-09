---
title: Topological Sort
slug: topological-sort
category: dsa-graphs
order: 2
must: true
xp: 20
summary: Order the nodes of a directed acyclic graph so every edge points forward, and detect cycles in dependency graphs.
readingMinutes: 18
exercises: []
---

## TL;DR

- A **topological order** lists the nodes of a directed graph so that for every edge `a -> b`, `a` comes before `b`. It exists **if and only if the graph has no cycle** (it is a DAG).
- Use it for anything shaped like "X must happen before Y": course prerequisites, build systems, task schedulers, package installs.
- **Kahn's algorithm (BFS)**: count each node's in-degree, start with the zero-in-degree nodes, repeatedly remove one and decrement its neighbours. If you output fewer than V nodes, there is a cycle.
- **DFS version**: do DFS, push a node *after* all its descendants finish, then reverse. Detect cycles with a three-state mark (unvisited / in progress / done).
- Both run in O(V + E).

## Intuition

You are getting dressed: socks before shoes, shirt before jacket. Draw an arrow for every "before" rule. A valid order is one you can follow without breaking any arrow. If the rules say "shoes before socks" *and* "socks before shoes", no order exists: that is a cycle.

Kahn's idea: a node with **no remaining prerequisites** can safely go first. Take it, cross it off (which frees its dependants), and repeat. If at some point everything left still has a prerequisite, the leftovers form a cycle.

## How it works

```mermaid
graph LR
  A[Math 101] --> B[Math 201]
  A --> C[Physics]
  B --> D[Machine Learning]
  C --> D
```

*Figure: a prerequisite DAG; valid orders include A, B, C, D and A, C, B, D.*

Kahn's algorithm on it:

1. In-degrees: A=0, B=1, C=1, D=2.
2. Queue = [A]. Pop A, output it. Decrement B and C to 0, enqueue both.
3. Pop B, output; D becomes 1. Pop C, output; D becomes 0, enqueue.
4. Pop D, output. Output = A, B, C, D (4 = V, so no cycle).

If we added an edge `D -> A`, A would start with in-degree 1, the queue would start empty, and we would output 0 of 4 nodes: cycle detected.

```mermaid
flowchart TD
  S[Compute in-degree of every node] --> Q[Queue all nodes with in-degree 0]
  Q --> L{Queue empty?}
  L -- no --> P[Pop node, append to order]
  P --> N[For each neighbour: in-degree minus 1]
  N --> Z[If it hits 0, enqueue it]
  Z --> L
  L -- yes --> C{order length equals V?}
  C -- yes --> OK[Valid order]
  C -- no --> BAD[Cycle: no valid order]
```

*Figure: Kahn's algorithm, with the final length check that detects cycles.*

## Template

```js
// Kahn's algorithm. Returns an order, or [] if there is a cycle.
// edges: [from, to] meaning "from must come before to"
function topoSort(n, edges) {
  const adj = Array.from({ length: n }, () => []);
  const indeg = Array(n).fill(0);
  for (const [a, b] of edges) { adj[a].push(b); indeg[b]++; }

  const queue = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) queue.push(i);

  const order = [];
  for (let head = 0; head < queue.length; head++) { // index pointer = O(1) dequeue
    const u = queue[head];
    order.push(u);
    for (const v of adj[u]) if (--indeg[v] === 0) queue.push(v);
  }
  return order.length === n ? order : [];
}

// DFS version with cycle detection. state: 0 = new, 1 = on current path, 2 = finished
function topoSortDFS(n, edges) {
  const adj = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) adj[a].push(b);
  const state = Array(n).fill(0), out = [];
  let cyclic = false;
  const dfs = (u) => {
    if (state[u] === 1) { cyclic = true; return; } // back edge to our own path
    if (state[u] === 2) return;
    state[u] = 1;
    for (const v of adj[u]) dfs(v);
    state[u] = 2;
    out.push(u);                                   // post-order
  };
  for (let i = 0; i < n && !cyclic; i++) dfs(i);
  return cyclic ? [] : out.reverse();
}
```

Which direction is the edge? In "take course `a` first to take `b`" the prerequisite pair is often given as `[b, a]`. Read the statement and flip if needed.

## Complexity

- **Time O(V + E)**: each node is queued once, each edge decremented once.
- **Space O(V + E)** for the adjacency list, in-degrees and queue.
- Topological orders are usually **not unique**. If a problem asks for "the" order, there is typically a tie-break rule, or any valid order is accepted.

## Recognizing the pattern

Signals: "prerequisites", "dependencies", "must come before", "ordering of tasks", "can all be finished?", "build order", "derive an order from comparisons" (Alien Dictionary: adjacent words give letter-order edges).

- "Can we finish everything?" is just cycle detection: did Kahn output all V nodes?
- "Find all nodes not on or leading into a cycle" (Find Eventual Safe States): run Kahn on the **reversed** graph; nodes that get output are safe.
- Look-alikes: **undirected** cycle detection is [Union-Find](/chapters/union-find) or DFS with a parent check; shortest path with weights is [Dijkstra](/chapters/dijkstra-shortest-path). Topological sort needs *directed* edges.

## Common pitfalls

- Forgetting the **cycle check**: returning a short order as if it were valid.
- **Edge direction flipped** (prerequisite pairs).
- Nodes with no edges at all: they still must appear in the output (in-degree 0 covers them if you size arrays by `n`, not by edges seen).
- DFS cycle detection using only a plain `visited` set: a node reached twice via different paths is fine (diamond shape); only reaching a node **on the current path** is a cycle. You need the in-progress state.
- Using `queue.shift()` in a hot loop: O(n) each. Use an index pointer.
- Alien Dictionary edge case: a longer word before its own prefix (`"abc"` before `"ab"`) is invalid and means no order.

## Interview talking points

- Open with: "This is a dependency graph; a valid order exists iff it is acyclic, so I'll use topological sort."
- Explain Kahn's in one sentence: "repeatedly take nodes with no unmet prerequisites."
- Mention both approaches; pick Kahn for the built-in cycle check and no recursion-depth worries, DFS when you already think in post-order.
- Say the bound: O(V + E) time and space.
- Say how you detect the cycle (output size < V), and that multiple valid orders may exist.
- Real-world tie-in: package managers, `make`, CI pipelines, Airflow DAGs, spreadsheet recalculation.

## Further reading

- [Graph Representation & Grid BFS/DFS](/chapters/graph-representation-grid-traversal) for the traversal basics used here.
- [Union-Find](/chapters/union-find) for undirected cycle detection.
- Kahn (1962), "Topological sorting of large networks"; CLRS section 22.4.
