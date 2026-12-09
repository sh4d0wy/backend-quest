---
title: Merge Intervals Pattern
slug: merge-intervals-pattern
category: dsa-intervals
order: 1
must: true
xp: 20
summary: Sort intervals by start and sweep once to merge overlaps, insert a new interval, or remove the fewest to eliminate overlap.
readingMinutes: 13
exercises: []
---

## TL;DR

- An **interval** is `[start, end]`. Most interval problems become easy once you **sort by start** and then compare each interval only to the **last one you kept**.
- Two intervals `a` (earlier start) and `b` overlap when `b.start <= a.end`. Merging gives `[a.start, max(a.end, b.end)]`.
- Sort is O(n log n); the sweep is O(n). The sort dominates.
- Insert Interval needs no sort when the input is already sorted: three phases (before, overlapping, after).
- Non-overlapping Intervals (remove the fewest): **sort by end** and greedily keep the interval that ends earliest.
- Always clarify: are touching intervals like `[1,2]` and `[2,3]` overlapping? (Merge Intervals says yes; Meeting Rooms says no conflict if one starts when the other ends.)

## Intuition

Picture meetings on a calendar. If they are listed in random order, to know whether two overlap you would compare every pair, O(n^2). If they are sorted by start time, then any interval that could overlap the current one is **already adjacent**: once you see a start beyond the current end, nothing later can touch it either.

## Overlap rule

For sorted `a` then `b` (so `a.start <= b.start`):

```mermaid
graph TD
    A["Compare b with last merged interval a"] --> B{"b.start <= a.end ?"}
    B -->|yes: overlap| C["a.end = max(a.end, b.end)"]
    B -->|no: gap| D["Push b as a new interval"]
```

*Figure: the one-pass merge decision for each interval after sorting by start.*

The `max` matters: `b` can be entirely inside `a` (`[1,10]` and `[2,3]`), in which case the end must stay 10.

## Worked example: Merge Intervals

Input `[[8,10],[1,3],[2,6],[15,18]]`. Sorted: `[1,3],[2,6],[8,10],[15,18]`.

| next | last merged | action | result so far |
|------|-------------|--------|---------------|
| [1,3] | none | push | [1,3] |
| [2,6] | [1,3] | 2 <= 3, end = max(3,6) | [1,6] |
| [8,10] | [1,6] | 8 > 6, push | [1,6],[8,10] |
| [15,18] | [8,10] | 15 > 10, push | [1,6],[8,10],[15,18] |

## Variations

- **Meeting Rooms** (can one person attend all?): sort by start; if any `next.start < prev.end`, return false.
- **Summary Ranges**: the input is a sorted list of integers, not intervals; group consecutive runs where `nums[i] === nums[i-1] + 1`. Same "extend the current range" idea.
- **Insert Interval** into a sorted, non-overlapping list: (1) copy all intervals ending before the new one starts; (2) merge everything that overlaps with the new one, tracking min start and max end; (3) copy the rest. O(n), no sort.
- **Non-overlapping Intervals** (minimum removals): sort by **end**. Keep an interval if it starts at or after the last kept end; otherwise it overlaps and you remove it (count++). Removing the one that ends later is the safe choice, since the earlier end leaves the most room (an exchange argument, see [Greedy](/chapters/greedy-choice-and-exchange)).

## Template

```js
function merge(intervals) {
  intervals.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of intervals) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

function insert(intervals, newIv) {
  const out = [];
  let i = 0;
  while (i < intervals.length && intervals[i][1] < newIv[0]) out.push(intervals[i++]);
  while (i < intervals.length && intervals[i][0] <= newIv[1]) {
    newIv = [Math.min(newIv[0], intervals[i][0]), Math.max(newIv[1], intervals[i][1])];
    i++;
  }
  out.push(newIv);
  while (i < intervals.length) out.push(intervals[i++]);
  return out;
}

function eraseOverlapIntervals(intervals) {
  intervals.sort((a, b) => a[1] - b[1]);   // by END
  let removed = 0, end = -Infinity;
  for (const [s, e] of intervals) {
    if (s >= end) end = e;      // keep it
    else removed++;             // overlaps: drop it
  }
  return removed;
}

function canAttendMeetings(intervals) {
  intervals.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < intervals.length; i++)
    if (intervals[i][0] < intervals[i - 1][1]) return false;
  return true;
}
```

## Complexity

- **Time:** O(n log n) for the sort; the sweep is O(n). Insert Interval on sorted input is O(n).
- **Space:** O(n) for the output (O(1) extra if you may modify in place).
- JavaScript's `sort` with no comparator compares elements as strings, so `[10, 9, 1].sort()` gives `[1, 10, 9]`. **Always pass a numeric comparator.**

## Recognizing the pattern

- The input is a list of ranges (meetings, bookings, time spans) and the question is about overlap, merging, gaps, or "how many to remove".
- Words: "overlapping", "merge", "schedule", "conflict", "free time".
- Look-alikes: "how many rooms are needed at once" is a counting problem, handled with a heap or sweep line, see [Interval Scheduling & Sweep Line](/chapters/interval-scheduling-sweep). Maximum overlap is not a merge.

## Common pitfalls

- Not sorting, or sorting by the wrong key (start for merge, end for fewest removals).
- Comparing against the previous *input* interval instead of the last *merged* one.
- Forgetting `Math.max` for the end (contained intervals).
- Off-by-one on touching intervals (`<` vs `<=`); ask the interviewer.
- Mutating the input array when the caller does not expect it.

## Interview talking points

- "If I sort by start time, overlapping intervals become adjacent, so one pass is enough. Total O(n log n)."
- Brute force: compare all pairs, O(n^2). The sort turns a global problem into a local one.
- For fewest removals: explain sorting by end time and why it is safe (the earliest-ending interval leaves the most room).
- Mention that Insert Interval avoids the sort because the input is already sorted.
- Say how you treat touching intervals and confirm.

## Further reading

- [Interval Scheduling & Sweep Line](/chapters/interval-scheduling-sweep)
- [Greedy: Local Choice & Exchange Argument](/chapters/greedy-choice-and-exchange)
- NeetCode "Intervals" playlist.
