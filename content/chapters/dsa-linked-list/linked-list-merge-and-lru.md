---
title: Linked List Merging & LRU Cache Design
slug: linked-list-merge-and-lru
category: dsa-linked-list
order: 3
must: false
xp: 10
summary: Merge sorted lists with dummy nodes or heaps, and combine a hash map with a doubly linked list to build an O(1) least-recently-used cache.
readingMinutes: 10
exercises: []
---

## TL;DR

- **Merging two sorted lists**: a dummy head plus a `tail` pointer; repeatedly append the smaller front node. O(n + m) time, O(1) extra space.
- **Merging k sorted lists**: either keep a **min-heap** of the k current heads (O(N log k)) or merge in pairs, like merge sort (also O(N log k)).
- **LRU Cache**: a **hash map** (key to node) plus a **doubly linked list** ordered by recency gives O(1) `get` and `put`. Most-recent at one end, least-recent at the other, evict from the least-recent end.

## Intuition

Merging is a zipper: two sorted chains, always take the smaller front tooth. An LRU cache is a pile of books where the one you just read goes on top; when the shelf is full, you throw out the book at the bottom. The map finds a book instantly; the linked list moves it to the top instantly, because removing a node from a doubly linked list is O(1) when you hold it.

## How it works

### Merge two sorted lists

```text
a: 1 -> 4 -> 6        b: 2 -> 3
dummy -> 1 -> 2 -> 3 -> 4 -> 6    (when one list runs out, attach the other whole)
```

### Merge k lists

A min-heap holds one node per list. Pop the smallest, append it, push its `next`. JavaScript has no built-in heap, so in an interview either write a small one (see [heaps](/chapters/heap-basics-top-k)) or use divide and conquer: merge lists 0+1, 2+3, ... then repeat until one remains, each round halving the count, so `log k` rounds each costing O(N).

### LRU Cache

```mermaid
flowchart LR
  subgraph Map["Hash map: key to node"]
    K1["k1"]
    K2["k2"]
    K3["k3"]
  end
  H["head sentinel"] <--> N3["k3 (most recent)"] <--> N1["k1"] <--> N2["k2 (least recent)"] <--> T["tail sentinel"]
  K1 -.-> N1
  K2 -.-> N2
  K3 -.-> N3
```

*Figure: the map locates a node in O(1); the doubly linked list keeps recency order with O(1) moves and evictions.*

Operations:

- `get(key)`: if missing, return `-1`; else move its node to the front and return the value.
- `put(key, value)`: if present, update and move to the front; else insert at the front, and if size exceeds capacity, remove the node before the tail sentinel and delete its key from the map. (This is why nodes store their key.)

Sentinel head and tail nodes remove all the null checks at the ends.

## Template

```js
function mergeTwoLists(a, b) {
  const dummy = new ListNode(0);
  let tail = dummy;
  while (a && b) {
    if (a.val <= b.val) { tail.next = a; a = a.next; }
    else { tail.next = b; b = b.next; }
    tail = tail.next;
  }
  tail.next = a ?? b;                 // attach the leftover
  return dummy.next;
}

function mergeKLists(lists) {         // divide and conquer
  if (!lists.length) return null;
  while (lists.length > 1) {
    const next = [];
    for (let i = 0; i < lists.length; i += 2)
      next.push(i + 1 < lists.length ? mergeTwoLists(lists[i], lists[i + 1]) : lists[i]);
    lists = next;
  }
  return lists[0];
}

class LRUCache {
  constructor(capacity) {
    this.cap = capacity;
    this.map = new Map();             // key -> node
    this.head = { next: null }; this.tail = { prev: null };
    this.head.next = this.tail; this.tail.prev = this.head;
  }
  _remove(n) { n.prev.next = n.next; n.next.prev = n.prev; }
  _addFront(n) {
    n.next = this.head.next; n.prev = this.head;
    this.head.next.prev = n; this.head.next = n;
  }
  get(key) {
    const n = this.map.get(key);
    if (!n) return -1;
    this._remove(n); this._addFront(n);
    return n.val;
  }
  put(key, val) {
    let n = this.map.get(key);
    if (n) { n.val = val; this._remove(n); this._addFront(n); return; }
    n = { key, val, prev: null, next: null };
    this.map.set(key, n); this._addFront(n);
    if (this.map.size > this.cap) {
      const lru = this.tail.prev;
      this._remove(lru); this.map.delete(lru.key);
    }
  }
}
```

(A JavaScript `Map` remembers insertion order, so deleting and re-setting a key also implements LRU in a few lines. Interviewers usually want the explicit list version.)

## Complexity

- **Merge two**: O(n + m) time, O(1) space (nodes are relinked, not copied).
- **Merge k** (N total nodes): O(N log k) time with a heap or divide and conquer; naive "merge one by one" is O(N · k).
- **LRU**: O(1) per `get`/`put`, O(capacity) space.

## Recognizing the pattern

Signals:

- "Merge sorted lists", "combine in sorted order", "k sorted streams".
- "Design a cache with O(1) get and put and an eviction policy."
- Need O(1) removal of an arbitrary item **and** O(1) lookup: map + doubly linked list.

Look-alikes:

- Merging sorted arrays in place needs a back-to-front fill; see [two pointers](/chapters/two-pointers-opposite-ends).
- LFU (least *frequently* used) needs counts and is harder.
- A plain queue or FIFO cache needs no relinking.

## Common pitfalls

- Forgetting the leftover: after the loop, attach the non-empty list.
- No dummy head: extra branches for choosing the first node.
- LRU: updating a value on `put` without refreshing recency; evicting before inserting (off-by-one on capacity); forgetting to delete the map entry of the evicted node.
- Not storing the key in the node, so eviction cannot find the map entry.
- Broken `prev`/`next` links when removing; four pointer writes per insert and two per removal.
- Merge k: empty input array or `null` lists inside it.
- Capacity `0` or `1` edge cases.

## Interview talking points

- Merge: "like the merge step of merge sort, but relinking nodes, so O(1) space."
- For k lists: contrast naive pairwise accumulation O(Nk) with heap or divide and conquer O(N log k).
- LRU: justify the two structures: "the map gives lookup; the list gives order and O(1) removal. Singly linked would need an O(n) search for the previous node."
- Mention sentinels and why nodes keep the key.
- Production angle: real caches add TTLs, thread safety and size by bytes; Redis approximates LRU by sampling.
- Test with capacity 1, repeated `get` of the same key, and update-existing-key.

## Further reading

- [Linked List Basics & Reversal](/chapters/linked-list-basics-reversal).
- [Heap Basics & Top-K](/chapters/heap-basics-top-k).
- [Hash Maps & Sets](/chapters/hash-maps-and-sets).
