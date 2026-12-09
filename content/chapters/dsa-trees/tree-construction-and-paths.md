---
title: Tree Construction & Path Problems
slug: tree-construction-and-paths
category: dsa-trees
order: 4
must: false
xp: 10
summary: Rebuild a tree from its traversal orders or a string, and compute best paths where each node combines both children.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Construction from traversals:** pre-order tells you the *root* (its first element); in-order tells you *how many nodes go left* (everything before the root's position). Recurse on both halves.
- A hash map from value to in-order index makes each root lookup O(1), so the whole build is O(n).
- **Serialization** turns a tree into a string and back. Pre-order with explicit `null` markers is unambiguous and simple.
- **Path problems** (like maximum path sum) use the "gain" pattern: each node returns the best path that can *continue upward* (one child at most), while updating a global best that uses *both* children.
- Three recurring ideas, one per problem: split ranges, encode structure, and separate "answer through this node" from "what I return to my parent".

## Intuition

A single traversal order is not enough to identify a tree, but two together are. Pre-order gives you roots in the order you meet them. In-order tells you, for a chosen root, which values are on its left and which on its right. Combine them and the tree is forced.

Paths are different: a path in a binary tree is a chain of connected nodes that can bend at most once, at its highest node. Every candidate path therefore has a unique "top" node, so we can evaluate the best path *per top node* in one DFS.

## How it works step by step

### Build from pre-order and in-order

`preorder = [3, 9, 20, 15, 7]`, `inorder = [9, 3, 15, 20, 7]`.

```text
root = preorder[0] = 3
in inorder, 3 is at index 1  -> left size = 1, right size = 3
left  subtree: preorder [9],          inorder [9]
right subtree: preorder [20, 15, 7],  inorder [15, 20, 7]
  root = 20, left = [15], right = [7]
```

```mermaid
flowchart TD
  A["build(preLo, inLo, inHi)"] --> B{"empty range?"}
  B -- yes --> N["return null"]
  B -- no --> C["root = preorder[preIndex++]"]
  C --> D["mid = indexOf[root.val]"]
  D --> E["root.left = build(inLo, mid - 1)"]
  E --> F["root.right = build(mid + 1, inHi)"]
  F --> G["return root"]
```

*Figure: the pre-order pointer hands out roots one by one while the in-order range decides which side each belongs to; always build left before right.*

### Serialize and deserialize

Pre-order with `#` for null: the tree `1 -> (2, 3 -> (4, 5))` becomes `1,2,#,#,3,4,#,#,5,#,#`. To decode, read tokens in the same order: a `#` means null, otherwise create a node and decode left then right. A level-order (BFS) encoding also works; LeetCode accepts any format that round-trips.

### Maximum path sum

```mermaid
graph TD
  A(("-10")) --> B((9))
  A --> C((20))
  C --> D((15))
  C --> E((7))
```

*Figure: the best path here is 15 -> 20 -> 7 = 42, which bends at node 20 and never touches the root.*

At node 20: left gain 15, right gain 7. Path *through* 20 = 15 + 20 + 7 = 42 (update the global best). What 20 returns upward is only `20 + max(15, 7) = 35`, since a parent can attach just one branch.

## JavaScript templates

```js
// Construct from preorder + inorder, O(n)
function buildTree(preorder, inorder) {
  const idx = new Map(inorder.map((v, i) => [v, i]));
  let p = 0;
  function build(lo, hi) {                  // inclusive in-order range
    if (lo > hi) return null;
    const val = preorder[p++];
    const node = new TreeNode(val);
    const mid = idx.get(val);
    node.left = build(lo, mid - 1);         // left BEFORE right: pre-order consumption order
    node.right = build(mid + 1, hi);
    return node;
  }
  return build(0, inorder.length - 1);
}

// Serialize / deserialize with pre-order and '#'
function serialize(root) {
  const out = [];
  (function go(n) {
    if (!n) { out.push('#'); return; }
    out.push(n.val);
    go(n.left);
    go(n.right);
  })(root);
  return out.join(',');
}
function deserialize(data) {
  const tokens = data.split(',');
  let i = 0;
  function go() {
    const t = tokens[i++];
    if (t === '#') return null;
    const node = new TreeNode(Number(t));
    node.left = go();
    node.right = go();
    return node;
  }
  return go();
}

// Maximum path sum (values may be negative)
function maxPathSum(root) {
  let best = -Infinity;
  function gain(node) {
    if (!node) return 0;
    const l = Math.max(0, gain(node.left));   // drop negative branches
    const r = Math.max(0, gain(node.right));
    best = Math.max(best, node.val + l + r);  // path bending at this node
    return node.val + Math.max(l, r);         // path continuing upward
  }
  gain(root);
  return best;
}
```

## Complexity

| Problem | Time | Space |
|---------|------|-------|
| Build from pre + in order | O(n) with the index map (O(n²) with `indexOf`/`slice`) | O(n) map + O(h) recursion |
| Serialize / deserialize | O(n) | O(n) string, O(h) recursion |
| Maximum path sum | O(n) | O(h) |

Slicing arrays in each recursive call, the common beginner version, copies data and costs O(n²). Use index ranges instead.

## Recognizing the pattern

Signals:

- "Construct a tree from ... traversal(s)", "serialize", "encode/decode a tree".
- "Maximum/longest path", "path between any two nodes", where the path may or may not pass through the root.
- Node values may be negative, which changes the greedy choice.

Look-alikes:

- "Path Sum" with a root-to-leaf target is a plain [DFS](/chapters/tree-dfs-traversals) that passes the remaining sum downward.
- Building a *BST* from a sorted array or from a single pre-order list can use the [BST bounds](/chapters/binary-search-tree), no in-order list needed.

## Common pitfalls

- **Building right before left** (or consuming pre-order in the wrong order), which silently produces a wrong tree.
- **Duplicate values** make the value-to-index map ambiguous; the LeetCode problem guarantees unique values, but ask.
- **Initializing the best path with `0`** when all values can be negative. Start from `-Infinity`; a lone negative node can be the answer.
- **Returning the through-node sum** instead of the one-branch gain, which double counts.
- **Forgetting `#` markers** in serialization, so structure becomes ambiguous (`1,2,3` fits many trees).
- **Negative or multi-digit numbers** when serializing: use a delimiter and parse with `Number`, not character by character.
- **Empty tree:** serialize to `#`, deserialize back to `null`.

## Interview talking points

- "The first pre-order element is the root; its position in in-order splits left and right sizes. I keep a hash map from value to in-order index so each step is O(1), giving O(n) overall."
- Brute force to optimized: "Slicing arrays is O(n²) from copying; index bounds remove the copying and the map removes the linear search."
- For max path sum: "I separate the path that bends at this node, which updates a global maximum, from the path I return to my parent, which can only take one child. I clamp negative gains to zero."
- For serialization, compare formats: pre-order with null markers is compact and simple; level-order matches how LeetCode prints trees.
- Mention that without in-order (only pre-order and post-order) a general tree is ambiguous, but a BST or a full binary tree can still be determined.

## Further reading

- [Construct binary tree from traversals (Wikipedia: Tree traversal)](https://en.wikipedia.org/wiki/Tree_traversal#Depth-first_search)
- [Serialization (Wikipedia)](https://en.wikipedia.org/wiki/Serialization)
- Related: [Tree DFS & Traversals](/chapters/tree-dfs-traversals), [Tree BFS & Level Order](/chapters/tree-bfs-level-order)
