---
title: Tree DFS & Traversals
slug: tree-dfs-traversals
category: dsa-trees
order: 1
must: true
xp: 20
summary: Walk a tree depth-first with recursion (or an explicit stack) and solve most tree problems by deciding what each node returns to its parent.
readingMinutes: 18
exercises: []
---

## TL;DR

- A binary tree node has a value, a `left` child and a `right` child (either may be `null`). Almost every tree problem is solved by **recursion**: solve the left subtree, solve the right subtree, combine.
- **Pre-order** = node, left, right. **In-order** = left, node, right. **Post-order** = left, right, node. The only difference is *when* you touch the node relative to its children.
- The most useful mental model: *"What does my function return for one node, assuming it already works for both children?"* That is the whole trick behind depth, balance, diameter, same-tree, symmetric-tree and more.
- Time is O(n) (each node visited once). Space is O(h), where `h` is the height: O(log n) for a balanced tree, O(n) for a skewed one.
- Always handle the base case first: `if (!node) return ...`.

## Intuition

A tree is a recursive structure: every node is the root of a smaller tree. So a function that works on "a tree" can call itself on `node.left` and `node.right`, which are also trees. The empty tree (`null`) is the smallest case, and it stops the recursion.

Think of a company org chart. To count everyone under a manager, you ask each direct report "how many people are under you?", add the answers, and add one for the manager. Nobody needs to see the whole chart; each person only combines what their reports tell them. That is DFS.

```js
// LeetCode's node shape
function TreeNode(val, left, right) {
  this.val = val === undefined ? 0 : val;
  this.left = left === undefined ? null : left;
  this.right = right === undefined ? null : right;
}
```

## The three traversal orders

Take this tree:

```mermaid
graph TD
  A((1)) --> B((2))
  A --> C((3))
  B --> D((4))
  B --> E((5))
```

*Figure: a small tree with root 1, children 2 and 3, and 2's children 4 and 5.*

| Order | Visit sequence | Output for the tree above |
|-------|----------------|---------------------------|
| Pre-order | node, left, right | 1 2 4 5 3 |
| In-order | left, node, right | 4 2 5 1 3 |
| Post-order | left, right, node | 4 5 2 3 1 |

Which one to pick:

- **Pre-order** when the parent must be handled *before* its children: copying a tree, serializing it, passing information *down* (for example "the maximum value seen on the path so far").
- **In-order** on a [binary search tree](/chapters/binary-search-tree) gives sorted order.
- **Post-order** when the parent needs its children's *answers* first: height, size, diameter, balance. This is the most common pattern in interviews.

## How it works step by step

Worked example: the height of the tree above, defined as the number of nodes on the longest root-to-leaf path.

```text
height(1)
  height(2)
    height(4): children null, null -> 1 + max(0, 0) = 1
    height(5): -> 1
    -> 1 + max(1, 1) = 2
  height(3): -> 1
  -> 1 + max(2, 1) = 3
```

Each call waits for its children (post-order), then returns one number to its parent. The call stack remembers where we are; when it is `height(4)` running, the stack holds `height(2)` and `height(1)` below it, which is why the space cost is the tree's height.

```mermaid
flowchart TD
  S["dfs(node)"] --> N{"node is null?"}
  N -- yes --> R0["return base value"]
  N -- no --> L["left = dfs(node.left)"]
  L --> RR["right = dfs(node.right)"]
  RR --> C["combine left, right, node.val"]
  C --> RET["return result to parent"]
```

*Figure: the shape of every recursive tree function, base case, two recursive calls, combine, return.*

## JavaScript templates

Recursive traversals (the three orders differ only in where the push happens):

```js
function traverse(root) {
  const pre = [], inn = [], post = [];
  (function dfs(node) {
    if (!node) return;
    pre.push(node.val);   // pre-order
    dfs(node.left);
    inn.push(node.val);   // in-order
    dfs(node.right);
    post.push(node.val);  // post-order
  })(root);
  return { pre, inn, post };
}
```

The "return a value" template, used by most problems:

```js
function maxDepth(node) {
  if (!node) return 0;                       // base case
  const left = maxDepth(node.left);
  const right = maxDepth(node.right);
  return 1 + Math.max(left, right);          // combine
}
```

The "pass state down, and also track a global answer" template (for diameter, balance, count good nodes):

```js
function diameter(root) {
  let best = 0;
  function height(node) {
    if (!node) return 0;
    const l = height(node.left);
    const r = height(node.right);
    best = Math.max(best, l + r);            // answer passes THROUGH this node
    return 1 + Math.max(l, r);               // but we return only one side upward
  }
  height(root);
  return best;
}
```

Comparing two trees at once (Same Tree, Subtree of Another Tree, Symmetric Tree) is the same idea with two pointers:

```js
function isSame(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.val === b.val && isSame(a.left, b.left) && isSame(a.right, b.right);
}
// Symmetric: isMirror(a, b) compares a.left with b.right and a.right with b.left.
```

Iterative version with an explicit stack (useful when you fear deep recursion, or are asked "do it without recursion"):

```js
function inorderIterative(root) {
  const out = [], stack = [];
  let cur = root;
  while (cur || stack.length) {
    while (cur) { stack.push(cur); cur = cur.left; }  // go as far left as possible
    cur = stack.pop();
    out.push(cur.val);
    cur = cur.right;
  }
  return out;
}
```

## Complexity

| | Time | Space |
|---|------|-------|
| Any DFS traversal | O(n), each node is visited once and does O(1) work | O(h) call stack (or explicit stack) |
| Balanced tree | O(n) | O(log n) |
| Skewed tree (a linked list) | O(n) | O(n) |

Naive "height at every node" solutions for balance checks are O(n log n) or O(n²), because they recompute heights. The fix, returning the height and the "is balanced" signal in the same pass (for example return `-1` for "unbalanced"), brings it back to O(n).

## Recognizing the pattern

Signals:

- The input is a binary tree and the question asks for a single number or boolean about it: depth, diameter, "is it balanced / symmetric / identical".
- The answer for a node is built from the answers of its children.
- Words like "path from root", "every node", "count nodes where...", "invert", "subtree".

Look-alikes that need something else:

- "Level by level", "right side view", "minimum depth by shortest route": that is [BFS](/chapters/tree-bfs-level-order).
- "Search, insert, k-th smallest in a sorted tree": use the [BST property](/chapters/binary-search-tree) instead of visiting everything.
- General graphs with cycles: you need a visited set (see [graph traversal](/chapters/graph-representation-grid-traversal)); trees do not.

## Common pitfalls

- **Forgetting the null base case**, which crashes with `Cannot read properties of null`.
- **Confusing edges and nodes** for height and depth. Decide up front whether an empty tree is 0 and a single node is 1 (the LeetCode convention for max depth), and stay consistent.
- **Diameter and path sums:** the best path may not pass through the root, so you must update a running best at every node, not just return from the root.
- **Returning the wrong thing upward.** In diameter you update the answer with `l + r` but return `1 + max(l, r)`; a path can only continue up through *one* child.
- **Single node and empty tree:** test both. A tree with one node has depth 1, no children, and is trivially symmetric and balanced.
- **Recursion depth.** A skewed tree with 10^5 nodes can overflow the JS call stack. LeetCode usually keeps trees small enough, but say aloud that you would switch to an explicit stack for production-size inputs.
- **Mutating nodes** (invert tree) while still needing the originals: swap the children after or before recursing, but be deliberate.

## Interview talking points

- Start by stating the recursion: "For each node I'll compute X from its left and right subtree results; the base case is the empty tree."
- Name the traversal order and justify it: "I need children's answers first, so this is post-order."
- Say the complexity out loud: "O(n) time since every node is visited once, O(h) space for the recursion stack, which is O(n) in the worst case of a skewed tree."
- Brute force to optimized: "The naive balance check recomputes height at each node for O(n log n) or worse; returning height and a sentinel in one pass makes it O(n)."
- If asked for iteration: "I'd use an explicit stack to avoid stack overflow on very deep trees."
- Mention test cases you would try: empty tree, single node, skewed left, skewed right, a perfectly balanced tree.

## Further reading

- [Binary tree traversals (Wikipedia)](https://en.wikipedia.org/wiki/Tree_traversal)
- [LeetCode Explore: Binary Tree](https://leetcode.com/explore/learn/card/data-structure-tree/)
- Next: [Tree BFS & Level Order](/chapters/tree-bfs-level-order), [Binary Search Trees](/chapters/binary-search-tree)
