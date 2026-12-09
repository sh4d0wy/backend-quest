---
title: Binary Search Trees
slug: binary-search-tree
category: dsa-trees
order: 3
must: true
xp: 20
summary: Use the left-smaller, right-larger ordering of a BST to search in O(h) and to read the keys in sorted order with an in-order walk.
readingMinutes: 16
exercises: []
---

## TL;DR

- A **binary search tree (BST)**: for every node, all values in its left subtree are **smaller** and all in its right subtree are **larger** (usually strictly; clarify duplicates).
- Search, insert and delete take **O(h)**: O(log n) when balanced, O(n) when the tree degenerates into a linked list (inserting sorted data into a plain BST).
- **In-order traversal of a BST visits keys in ascending order.** This one fact solves "validate BST", "k-th smallest" and many others.
- The ordering rule applies to the **whole subtree**, not just to the direct children. This is the classic trap in "Validate BST".
- Self-balancing variants (AVL, red-black) guarantee O(log n); databases use B-trees, a cousin built for disks.

## Intuition

It is binary search turned into a data structure. Looking for 7 in a BST: at each node, if 7 is smaller go left, if larger go right. You discard half of the remaining tree (when balanced) at every step, just as binary search discards half of an array.

```mermaid
graph TD
  A((8)) --> B((3))
  A --> C((10))
  B --> D((1))
  B --> E((6))
  C --> G((14))
  E --> H((4))
  E --> I((7))
```

*Figure: a valid BST; everything left of 8 is below 8, everything right is above 8, recursively. In-order reads 1 3 4 6 7 8 10 14.*

## How it works step by step

**Search for 4:** at 8, `4 < 8`, go left. At 3, `4 > 3`, go right. At 6, `4 < 6`, go left. Found 4 after 4 comparisons.

**Insert 5:** search as above; the first `null` spot you reach is where the new node goes (here, the right child of 4).

**Delete** has three cases: a leaf (just remove), one child (replace the node with its child), two children (replace the value with the in-order successor, the smallest node of the right subtree, then delete that successor).

**Validate:** each node must lie inside an open interval `(low, high)` inherited from its ancestors:

```mermaid
flowchart TD
  V["validate(node, low, high)"] --> N{"node null?"}
  N -- yes --> T["return true"]
  N -- no --> R{"low < val < high?"}
  R -- no --> F["return false"]
  R -- yes --> L["validate(left, low, val)"]
  L --> RR["validate(right, val, high)"]
  RR --> AND["both must be true"]
```

*Figure: validating a BST by narrowing the allowed range as you go down; going left caps the upper bound, going right raises the lower bound.*

## JavaScript templates

```js
function searchBST(node, target) {
  while (node && node.val !== target) {
    node = target < node.val ? node.left : node.right;   // iterative: O(1) space
  }
  return node;                                           // node or null
}

function insertBST(node, val) {
  if (!node) return new TreeNode(val);
  if (val < node.val) node.left = insertBST(node.left, val);
  else node.right = insertBST(node.right, val);
  return node;
}

// Validate: pass the allowed range down (pre-order style)
function isValidBST(node, low = -Infinity, high = Infinity) {
  if (!node) return true;
  if (node.val <= low || node.val >= high) return false;  // strict: no duplicates
  return isValidBST(node.left, low, node.val) &&
         isValidBST(node.right, node.val, high);
}

// K-th smallest: in-order with early stop
function kthSmallest(root, k) {
  const stack = [];
  let cur = root;
  while (cur || stack.length) {
    while (cur) { stack.push(cur); cur = cur.left; }
    cur = stack.pop();
    if (--k === 0) return cur.val;
    cur = cur.right;
  }
}

// Lowest common ancestor in a BST: walk down until the paths split
function lowestCommonAncestor(root, p, q) {
  while (root) {
    if (p.val < root.val && q.val < root.val) root = root.left;
    else if (p.val > root.val && q.val > root.val) root = root.right;
    else return root;                       // p and q are on different sides (or one equals root)
  }
  return null;
}
```

The LCA solution shows the payoff of the ordering: a general binary tree needs a full DFS (O(n)), a BST needs one downward walk (O(h)).

## Complexity

| Operation | Balanced | Worst (skewed) |
|-----------|----------|----------------|
| Search / insert / delete | O(log n) | O(n) |
| In-order traversal | O(n) | O(n) |
| k-th smallest (stack, early stop) | O(h + k) | O(n) |
| Space (recursive) | O(log n) | O(n) |

The worst case happens with already-sorted insertions (1, 2, 3, ...). That is exactly why AVL and red-black trees rebalance with rotations, and why real systems rarely use a plain BST.

## Recognizing the pattern

Signals:

- The statement says "binary search tree", "sorted", "k-th smallest", "successor", "in-order".
- You can exploit order to skip an entire subtree instead of visiting everything.

Look-alikes:

- A plain "binary tree" has no ordering; do not assume the BST property, use [DFS](/chapters/tree-dfs-traversals) over everything.
- Sorted *array* to balanced BST is construction, not search.
- "Top k largest" in an unordered collection is a [heap](/chapters/heap-basics-top-k) problem.

## Common pitfalls

- **Checking only parent vs child.** The tree `5 -> (1, 4 -> (3, 6))` looks fine locally, but 3 is in the right subtree of 5 and is smaller than 5. You must carry the `(low, high)` range, or compare an in-order walk to be strictly increasing.
- **Using `0` or `Number.MIN_SAFE_INTEGER` as sentinels** when node values can equal those. Use `-Infinity` / `Infinity` or `null` bounds.
- **Duplicates:** ask whether they are allowed and on which side. LeetCode's Validate BST requires strictly smaller and larger.
- **Empty tree:** a valid BST. A single node is always valid.
- **Deep recursion** on skewed trees; prefer the iterative form for search.
- **k out of range** in k-th smallest: confirm `1 <= k <= n` or handle it.

## Interview talking points

- "In-order on a BST is sorted, so k-th smallest is the k-th node of an in-order walk, and I can stop early."
- For validation: "Comparing a node to its children isn't enough, so I pass down the valid range. Alternative: do an in-order traversal and check that each value is greater than the previous one."
- Complexity framing: "Operations are O(h); balanced that is O(log n), but a sorted insertion order degrades to O(n), which is why production code uses self-balancing trees or B-trees."
- Trade-off against a hash map: a BST gives ordered operations (range query, successor, min, max) that a hash map cannot; a hash map gives O(1) average lookup.
- Follow-up you might get: "What if the BST is modified frequently and you need k-th smallest often?" Augment each node with its subtree size.

## Further reading

- [Binary search tree (Wikipedia)](https://en.wikipedia.org/wiki/Binary_search_tree)
- [Self-balancing binary search tree (Wikipedia)](https://en.wikipedia.org/wiki/Self-balancing_binary_search_tree)
- Related: [Tree DFS & Traversals](/chapters/tree-dfs-traversals), [Tree Construction & Path Problems](/chapters/tree-construction-and-paths)
