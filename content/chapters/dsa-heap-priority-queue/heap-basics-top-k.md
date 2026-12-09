---
title: Heap Basics & Top-K
slug: heap-basics-top-k
category: dsa-heap-priority-queue
order: 1
must: true
xp: 20
summary: Use a heap to always get the smallest or largest item in O(log n), and keep a heap of size k to solve top-k problems in O(n log k).
readingMinutes: 17
exercises: []
---

## TL;DR

- A **heap** (priority queue) gives you the **minimum** (min-heap) or **maximum** (max-heap) in **O(1)**, and `push` / `pop` in **O(log n)**. It does not keep everything sorted, only the top.
- It is a **complete binary tree stored in an array**: the children of index `i` are `2i + 1` and `2i + 2`; the parent is `Math.floor((i - 1) / 2)`.
- **Top-k pattern:** to find the `k` largest items, keep a **min-heap of size k**. For every new item push it, and if size exceeds `k` pop the smallest. At the end, the heap holds the `k` largest, and its root is the **k-th largest**.
- Time O(n log k), space O(k): better than sorting (O(n log n)) when `k` is small, and it works on streams.
- **JavaScript has no built-in heap.** Write the compact `MinHeap` below. LeetCode provides `@datastructures-js/priority-queue` (`MinPriorityQueue`, `MaxPriorityQueue`, `PriorityQueue`) preloaded; in an interview, ask whether you may use a library, otherwise write your own.

## Intuition

A hospital emergency room does not sort all patients; it only needs to know *who is the most urgent right now*. When a new patient arrives, they are slotted in; when a doctor frees up, the most urgent leaves. A heap provides exactly "insert" and "give me the best", cheaper than keeping a fully sorted list.

Why "min-heap for the k largest"? The smallest of your current top-k is the gatekeeper: a new number only deserves entry if it beats the gatekeeper, and then the gatekeeper is evicted. The min-heap exposes the gatekeeper in O(1).

## How a heap works

The **heap property** for a min-heap: every parent is less than or equal to its children. So the root is the minimum.

```mermaid
graph TD
  A((1)) --> B((3))
  A --> C((2))
  B --> D((7))
  B --> E((4))
  C --> F((5))
```

*Figure: a min-heap; each parent is at most its children. In array form it is [1, 3, 2, 7, 4, 5], with children of index i at 2i+1 and 2i+2.*

**Push (sift up):** add at the end of the array, then swap with the parent while it is smaller than the parent. At most `log n` swaps (the height).

**Pop (sift down):** remove the root, move the last element to the root, then swap it with its *smaller* child until it is no larger than both children.

Worked example, push `0` into `[1, 3, 2, 7, 4, 5]`:

```text
[1,3,2,7,4,5,0]   0 is at index 6, parent index 2 (value 2) -> swap
[1,3,0,7,4,5,2]   index 2, parent index 0 (value 1) -> swap
[0,3,1,7,4,5,2]   at root, stop
```

```mermaid
flowchart TD
  P["push(x)"] --> A["append x to the array end"]
  A --> U{"x < parent?"}
  U -- yes --> S["swap with parent"]
  S --> U
  U -- no --> D["done"]
```

*Figure: sift-up after a push; pop does the mirror image, sifting the moved last element down.*

## JavaScript templates

A compact min-heap (for a max-heap, negate the values or flip the comparator):

```js
class MinHeap {
  constructor(compare = (a, b) => a - b) { this.h = []; this.cmp = compare; }
  get size() { return this.h.length; }
  peek() { return this.h[0]; }

  push(x) {
    const h = this.h;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cmp(h[i], h[p]) >= 0) break;
      [h[i], h[p]] = [h[p], h[i]];
      i = p;
    }
  }

  pop() {
    const h = this.h;
    if (h.length === 0) return undefined;
    const top = h[0], last = h.pop();
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        let s = i;
        const l = 2 * i + 1, r = l + 1;
        if (l < h.length && this.cmp(h[l], h[s]) < 0) s = l;
        if (r < h.length && this.cmp(h[r], h[s]) < 0) s = r;
        if (s === i) break;
        [h[i], h[s]] = [h[s], h[i]];
        i = s;
      }
    }
    return top;
  }
}
```

With a comparator you can heap anything, for example points by distance: `new MinHeap((a, b) => a.d - b.d)`; a max-heap is `new MinHeap((a, b) => b - a)`.

Top-k largest and the stream version:

```js
function kthLargest(nums, k) {
  const heap = new MinHeap();
  for (const x of nums) {
    heap.push(x);
    if (heap.size > k) heap.pop();     // evict the smallest of the top k+1
  }
  return heap.peek();                  // k-th largest = smallest of the k largest
}

class KthLargest {                      // streaming: add() returns the current k-th largest
  constructor(k, nums) {
    this.k = k; this.heap = new MinHeap();
    for (const x of nums) this.add(x);
  }
  add(x) {
    this.heap.push(x);
    if (this.heap.size > this.k) this.heap.pop();
    return this.heap.peek();
  }
}
```

Last Stone Weight is the same tool with a max-heap: repeatedly pop the two largest, smash them, push the difference back. K Closest Points keeps a *max-heap of size k* by distance (the farthest of your current k is the gatekeeper), so you evict the farthest.

With LeetCode's preloaded library:

```js
const pq = new MaxPriorityQueue();      // or MinPriorityQueue / PriorityQueue
pq.enqueue(5);
pq.dequeue();                           // API differs by version, check the examples on the page
```

Library APIs vary between versions (`enqueue`/`dequeue`/`front()` versus `push`/`pop`/`top`), so confirm before relying on them.

## Complexity

| Operation | Time | Notes |
|-----------|------|-------|
| peek | O(1) | root of the array |
| push / pop | O(log n) | height of the tree |
| build heap from n items by repeated push | O(n log n) | heapify (sift down from the middle) is O(n) |
| Top-k over n items with a size-k heap | O(n log k) | each item costs up to a log k push/pop |
| Top-k via full sort | O(n log n) | simpler, fine when n is small |
| Quickselect (k-th element) | O(n) average, O(n²) worst | no extra memory, but needs the whole array in memory |

Space for the heap approach is O(k).

## Recognizing the pattern

Signals:

- "k-th largest/smallest", "top k", "k closest", "k most frequent".
- "Repeatedly take the largest/smallest", "merge k sorted lists".
- A stream of numbers where you must report an order statistic after each insert.

Look-alikes:

- You need *all* items sorted: just sort.
- You need min and max of a fixed array: one pass, no heap.
- "Median of a stream" needs [two heaps](/chapters/two-heaps-scheduling).
- Searching a sorted structure for a value: a [BST](/chapters/binary-search-tree) or binary search, not a heap, since a heap cannot search efficiently.

## Common pitfalls

- **Wrong heap direction for top-k:** the k *largest* use a *min*-heap, the k *smallest* use a *max*-heap. A common slip is using a max-heap and holding all n items.
- **JS default sort is lexicographic.** For numbers always use a comparator: `arr.sort((a, b) => a - b)`.
- **Popping from an empty heap**: `pop()` returns `undefined`. Guard Last Stone Weight loops with `size > 1`.
- **`k` larger than n**, or `k = 0`: clarify and handle.
- **Duplicates** are fine: the k-th largest of `[3, 3, 3]` is 3. It is not the k-th *distinct* value unless stated.
- **Comparing with subtraction overflows rarely in JS**, but comparing objects without a comparator silently misorders them.
- **Ties in comparators** do not make a heap stable. Add a tie-breaker (like an index) if order matters.

## Interview talking points

- Start with brute force: "Sort and take the k-th: O(n log n)". Then optimize: "A min-heap of size k gets O(n log k) time and O(k) space, and handles streams."
- Explain the gatekeeper idea: "The heap root is the weakest of the current top k; anything weaker than it cannot be in the top k."
- Name the alternative: "Quickselect is O(n) average with O(1) extra space but mutates the input and is not suited to streams."
- Say that you would write a small heap or use the platform's priority queue, and mention that JS lacks one built in.
- Mention heapify builds a heap in O(n), a favourite follow-up.

## Further reading

- [Heap (data structure) (Wikipedia)](https://en.wikipedia.org/wiki/Heap_(data_structure))
- [Priority queue (Wikipedia)](https://en.wikipedia.org/wiki/Priority_queue)
- Next: [Two Heaps & Scheduling](/chapters/two-heaps-scheduling)
