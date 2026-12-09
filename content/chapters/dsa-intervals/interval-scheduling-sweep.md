---
title: Interval Scheduling & Sweep Line
slug: interval-scheduling-sweep
category: dsa-intervals
order: 2
must: false
xp: 10
summary: Count overlaps or answer interval queries by sorting events and sweeping a line with a heap or counter.
readingMinutes: 11
exercises: []
---

## TL;DR

- **Sweep line**: turn each interval into two **events** (start = +1, end = -1), sort events by time, and walk through them while keeping a running counter. The counter's maximum is the maximum overlap.
- Alternative: sort by start and keep a **min-heap of end times**. The heap size is the number of rooms currently in use.
- **Two pointers** work for intersecting two sorted interval lists (Interval List Intersections).
- Queries on intervals (Minimum Interval to Include Each Query): sort both, process queries in increasing order, and use a min-heap ordered by interval size.
- Time is O(n log n), dominated by sorting and heap operations.

## Intuition

Slide a vertical line from left to right across the timeline. As it passes a start, one more thing is "active"; as it passes an end, one fewer. At every moment, the number active is the overlap. You only need to look at the moments when something changes: the endpoints.

```mermaid
graph LR
    A["Events: (1,+1) (2,+1) (5,-1) (6,-1)"] --> B["Sort by time"]
    B --> C["Sweep: running count 1, 2, 1, 0"]
    C --> D["Answer = max count = 2"]
```

*Figure: intervals become signed events; the running sum along the sorted events is the overlap.*

## Worked example: Meeting Rooms II

Meetings `[[0,30],[5,10],[15,20]]`. Sort by start; keep a min-heap of end times.

| meeting | heap before (ends) | action | heap after |
|---------|--------------------|--------|------------|
| [0,30] | empty | new room | 30 |
| [5,10] | 30 | 5 < 30: new room | 10, 30 |
| [15,20] | 10, 30 | 15 >= 10: reuse that room (pop 10) | 20, 30 |

The heap never held more than 2 entries, so 2 rooms. For simple counting you can also sort start times and end times separately and use two pointers: when the next start is before the earliest unfinished end, you need another room.

## Sweep with events: Car Pooling

Passengers get on at `from` and off at `to`; capacity is `cap`. Make events `(from, +n)` and `(to, -n)`. At equal times process **drop-offs first**, because someone leaving at stop 5 frees the seat for someone boarding at 5. After each event, if the load exceeds `cap`, return false.

## Two sorted lists: Interval List Intersections

Both lists are sorted and internally disjoint. Use two pointers `i`, `j`. The intersection of `A[i]` and `B[j]` is `[max(starts), min(ends)]` if that is valid (start <= end). Then advance the pointer whose interval **ends first**, since it cannot intersect anything else.

## Queries: Minimum Interval to Include Each Query

For each query `q`, find the smallest-size interval containing it. Sort intervals by start and queries ascending. For each query: push all intervals starting `<= q` into a min-heap keyed by `(size, end)`; pop intervals whose end `< q` (they can never help later queries either, since queries only grow); the top is the answer. Keep original query order with a map.

## Template

```js
// Minimum meeting rooms via event sweep
function minMeetingRooms(intervals) {
  const events = [];
  for (const [s, e] of intervals) { events.push([s, 1], [e, -1]); }
  // ends (-1) sort before starts (+1) at the same time
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, best = 0;
  for (const [, delta] of events) { cur += delta; best = Math.max(best, cur); }
  return best;
}

function carPooling(trips, capacity) {
  const events = [];
  for (const [n, from, to] of trips) events.push([from, n], [to, -n]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // -n before +n at equal time
  let load = 0;
  for (const [, d] of events) { load += d; if (load > capacity) return false; }
  return true;
}

function intervalIntersection(A, B) {
  const out = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    const lo = Math.max(A[i][0], B[j][0]), hi = Math.min(A[i][1], B[j][1]);
    if (lo <= hi) out.push([lo, hi]);
    if (A[i][1] < B[j][1]) i++; else j++;
  }
  return out;
}
```

JavaScript has no built-in heap. In an interview, say "I would use a min-heap here" and either sketch a small `MinHeap` class or ask whether you may assume one; see [Heaps & Priority Queues](/chapters/heap-basics-top-k).

## Complexity

- **Sweep with events:** time O(n log n) for sorting 2n events; space O(n).
- **Heap of end times:** O(n log n) time (each interval pushed/popped once, O(log n) each); space O(n).
- **Two-pointer intersection:** O(m + n) time since each step advances a pointer.
- **Queries:** O((n + q) log n + q log q).

## Recognizing the pattern

- "Minimum number of rooms/platforms/resources", "maximum number of overlapping", "is capacity ever exceeded": sweep line or heap.
- Two sorted lists of ranges and a request for overlaps: two pointers.
- "For each query, find the best interval containing it": offline sort plus heap.
- Look-alikes: merging or removing overlaps (no counting) is [Merge Intervals](/chapters/merge-intervals-pattern).

## Common pitfalls

- Tie-breaking at equal times: end before start for half-open meetings (`[1,5]` then `[5,8]` share no room), but check the problem statement.
- Sorting events with `a - b` on only the time and losing the delta order.
- Forgetting to pop expired intervals from the heap in the query problem.
- Returning answers in sorted-query order instead of the original order.

## Interview talking points

- Explain the event idea: "Only endpoints change the count, so I sort the 2n endpoints and keep a running sum."
- Brute force: for each point count overlaps, O(n^2). Sweep gives O(n log n).
- Compare the two techniques: heap tracks *which* meeting frees up first; the event counter only needs *how many*.
- State your tie-break rule and why.
- If a heap is needed, mention the language does not provide one and describe push/pop costs.

## Further reading

- [Merge Intervals Pattern](/chapters/merge-intervals-pattern)
- [Heaps & Priority Queues](/chapters/heap-basics-top-k)
- NeetCode "Intervals" playlist.
