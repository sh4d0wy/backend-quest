---
title: Graph Representation & Grid BFS/DFS
slug: graph-representation-grid-traversal
category: dsa-graphs
order: 1
must: true
xp: 20
summary: Model nodes and edges as adjacency lists or a grid, then walk them with BFS or DFS while tracking visited nodes.
readingMinutes: 22
exercises: []
---

## TL;DR

- A **graph** is nodes (vertices) plus edges. Edges can be directed or undirected, weighted or not. A grid is just a graph where each cell is a node and its 4 (or 8) neighbours are the edges.
- Store a graph as an **adjacency list** (`Map` or array of arrays): space O(V + E), and "who are my neighbours?" is instant. An adjacency matrix costs O(V²) and is only worth it for dense graphs.
- **DFS** (stack or recursion) explores deep first: great for "count regions", "can I reach X", "copy this structure". **BFS** (queue) explores level by level: the first time it reaches a node is the **shortest path in an unweighted graph**.
- Always keep a **visited** set, and mark nodes visited *when you enqueue/push them*, not when you pop them, or you will process the same node many times.
- A graph can be **disconnected**: loop over every node and start a traversal from each unvisited one. Each start is one connected component ("island").

## Intuition

Think of a social network. People are nodes, friendships are edges. Questions you ask of it are graph questions: is Ana connected to Raj through friends? How many separate friend groups exist? What is the fewest introductions to reach Raj?

Most interview graph problems do not hand you a graph. They hand you something that *is* one:

- a **grid** of `0`/`1` (islands, mazes, rotting oranges): cells are nodes, adjacent cells are edges;
- a list of **edges** `[[0,1],[1,2]]`: you build the graph yourself;
- **words** where two words are linked if they differ by one letter (Word Ladder): the graph is implicit and you generate neighbours on the fly.

Spotting "this is a graph" is half the problem. The other half is choosing BFS or DFS.

## Representing a graph

```mermaid
graph LR
  0((0)) --- 1((1))
  0 --- 2((2))
  1 --- 3((3))
  2 --- 3
  4((4)) --- 5((5))
```

*Figure: an undirected graph with two connected components, {0,1,2,3} and {4,5}.*

Adjacency list for that graph:

```js
const edges = [[0,1],[0,2],[1,3],[2,3],[4,5]];
const n = 6;
const adj = Array.from({ length: n }, () => []);
for (const [a, b] of edges) {
  adj[a].push(b);
  adj[b].push(a); // drop this line for a directed graph
}
// adj = [[1,2],[0,3],[0,3],[1,2],[5],[4]]
```

| Representation | Space | Neighbours of v | Is edge (a,b)? | Use when |
|---|---|---|---|---|
| Adjacency list | O(V + E) | O(deg v) | O(deg a) | Almost always |
| Adjacency matrix | O(V²) | O(V) | O(1) | Dense graph, tiny V |
| Edge list | O(E) | O(E) | O(E) | Union-Find, Kruskal, Bellman-Ford |

For a **grid** you need no structure at all: the neighbours of `(r, c)` are `(r±1, c)` and `(r, c±1)`, filtered by bounds.

## BFS vs DFS

| | DFS | BFS |
|---|---|---|
| Data structure | Recursion / stack | Queue |
| Order | Go deep, backtrack | Level by level |
| Finds shortest path (unweighted)? | No | **Yes** |
| Typical use | Components, flood fill, cloning, cycle checks | Shortest steps, multi-source spread, level counts |
| Memory | O(depth) | O(width of the widest level) |

```mermaid
flowchart TD
  A[Start node] --> B[Push on queue or stack, mark visited]
  B --> C{Container empty?}
  C -- yes --> Z[Done]
  C -- no --> D[Take next node]
  D --> E[For each neighbour not visited]
  E --> F[Mark visited, push]
  F --> C
```

*Figure: the shared skeleton of BFS and DFS; only the container (queue vs stack) differs.*

### Worked example: counting islands

Grid:

```
1 1 0
0 1 0
0 0 1
```

Scan cells left to right. At `(0,0)` we see an unvisited `1`: that is island #1, so run DFS and "sink" every connected `1` (set it to `0`, which doubles as the visited mark). That flips `(0,0)`, `(0,1)`, `(1,1)`. Continue scanning; `(2,2)` is an unvisited `1`: island #2. Answer: 2. The outer double loop handles the disconnected-graph case; each inner DFS consumes one component.

### Worked example: shortest path with BFS

Rotting Oranges is a **multi-source BFS**: put *all* rotten oranges in the queue at minute 0, then process the queue one full level at a time; each level is one minute. Because BFS expands outward uniformly, the minute at which a fresh orange is reached is the minimum possible.

## Template

```js
// Grid DFS: count connected regions of 1s (mutates grid; copy if you must keep it)
function numIslands(grid) {
  const R = grid.length, C = grid[0].length;
  let count = 0;
  const dfs = (r, c) => {
    if (r < 0 || c < 0 || r >= R || c >= C || grid[r][c] !== '1') return;
    grid[r][c] = '0'; // mark visited
    dfs(r + 1, c); dfs(r - 1, c); dfs(r, c + 1); dfs(r, c - 1);
  };
  for (let r = 0; r < R; r++)
    for (let c = 0; c < C; c++)
      if (grid[r][c] === '1') { count++; dfs(r, c); }
  return count;
}

// Grid BFS: shortest steps from (sr, sc) to the bottom-right cell, 0 = open, 1 = wall
function shortestPath(grid, sr, sc) {
  const R = grid.length, C = grid[0].length;
  const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
  const seen = Array.from({ length: R }, () => Array(C).fill(false));
  let queue = [[sr, sc]];
  seen[sr][sc] = true;
  for (let steps = 0; queue.length; steps++) {
    const next = [];                       // process one whole level at a time
    for (const [r, c] of queue) {
      if (r === R - 1 && c === C - 1) return steps;
      for (const [dr, dc] of dirs) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nc < 0 || nr >= R || nc >= C) continue;
        if (grid[nr][nc] === 1 || seen[nr][nc]) continue;
        seen[nr][nc] = true;               // mark on enqueue
        next.push([nr, nc]);
      }
    }
    queue = next;
  }
  return -1; // unreachable
}

// General graph DFS with a Map-based clone (cycles handled by the map)
function cloneGraph(node, copies = new Map()) {
  if (!node) return null;
  if (copies.has(node)) return copies.get(node);
  const copy = { val: node.val, neighbors: [] };
  copies.set(node, copy);                  // register BEFORE recursing
  for (const nb of node.neighbors) copy.neighbors.push(cloneGraph(nb, copies));
  return copy;
}
```

`next` arrays avoid `Array.shift()`, which is O(n) in JavaScript. A plain `queue.shift()` is fine for small inputs but can turn BFS quadratic.

## Complexity

- **Time O(V + E)**: every node is visited once and every edge looked at once (twice if undirected). For a grid with `R × C` cells that is O(R·C), since each cell has at most 4 edges.
- **Space O(V)** for the visited set plus the queue/stack/recursion. Adjacency list adds O(V + E).
- Recursive DFS depth can reach V. On a 300×300 all-land grid that is 90,000 frames, which can overflow the JavaScript call stack; use an explicit stack or BFS if inputs are large.

## Recognizing the pattern

Signals: "grid of land and water", "connected", "regions", "reachable", "minimum number of steps/moves/minutes", "spread to adjacent", "clone/copy a structure with cycles", "words that differ by one letter".

- Fewest steps in an unweighted setting: **BFS**.
- Count/mark/merge regions, or any exhaustive exploration: **DFS** (or BFS, both work).
- Everything starts spreading at once (rotting oranges, walls and gates): **multi-source BFS**.
- Work *backwards* from the goal (Pacific Atlantic: start from the oceans and climb inward) when forward-from-every-cell would repeat work.

Look-alikes: weighted edges mean BFS is wrong, use [Dijkstra](/chapters/dijkstra-shortest-path). Pure connectivity with dynamic edge additions fits [Union-Find](/chapters/union-find). Dependency ordering is [topological sort](/chapters/topological-sort).

## Common pitfalls

- **Marking visited on pop instead of on push.** Nodes get enqueued many times; the queue blows up exponentially on grids.
- **No visited set at all** in a graph with cycles: infinite loop / stack overflow.
- **Only starting from one node** when the graph may be disconnected.
- **Bounds check after indexing**: `grid[r][c]` with `r = -1` gives `undefined` and then `undefined[c]` throws. Check bounds first.
- **Mutating the input** (sinking islands) without being asked or telling the interviewer. Say it, or use a separate visited array.
- **Treating the grid as `(x, y)`** in one place and `(row, col)` in another.
- **BFS level counting off by one**: decide whether `steps` counts nodes or edges, and test on a 1-cell grid (start equals goal).
- Strings in grids: cells are often `'1'`, not `1`.

## Interview talking points

- "I model this as a graph: nodes are cells, edges connect 4-neighbours." Say it out loud first.
- State why BFS: "unweighted shortest path, BFS reaches each node first via its fewest-edge path."
- State why DFS: "I only need to know *which* component, not the distance."
- Mention visited-on-enqueue, the outer loop for disconnected graphs, and the O(V + E) bound.
- Trade-off: recursive DFS is short but risks stack overflow on huge grids; iterative is safer.
- Mention reverse thinking (multi-source or start-from-the-target) when brute force would be a BFS per cell.
- Bad answer to avoid: "I'll just try all paths." Without visited tracking, that is exponential.

## Further reading

- [Topological Sort](/chapters/topological-sort) and [Union-Find](/chapters/union-find): the next two graph tools.
- [Dijkstra's Shortest Path](/chapters/dijkstra-shortest-path): BFS with weights.
- Recursion background: [Recursion Basics](/chapters/recursion-basics).
- Visualgo "Graph Traversal" animations; CLRS chapter 22 (Elementary Graph Algorithms).
