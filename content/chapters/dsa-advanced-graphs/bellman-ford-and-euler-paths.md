---
title: Bellman-Ford & Euler Paths
slug: bellman-ford-and-euler-paths
category: dsa-advanced-graphs
order: 3
must: false
xp: 10
summary: Shortest paths with negative weights or an edge limit via Bellman-Ford relaxation, plus building a path that uses every edge exactly once.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Bellman-Ford** computes shortest paths from a source by **relaxing every edge, repeated V - 1 times**. It tolerates negative edge weights, and one extra pass detects negative cycles.
- Key trick for **"at most K stops/edges"**: run exactly K + 1 rounds, relaxing from a **copy** of the previous round's distances so each round extends paths by only one edge.
- Time O(V · E), slower than [Dijkstra](/chapters/dijkstra-shortest-path), so use it only when you need negative weights or an edge limit.
- An **Euler path** visits every **edge** exactly once. **Hierholzer's algorithm** builds it with DFS: follow unused edges until stuck, then add nodes to the path in post-order and reverse.
- Keep it practical: interviews ask the flights-with-K-stops and itinerary patterns, not the theory.

## Bellman-Ford

### Intuition

After round 1, `dist[v]` is correct for every node whose best path has at most 1 edge. After round 2, at most 2 edges, and so on. A shortest path without cycles has at most V - 1 edges, so V - 1 rounds is enough. If round V still improves something, a negative cycle exists (you could keep looping to lower the cost forever).

```mermaid
flowchart TD
  A[dist all inf, dist source 0] --> B[Repeat k times]
  B --> C[prev = copy of dist]
  C --> D[For each edge u, v, w: if prev u + w less than dist v, update dist v]
  D --> E{More rounds?}
  E -- yes --> B
  E -- no --> F[dist holds best cost using at most k edges]
```

*Figure: k rounds of edge relaxation; reading from `prev` keeps each round to exactly one extra edge.*

### Worked example: at most K stops

Flights: `0->1 (100)`, `1->2 (100)`, `0->2 (500)`. Cheapest 0 to 2 with at most 1 stop (so at most 2 edges, 2 rounds):

- Round 1 (from copy [0,inf,inf]): `dist[1]=100`, `dist[2]=500`.
- Round 2 (from copy [0,100,500]): edge 1->2 gives 200 < 500, so `dist[2]=200`.

With 0 stops (1 round) the answer is 500. Without the copy, round 1 could chain 0->1->2 in a single pass and break the limit. Dijkstra cannot enforce such a limit directly, because the cheapest path to a node may use too many stops while a pricier one is the only valid one.

### Template

```js
// Cheapest price from src to dst using at most k stops (k + 1 edges).
function cheapestWithinK(n, flights, src, dst, k) {
  let dist = Array(n).fill(Infinity);
  dist[src] = 0;
  for (let round = 0; round <= k; round++) {
    const next = [...dist];                    // read old, write new
    for (const [u, v, w] of flights) {
      if (dist[u] !== Infinity && dist[u] + w < next[v]) next[v] = dist[u] + w;
    }
    dist = next;
  }
  return dist[dst] === Infinity ? -1 : dist[dst];
}

// Classic form with negative-cycle detection
function bellmanFord(n, edges, src) {
  const dist = Array(n).fill(Infinity);
  dist[src] = 0;
  for (let i = 0; i < n - 1; i++)
    for (const [u, v, w] of edges)
      if (dist[u] !== Infinity && dist[u] + w < dist[v]) dist[v] = dist[u] + w;
  for (const [u, v, w] of edges)               // one more pass
    if (dist[u] !== Infinity && dist[u] + w < dist[v]) return null; // negative cycle
  return dist;
}
```

## Euler paths

An **Eulerian path** uses every edge once (nodes may repeat). In a directed graph it exists when at most one node has `out - in = 1` (the start), at most one has `in - out = 1` (the end), and all others balance, and all edges are in one connected piece. An **Eulerian circuit** returns to the start (all nodes balanced).

Do not confuse with a **Hamiltonian** path (visit each *node* once), which is NP-hard.

**Hierholzer's algorithm**: from the start, DFS along unused edges; when a node has no unused edges left, append it to the result; at the end reverse the result. The post-order trick automatically splices sub-loops in the right place.

```mermaid
graph LR
  JFK((JFK)) --> SFO((SFO))
  JFK --> ATL((ATL))
  SFO --> ATL
  ATL --> JFK
  ATL --> SFO
```

*Figure: a ticket graph; one itinerary using every ticket once is JFK, ATL, JFK, SFO, ATL, SFO.*

```js
// Reconstruct Itinerary: tickets [from, to]; lexicographically smallest valid route from JFK
function findItinerary(tickets) {
  const adj = new Map();
  for (const [a, b] of tickets) {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push(b);
  }
  // sort descending so pop() yields the smallest destination in O(1)
  for (const list of adj.values()) list.sort().reverse();

  const route = [];
  const visit = (u) => {
    const list = adj.get(u);
    while (list && list.length) visit(list.pop()); // consume the edge
    route.push(u);                                  // post-order
  };
  visit('JFK');
  return route.reverse();
}
```

## Complexity

- **Bellman-Ford**: O(V · E) time (or O(K · E) with a stop limit), O(V) space. The limit version is often the better choice than Dijkstra with extra state when K is small.
- **Hierholzer**: O(E log E) here because of sorting for lexicographic order; O(V + E) without. Each edge is consumed once. Recursion depth can reach E; use an explicit stack for very large inputs.

## Recognizing the pattern

- "At most K stops/edges/steps", "negative weights", "detect arbitrage / negative cycle": Bellman-Ford.
- "Use every ticket/edge/road exactly once", "reconstruct the itinerary", "traverse all edges": Euler path with Hierholzer.
- Look-alikes: plain shortest path without limits is [Dijkstra](/chapters/dijkstra-shortest-path); "visit every node once" is a backtracking / Hamiltonian problem, not Euler.

## Common pitfalls

- Relaxing **in place** during a K-limited round, which lets paths grow by several edges per round.
- Off-by-one: K stops means K + 1 edges, so K + 1 rounds.
- Relaxing from `Infinity` (`Infinity + negative` is still Infinity, but guard anyway for clarity and for NaN with `-Infinity`).
- Euler: appending to the route on the way **down** instead of post-order, which yields a wrong order.
- Not sorting for the lexicographic requirement, or sorting ascending then using `pop()` (gives the largest).
- Assuming a valid path always exists; many statements guarantee it, but check.

## Interview talking points

- "Dijkstra can't enforce an edge limit or handle negative weights; Bellman-Ford can, in O(K · E)."
- Explain the invariant: after round i, `dist` is the best cost using at most i edges.
- Explain why you relax from a copy.
- For Euler: "every edge used exactly once means I must consume edges as I traverse; I add nodes in post-order so dead ends end up at the tail of the route."
- Mention the degree conditions for existence in one sentence.
- Real-world tie-ins: currency arbitrage (negative cycles in log-rates), distance-vector routing (RIP uses Bellman-Ford), DNA fragment assembly (Euler paths in de Bruijn graphs).

## Further reading

- [Dijkstra's Shortest Path](/chapters/dijkstra-shortest-path) and [Graph Representation & Grid BFS/DFS](/chapters/graph-representation-grid-traversal).
- CLRS section 24.1; Hierholzer (1873) is described in most graph-algorithm references such as cp-algorithms "Finding the Eulerian path".
