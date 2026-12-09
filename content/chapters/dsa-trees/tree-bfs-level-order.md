---
title: Tree BFS & Level Order
slug: tree-bfs-level-order
category: dsa-trees
order: 2
must: true
xp: 20
summary: Visit a tree one level at a time with a queue, which gives level lists, side views and shortest depth.
readingMinutes: 12
exercises: []
---

## TL;DR

- **BFS** (breadth-first search) visits nodes level by level, using a **queue**: take a node from the front, push its children to the back.
- The key trick for level problems: at the start of each loop, record `const size = queue.length`. Exactly `size` nodes belong to the current level, so process that many, then move on.
- Use BFS when the question is about **levels** (level-order lists, right side view, averages per level) or the **shallowest** something (minimum depth).
- Time O(n). Space O(w), where `w` is the maximum width of the tree, up to about n/2 for a complete tree.
- In JavaScript, `array.shift()` is O(n) in theory (V8 often optimizes it), so for large inputs use an index pointer instead of shifting.

## Intuition

DFS dives deep before it moves sideways. BFS is the opposite: like ripples in a pond, it processes everything at distance 1 from the root, then everything at distance 2, and so on. The queue's first-in-first-out order is what keeps the levels in order: all nodes of level `k` are enqueued before any node of level `k + 1`.

## How it works step by step

Tree: root 3, children 9 and 20, and 20's children 15 and 7.

```mermaid
graph TD
  A((3)) --> B((9))
  A --> C((20))
  C --> D((15))
  C --> E((7))
```

*Figure: a tree with three levels: [3], [9, 20], [15, 7].*

```text
queue = [3]
level 1: size=1 -> pop 3, push 9, 20      -> result [[3]]
         queue = [9, 20]
level 2: size=2 -> pop 9 (no kids), pop 20, push 15, 7
                                           -> result [[3],[9,20]]
         queue = [15, 7]
level 3: size=2 -> pop 15, pop 7           -> result [[3],[9,20],[15,7]]
         queue = []  -> done
```

```mermaid
flowchart TD
  A["queue = [root]"] --> B{"queue empty?"}
  B -- yes --> Z["return result"]
  B -- no --> C["size = queue.length"]
  C --> D["pop size nodes, collect values"]
  D --> E["push each node's non-null children"]
  E --> F["append level to result"]
  F --> B
```

*Figure: the level-order loop; the inner loop of `size` pops is what separates one level from the next.*

## JavaScript template

```js
function levelOrder(root) {
  const result = [];
  if (!root) return result;                  // empty tree guard
  let queue = [root];
  while (queue.length) {
    const next = [];
    const level = [];
    for (const node of queue) {
      level.push(node.val);
      if (node.left) next.push(node.left);
      if (node.right) next.push(node.right);
    }
    result.push(level);
    queue = next;                            // swap whole levels, no shift() needed
  }
  return result;
}
```

Variations are one-line changes:

```js
// Right side view: keep only the last node of each level
//   level.push(...) becomes: if (i === queue.length - 1) result.push(node.val)
// Minimum depth: return the depth of the first node with no children
// Zigzag order: reverse every other level before pushing it
// Level averages: sum the level and divide by its length
```

Swapping the current and next arrays, as above, avoids `shift()` entirely and keeps each step O(1) per node.

## Complexity

- **Time O(n)**: each node is enqueued and dequeued once.
- **Space O(w)**: the queue holds at most one or two levels. For a complete binary tree the last level has about n/2 nodes, so this is O(n) in the worst case; for a skewed tree it is O(1).
- Compare DFS: O(h) space. A wide shallow tree favours DFS memory-wise; a deep thin tree favours BFS.

## Recognizing the pattern

Signals:

- "Level by level", "by depth", "each level", "right side view", "zigzag", "shortest/minimum depth".
- You need to know *which level* a node is on.
- The answer is closest to the root (first leaf found).

Look-alikes:

- Questions that only need a whole-tree value (max depth, diameter) are cleaner with [DFS](/chapters/tree-dfs-traversals), even though BFS could count levels.
- BFS on a grid or graph is the same idea but needs a visited set; see [graph and grid traversal](/chapters/graph-representation-grid-traversal).

## Common pitfalls

- **Empty tree:** return `[]` (not `[[]]`). Guard before creating the queue.
- **Pushing `null` children** into the queue, then crashing on `node.val`. Only push existing children.
- **Not freezing the level size:** if you use `queue.length` in the loop condition while pushing children, levels bleed together. Capture `size` first, or use the two-array swap.
- **`shift()` in a hot loop** on very large trees. Use a head index or the swap pattern.
- **Right side view is not "go right":** a left-only branch can be visible at a deeper level when the right side is shorter. Take the last node per level.
- **Single node:** one level, one value.

## Interview talking points

- "This asks for per-level information, so I'll do BFS with a queue and process one level at a time using the queue's size."
- State complexity: O(n) time, O(w) space where `w` is the tree's max width.
- Trade-off: "DFS can also solve this by passing the depth as a parameter and appending into `result[depth]`; BFS is more natural and gives the shallowest answer first, DFS uses less memory on wide trees."
- For minimum depth: "BFS can stop at the first leaf; DFS must explore everything."
- Test cases: empty tree, single node, skewed tree, full tree.

## Further reading

- [Breadth-first search (Wikipedia)](https://en.wikipedia.org/wiki/Breadth-first_search)
- [LeetCode Explore: Queue and BFS](https://leetcode.com/explore/learn/card/queue-stack/)
- Related: [Tree DFS & Traversals](/chapters/tree-dfs-traversals), [Binary Search Trees](/chapters/binary-search-tree)
