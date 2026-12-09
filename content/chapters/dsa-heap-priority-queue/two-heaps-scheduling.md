---
title: Two Heaps & Scheduling
slug: two-heaps-scheduling
category: dsa-heap-priority-queue
order: 2
must: false
xp: 10
summary: Track a running median with a max-heap and a min-heap, or use a heap to pick the next best task in scheduling and merge-style problems.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Running median:** keep the smaller half of the numbers in a **max-heap** and the larger half in a **min-heap**. Keep their sizes equal (or the low heap one bigger). The median is the top of one heap, or the average of both tops.
- Adding a number is O(log n); reading the median is O(1).
- **Scheduling:** a heap answers "which task/item should I take next?" repeatedly: the most frequent task first (Task Scheduler), or the newest tweet among many users' feeds (Design Twitter, a k-way merge).
- Both are *greedy plus heap*: pick the locally best item, update, repeat.
- Reuse the `MinHeap` class from [Heap Basics & Top-K](/chapters/heap-basics-top-k); a max-heap is the same class with a reversed comparator.

## Intuition

The median is the middle of a sorted list, so it sits at the boundary between the lower half and the upper half. You do not need the halves sorted internally, only to know the **largest of the lower half** and the **smallest of the upper half**. Those are exactly what a max-heap and a min-heap expose in O(1).

For scheduling, the heap is the "to-do list that is always ordered by what matters most right now".

## How it works step by step

### Find Median from Data Stream

```mermaid
flowchart LR
  subgraph LO["max-heap: lower half"]
    L["top = largest of the small numbers"]
  end
  subgraph HI["min-heap: upper half"]
    H["top = smallest of the big numbers"]
  end
  L --> M["median: top of low, or average of both tops"]
  H --> M
```

*Figure: two heaps meeting in the middle; every number in the low heap is at most every number in the high heap.*

Insert rule: push the number into `low`, move `low`'s top to `high` (this keeps every low value at most every high value), and if `high` became bigger than `low`, move its top back.

Stream `5, 2, 8, 1`:

```text
add 5: low={5}, high={}        median = 5
add 2: low={2}, high={5}       median = (2 + 5) / 2 = 3.5
add 8: low={5,2}, high={8}     median = 5
add 1: low={2,1}, high={5,8}   median = (2 + 5) / 2 = 3.5
```

### Task Scheduler (greedy with a heap)

Given tasks (letters) and a cooldown `n` between identical tasks, always run the task with the most remaining copies that is not cooling down. Put counts in a max-heap; each time unit, pop the best, run it, and park it in a cooldown queue until it may return.

```mermaid
flowchart TD
  A["max-heap of remaining counts"] --> B["time += 1; pop largest count"]
  B --> C["count - 1 > 0 ? park in cooldown with ready time = time + n"]
  C --> D["if cooldown front is ready, push it back into the heap"]
  D --> E{"heap and cooldown both empty?"}
  E -- no --> B
  E -- yes --> F["return time"]
```

*Figure: the heap supplies the most urgent task; a cooldown queue holds tasks until they are allowed again, and idle time passes when the heap is empty but the queue is not.*

## JavaScript templates

Median finder (using `MinHeap` from the previous chapter; max-heap by a reversed comparator):

```js
class MedianFinder {
  constructor() {
    this.low = new MinHeap((a, b) => b - a);   // max-heap
    this.high = new MinHeap();                  // min-heap
  }
  addNum(x) {
    this.low.push(x);
    this.high.push(this.low.pop());             // keeps low <= high
    if (this.high.size > this.low.size) this.low.push(this.high.pop());
  }
  findMedian() {
    return this.low.size > this.high.size
      ? this.low.peek()
      : (this.low.peek() + this.high.peek()) / 2;
  }
}
```

Task scheduler (a max-heap plus a cooldown queue):

```js
function leastInterval(tasks, n) {
  const counts = {};
  for (const t of tasks) counts[t] = (counts[t] || 0) + 1;
  const heap = new MinHeap((a, b) => b - a);
  for (const c of Object.values(counts)) heap.push(c);

  const cooldown = [];                          // [readyTime, remainingCount]
  let time = 0, head = 0;
  while (heap.size || head < cooldown.length) {
    time++;
    if (heap.size) {
      const c = heap.pop() - 1;
      if (c > 0) cooldown.push([time + n, c]);
    } else {
      time = cooldown[head][0];                 // jump over idle time
    }
    if (head < cooldown.length && cooldown[head][0] === time) {
      heap.push(cooldown[head++][1]);
    }
  }
  return time;
}
```

A closed-form answer exists too: `max((maxCount - 1) * (n + 1) + numberWithMaxCount, tasks.length)`. The heap version generalizes to harder scheduling variants; the formula is shorter. Know both.

Design Twitter is a **k-way merge**: each user has a list of tweets with timestamps. For a feed, push the newest tweet of each followed user into a max-heap by time; pop the newest, then push that user's next older tweet. Repeat 10 times. Cost is O(f + 10 log f) for `f` followed users.

## Complexity

| Problem | Time | Space |
|---------|------|-------|
| Median: addNum | O(log n) | O(n) total |
| Median: findMedian | O(1) | |
| Task Scheduler (heap) | O(T log A) where `T` is total time, `A` distinct tasks (at most 26) | O(A) |
| Feed merge (top 10 of f users) | O(f + 10 log f) | O(f) |

## Recognizing the pattern

Signals:

- "Median" of a changing collection, or "balance two halves".
- "Next best available", "most frequent first", "cooldown", "merge k sorted lists/feeds".
- Repeated greedy choice with updates in between.

Look-alikes:

- Median of a *fixed* array: sort (or quickselect), no heaps needed.
- Plain top-k selection: [one heap of size k](/chapters/heap-basics-top-k).
- Scheduling with *deadlines or intervals*: usually sorting plus a sweep, see [interval scheduling](/chapters/interval-scheduling-sweep).

## Common pitfalls

- **Unbalanced sizes:** after each insert, `low.size` must equal `high.size` or exceed it by exactly one; otherwise the median is wrong.
- **Wrong direction of heaps:** the low half is a *max*-heap, the high half a *min*-heap. Swapping them gives the wrong boundary values.
- **Even versus odd counts:** an even count averages two tops (may be a `.5`); an odd count returns the top of the larger heap.
- **Empty heaps:** `findMedian` with nothing added is usually not tested, but guard `peek()` on an empty heap.
- **Task Scheduler idle time:** forgetting that idle slots count toward total time, or looping forever when the heap is empty but tasks are cooling.
- **Design Twitter:** limit to 10 tweets, handle a user following themselves or unfollowing someone never followed, and compare tweets by an increasing global timestamp, not by id.
- **Float formatting:** `(1 + 2) / 2` is `1.5`, which is expected.

## Interview talking points

- Brute force for the median stream: "Insert into a sorted array, O(n) per insert, or sort on every query, O(n log n)". Optimized: "Two heaps, O(log n) insert and O(1) median."
- Draw the two halves and say the invariant aloud: "everything in `low` is at most everything in `high`, and sizes differ by at most one."
- Trade-off: "Two heaps cannot delete arbitrary elements efficiently; if there are deletes or a sliding window, I'd use lazy deletion or a balanced tree/sorted structure."
- For scheduling, justify the greedy choice: "Running the most frequent task first minimizes idle slots, because the bottleneck is the task with the most copies."
- Mention the O(1)-formula alternative for Task Scheduler, and that the heap version is easier to extend.

## Further reading

- [Median (Wikipedia)](https://en.wikipedia.org/wiki/Median)
- [K-way merge algorithm (Wikipedia)](https://en.wikipedia.org/wiki/K-way_merge_algorithm)
- Related: [Heap Basics & Top-K](/chapters/heap-basics-top-k)
