---
title: Union-Find (Disjoint Set)
slug: union-find
category: dsa-graphs
order: 3
must: true
xp: 20
summary: Track which elements share a group and merge groups in near-constant time using path compression and union by rank.
readingMinutes: 18
exercises: []
---

## TL;DR

- **Union-Find** (Disjoint Set Union, DSU) maintains a collection of non-overlapping groups. Two operations: `find(x)` returns the group's representative ("root"), `union(a, b)` merges the two groups.
- Two nodes are connected iff `find(a) === find(b)`.
- Each group is a tree stored in a **parent array**. With **path compression** and **union by rank/size**, each operation is effectively O(1) (amortized O(α(n)), where α is the inverse Ackermann function, below 5 for any real input).
- Superpower: **detect a cycle while adding edges**. If `union(a, b)` finds both already in the same group, that edge closes a cycle.
- Also: count components (start with n, subtract one per successful union), and it powers [Kruskal's MST](/chapters/minimum-spanning-tree).

## Intuition

Imagine each person starts in their own friend group, with one "captain". To ask whether Ana and Raj are in the same group, ask each for their captain by following "who is your captain?" chains upward; same captain means same group. To merge two groups, make one captain report to the other.

Chains can get long, so we apply two fixes:

- **Path compression**: while walking up to the captain, point everyone you pass directly at the captain. Future lookups are one hop.
- **Union by size/rank**: attach the smaller tree under the bigger one, so trees stay shallow.

## How it works

```mermaid
graph TD
  A1((1)) --> R1((0))
  A2((2)) --> R1
  B1((4)) --> R2((3))
```

*Figure: two groups, rooted at 0 (members 0,1,2) and 3 (members 3,4); each arrow points to the parent.*

Worked example with 5 nodes (`parent = [0,1,2,3,4]`, `size` all 1) and edges `(0,1)`, `(1,2)`, `(3,4)`, `(2,0)`:

1. `union(0,1)`: roots 0 and 1 differ, merge: `parent[1]=0`, size[0]=2. Components: 4.
2. `union(1,2)`: `find(1)`=0, `find(2)`=2, merge 2 under 0. Components: 3.
3. `union(3,4)`: `parent[4]=3`. Components: 2.
4. `union(2,0)`: `find(2)`=0, `find(0)`=0, same root, so this edge **closes a cycle** (returns false).

```mermaid
flowchart TD
  A[union a, b] --> B[ra = find a, rb = find b]
  B --> C{ra equals rb?}
  C -- yes --> D[Already connected: return false, cycle]
  C -- no --> E[Attach smaller tree under larger]
  E --> F[Update size, components minus 1]
  F --> G[Return true]
```

*Figure: the union operation and where cycle detection comes from.*

## Template

```js
class UnionFind {
  constructor(n) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.size = Array(n).fill(1);
    this.count = n; // number of components
  }
  find(x) {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]]; // path halving (iterative compression)
      x = this.parent[x];
    }
    return x;
  }
  union(a, b) {
    let ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;                    // same group: edge would form a cycle
    if (this.size[ra] < this.size[rb]) [ra, rb] = [rb, ra];
    this.parent[rb] = ra;                           // smaller under larger
    this.size[ra] += this.size[rb];
    this.count--;
    return true;
  }
  connected(a, b) { return this.find(a) === this.find(b); }
}

// Redundant Connection style: first edge whose endpoints are already connected
function findRedundant(edges) {
  const uf = new UnionFind(edges.length + 1); // nodes labelled 1..n
  for (const [a, b] of edges) if (!uf.union(a, b)) return [a, b];
  return [];
}
```

Graph Valid Tree check: a graph on `n` nodes is a tree iff it has exactly `n - 1` edges and no union returns false (or equivalently, ends with one component).

## Complexity

- **Time**: `find` and `union` are amortized O(α(n)), practically constant. Processing E edges costs O(E · α(n)).
- **Space**: O(n) for `parent` and `size`.
- Without either optimization a find can degrade to O(n); with just one it is O(log n).
- Limitation: DSU supports merging and querying but **not splitting** groups or removing edges (without more advanced variants).

## Recognizing the pattern

Signals: "connected components", "are these two in the same group?", "merge accounts/sets", "edges are added one at a time", "does this edge create a cycle", "is this a valid tree", "provinces/friend circles".

- Static graph, just count components: DFS/BFS works equally well; DSU shines when edges **arrive incrementally** or you need repeated connectivity queries.
- Look-alikes: **directed** cycle detection uses [topological sort](/chapters/topological-sort) or DFS colouring, since DSU treats edges as undirected. Shortest paths need [Dijkstra](/chapters/dijkstra-shortest-path) or BFS, since DSU only knows *whether* connected, not *how far*.

## Common pitfalls

- Comparing `parent[a] === parent[b]` instead of `find(a) === find(b)`: parents are not roots until compressed.
- Linking `a` to `b` directly instead of their **roots**.
- Off-by-one with 1-indexed nodes: allocate `n + 1`.
- Forgetting to decrement the component count only on a *successful* union.
- Using DSU on a **directed** graph for cycle detection: wrong.
- Recursive `find` on a chain of 100k nodes can overflow the stack; use the iterative form above.
- Reading `size[x]` for a non-root `x`; sizes are only meaningful at roots.

## Interview talking points

- Describe it as "a forest of trees stored in an array; the root identifies the group."
- Name both optimizations and why each helps (flatten future lookups; keep trees shallow).
- Say "amortized nearly constant, formally inverse-Ackermann".
- Compare with DFS: same O(V + E) overall for a static graph, but DSU handles **online** edge insertion and gives cycle detection for free.
- Mention the limitation: no deletions.
- Tie-ins: Kruskal's algorithm, grouping duplicate accounts, network connectivity, image segmentation.

## Further reading

- [Minimum Spanning Tree](/chapters/minimum-spanning-tree): Kruskal uses this structure directly.
- [Graph Representation & Grid BFS/DFS](/chapters/graph-representation-grid-traversal): the traversal alternative.
- CP-Algorithms "Disjoint Set Union"; CLRS chapter 21.
