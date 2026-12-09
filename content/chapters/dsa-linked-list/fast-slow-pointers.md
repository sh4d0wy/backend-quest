---
title: Fast & Slow Pointers
slug: fast-slow-pointers
category: dsa-linked-list
order: 2
must: true
xp: 20
summary: Two pointers moving at different speeds along a sequence to find a middle, detect a cycle, or locate its start without extra memory.
readingMinutes: 13
exercises: []
---

## TL;DR

- Run two pointers at different speeds: `slow` moves 1 step, `fast` moves 2. When `fast` finishes, `slow` is at the **middle**.
- If there is a **cycle**, `fast` eventually laps `slow` and they meet; if there is none, `fast` hits `null`. This is **Floyd's tortoise and hare**, O(n) time, O(1) space.
- A second phase finds where the cycle **starts**: reset one pointer to the head and move both one step at a time; they meet at the cycle start.
- A **gap** variation: move `fast` n steps ahead, then both together; when `fast` reaches the end, `slow` is n from the end (Remove Nth Node From End).
- Not only linked lists: it also works on arrays treated as implicit graphs (Find the Duplicate Number).

## Intuition

Two runners on a track, one twice as fast. On a straight road the fast one just reaches the end first (and the slow one is halfway there). On a circular track the fast runner catches the slow one from behind, because it gains one step per turn and the gap must shrink one step at a time, so it cannot jump over.

## How it works

### Middle

`1 -> 2 -> 3 -> 4 -> 5`: slow at 1/fast at 1, then 2/3, then 3/5. `fast.next` is null, stop: middle is 3. For even length `1->2->3->4`, the loop `while (fast && fast.next)` stops with slow at 3, the second middle. Use `fast.next && fast.next.next` for the first middle.

### Cycle detection

```mermaid
flowchart LR
  A["1"] --> B["2"] --> C["3"] --> D["4"] --> E["5"]
  E --> C
```

*Figure: a list whose tail points back to node 3, so a fast pointer will keep circling and eventually meet the slow one.*

### Where the cycle starts

Let `a` be the distance from the head to the cycle start, and `b` the distance from the start to the meeting point inside the cycle. At the meeting, `slow` walked `a + b` and `fast` walked twice that, so the extra `a + b` is a whole number of laps. Rearranging, **`a` equals the remaining distance from the meeting point back around to the cycle start** (plus whole laps). So a pointer from the head and a pointer from the meeting point, moving one step each, meet exactly at the cycle start. You do not need to memorize the algebra, but know the result.

### Applying it

- **Palindrome Linked List**: find the middle, reverse the second half in place ([reversal](/chapters/linked-list-basics-reversal)), compare halves, and optionally restore it.
- **Reorder List** (`L0, Ln, L1, Ln-1, ...`): find the middle, reverse the second half, then interleave the two halves.
- **Remove Nth From End**: dummy head, advance `fast` n+1 steps, move both until `fast` is null, then `slow.next = slow.next.next`.
- **Find the Duplicate Number**: values in `1..n` in an array of `n+1` items: treat `i -> nums[i]` as a "next" pointer. A duplicate means two indices lead to the same value, which creates a cycle; its start is the duplicate. Run phase 1 and phase 2 without modifying the array and with O(1) space.

## Template

```js
function middle(head) {
  let slow = head, fast = head;
  while (fast && fast.next) { slow = slow.next; fast = fast.next.next; }
  return slow;
}

function hasCycle(head) {
  let slow = head, fast = head;
  while (fast && fast.next) {
    slow = slow.next; fast = fast.next.next;
    if (slow === fast) return true;
  }
  return false;
}

function cycleStart(head) {
  let slow = head, fast = head;
  while (fast && fast.next) {
    slow = slow.next; fast = fast.next.next;
    if (slow === fast) {
      let p = head;
      while (p !== slow) { p = p.next; slow = slow.next; }
      return p;
    }
  }
  return null;
}

function removeNthFromEnd(head, n) {
  const dummy = new ListNode(0, head);
  let slow = dummy, fast = dummy;
  for (let i = 0; i < n; i++) fast = fast.next;   // gap of n
  while (fast.next) { slow = slow.next; fast = fast.next; }
  slow.next = slow.next.next;
  return dummy.next;
}

// Find the duplicate in nums (length n+1, values 1..n)
function findDuplicate(nums) {
  let slow = nums[0], fast = nums[0];
  do { slow = nums[slow]; fast = nums[nums[fast]]; } while (slow !== fast);
  slow = nums[0];
  while (slow !== fast) { slow = nums[slow]; fast = nums[fast]; }
  return slow;
}
```

## Complexity

- **Time**: O(n). In a cycle, `fast` closes the gap by one per step, so the meeting happens within one lap after `slow` enters the cycle.
- **Space**: O(1). Compare with a hash set of visited nodes: O(n) space, simpler, but not allowed when the problem demands constant memory.
- Palindrome/reorder: O(n) time and O(1) space with in-place reversal.

## Recognizing the pattern

Signals:

- "Middle of the list", "does it have a cycle", "where does the cycle begin".
- "n-th node **from the end**" in one pass.
- A sequence defined by "next index" with a repeated value (implicit linked list).
- O(1) space required on a linked structure.

Look-alikes:

- Two pointers from opposite ends need random access: [opposite ends](/chapters/two-pointers-opposite-ends).
- A cycle in a general graph or a repeat in an unrestricted array: use a visited set ([hash set](/chapters/hash-maps-and-sets)).
- Duplicate Number requires values in `1..n`; with other ranges the implicit list may go out of bounds.

## Common pitfalls

- Loop condition: `while (fast && fast.next)`; missing either check crashes on odd/even lengths.
- Comparing values instead of node identity for cycle detection (duplicate values are fine; `===` on nodes).
- Starting both at `head` and checking equality **before** moving: they match immediately. Move first, then compare.
- Remove Nth: forgetting the dummy node when the head is removed; `n` larger than the length.
- Even-length middle: know whether you need the first or the second middle.
- Palindrome check mutates the list; mention restoring it.
- Duplicate Number: start from `nums[0]` with a do/while, not a plain while.

## Interview talking points

- State the brute force: hash set of visited nodes, O(n) time, O(n) space; then "can I do it without extra memory?"
- Explain why they must meet: the gap shrinks by 1 per step, so fast cannot skip over slow.
- Summarize phase 2 as "distance from head to cycle start equals distance from the meeting point to it, around the cycle".
- For the n-th from end, "keep a gap of n between the pointers so when one ends the other is in position".
- Mention the trade-off: constant space at the cost of cleverness; in production code you would often use a set for clarity.
- Verify with 0, 1, 2 nodes, and a cycle through the head.

## Further reading

- [Linked List Basics & Reversal](/chapters/linked-list-basics-reversal).
- [Linked List Merging & LRU Cache Design](/chapters/linked-list-merge-and-lru), the next topic.
- [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends).
