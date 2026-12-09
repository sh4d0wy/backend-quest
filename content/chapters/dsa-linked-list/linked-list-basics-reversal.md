---
title: Linked List Basics & Reversal
slug: linked-list-basics-reversal
category: dsa-linked-list
order: 1
must: true
xp: 20
summary: A chain of nodes each pointing to the next; core skills are traversal, pointer rewiring, dummy heads and in-place reversal in O(1) space.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **singly linked list** is nodes `{ val, next }`; you hold the `head` and follow `next` until `null`. No random access: reaching index `i` costs O(i).
- Inserting or deleting is O(1) **once you hold the previous node**, because only pointers change.
- Two tools solve most problems: a **dummy head** (so deleting/inserting at the head is not a special case) and **pointer rewiring** with `prev`, `curr`, `next`.
- **Reversal in place**: walk once, flip each `next` to point backwards. O(n) time, O(1) space.
- The classic mistake is losing the rest of the list by overwriting `next` before saving it.

## Intuition

A treasure hunt: each clue tells you where the next one is. You cannot jump to clue 7; you must follow clues 1 to 6. But to splice in a new clue you only change one note. Linked lists trade fast indexing for fast splicing.

```js
class ListNode {
  constructor(val, next = null) { this.val = val; this.next = next; }
}
```

## How it works

### Traversal and the dummy node

```js
let curr = head;
while (curr) { /* use curr.val */ curr = curr.next; }
```

When the head itself may be removed (Remove Linked List Elements), create `dummy = new ListNode(0, head)`, work with `prev = dummy`, and return `dummy.next`. No special case for the head.

### Reversal

`1 -> 2 -> 3 -> null`. Keep `prev = null`, `curr = head`.

```text
step 1: save next=2, curr(1).next = prev(null), prev = 1, curr = 2     null <- 1   2 -> 3
step 2: save next=3, 2.next = 1,                 prev = 2, curr = 3     null <- 1 <- 2   3
step 3: save next=null, 3.next = 2,              prev = 3, curr = null  null <- 1 <- 2 <- 3
return prev (new head = 3)
```

```mermaid
flowchart LR
  P["prev = null"] --- C["curr = 1"] --> N2["2"] --> N3["3"] --> Z["null"]
  C -. "1. save next = curr.next" .-> N2
  C -. "2. curr.next = prev" .-> P
  C -. "3. prev = curr, curr = next" .-> N2
```

*Figure: one reversal step saves the next node, points curr backwards, then advances both pointers.*

### Common variations

- **Add Two Numbers**: digits stored in reverse order, so you add from the head with a `carry`, appending nodes to a dummy-headed result; keep going while either list or the carry remains.
- **Copy List with Random Pointer**: each node also has a `random` pointer. Use a `Map` from old node to its clone: pass 1 creates clones, pass 2 wires `next` and `random` through the map. (O(1)-space interleaving exists, mention it only if asked.)
- **Reverse Nodes in k-Group**: for each group, check that `k` nodes exist, reverse those `k` nodes with the same loop, then reconnect: the group's old head becomes its tail and must point to the start of the next (already reversed) group. A dummy head and a `groupPrev` pointer keep it manageable. Leftover fewer than `k` nodes stay untouched.

## Template

```js
// Iterative reversal
function reverseList(head) {
  let prev = null, curr = head;
  while (curr) {
    const next = curr.next;   // save before overwriting
    curr.next = prev;
    prev = curr;
    curr = next;
  }
  return prev;
}

// Remove all nodes with a value (dummy head)
function removeElements(head, val) {
  const dummy = new ListNode(0, head);
  let prev = dummy;
  while (prev.next) {
    if (prev.next.val === val) prev.next = prev.next.next;   // skip it
    else prev = prev.next;
  }
  return dummy.next;
}

// Add two numbers stored in reverse digit order
function addTwoNumbers(a, b) {
  const dummy = new ListNode(0);
  let tail = dummy, carry = 0;
  while (a || b || carry) {
    const sum = (a?.val ?? 0) + (b?.val ?? 0) + carry;
    carry = Math.floor(sum / 10);
    tail.next = new ListNode(sum % 10);
    tail = tail.next;
    a = a?.next ?? null; b = b?.next ?? null;
  }
  return dummy.next;
}
```

## Complexity

- **Time**: traversal, reversal, removal: O(n). Insert/delete after a known node: O(1).
- **Space**: O(1) for in-place pointer work; O(n) for the hash map copy or recursion (recursive reversal uses O(n) call stack).
- Array vs list: an array has O(1) index access and O(n) middle insert; a list has O(n) access and O(1) splice given the node.

## Recognizing the pattern

Signals:

- Input is `ListNode`/`head`, and the statement says "in-place", "O(1) extra space", or "do not modify values, only links".
- Remove/insert/reverse/rearrange pointers; "return the new head".
- Numbers or structures stored as nodes (digits per node).

Look-alikes:

- Needs the middle, a cycle, or the n-th from the end: [fast & slow pointers](/chapters/fast-slow-pointers).
- Combining sorted lists or caching: [merge and LRU](/chapters/linked-list-merge-and-lru).
- Index-based random access: just use an array.

## Common pitfalls

- Overwriting `curr.next` before saving it: the rest of the list is lost.
- Forgetting the new head is `prev`, not `curr` (which ends `null`).
- Head deletion without a dummy node.
- Null checks: empty list, one node, `a.next.next` when `a.next` is null.
- Leaving a cycle: after reversing part of a list, the old head must be pointed to what follows, or the list loops or truncates.
- Mutating input nodes vs creating new ones: ask the interviewer.
- Not stopping when the loop condition should include `carry` (999 + 1).

## Interview talking points

- Draw the boxes and arrows and say each pointer change in the order you perform it.
- Name your pointers (`prev`, `curr`, `next`) and the invariant: "everything before `curr` is already reversed".
- Offer both iterative O(1) space and recursive O(n) stack, and prefer iterative for long lists.
- Explain why a dummy node removes head special cases.
- For copy-with-random: hash map is O(n) space and simple; the interleaving trick gets O(1) but is easier to get wrong.
- Test: empty, single node, two nodes, and removing the head or tail.

## Further reading

- [Fast & Slow Pointers](/chapters/fast-slow-pointers), the next topic.
- [Linked List Merging & LRU Cache Design](/chapters/linked-list-merge-and-lru).
- [Recursion Basics](/chapters/recursion-basics) for the recursive reversal.
