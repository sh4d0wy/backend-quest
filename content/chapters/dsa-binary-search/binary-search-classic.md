---
title: "Binary Search: The Classic"
slug: binary-search-classic
category: dsa-binary-search
order: 1
must: true
xp: 20
summary: Find a target in a sorted sequence by repeatedly halving the search range, in O(log n), and extend it to 2D matrices and sorted time series.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Binary search** finds a value in a **sorted** sequence by comparing with the middle and discarding the half that cannot contain the answer: O(log n) instead of O(n).
- It is really about a **monotonic yes/no question**: "is `nums[mid]` at or past what I want?" Once you see it that way, "first bad version", "insert position", and "last event before time t" are the same loop.
- Pick one loop shape and stick to it. Two safe ones: closed range `lo <= hi` for exact matches, and half-open "find the first true" for boundary questions.
- Bugs live in the boundaries: `mid` overflow (not an issue in JS numbers, but know it), infinite loops, and off-by-one returns.

## Intuition

Guess a number from 1 to 100 where the friend only says "higher" or "lower". You start at 50, and every answer halves the possibilities: 100 → 50 → 25 → ... → 1 takes about 7 guesses. A million elements take about 20 comparisons. That collapse from linear to logarithmic is the whole point.

## How it works

Search for `7` in `[1, 3, 5, 7, 9, 11]`:

```text
lo=0 hi=5 mid=2 nums[2]=5  < 7 -> lo=3
lo=3 hi=5 mid=4 nums[4]=9  > 7 -> hi=3
lo=3 hi=3 mid=3 nums[3]=7  == 7 -> found, index 3
```

```mermaid
flowchart TD
  A["lo = 0, hi = n - 1"] --> B{"lo <= hi?"}
  B -- no --> N["Not found: return -1 (or lo as insert position)"]
  B -- yes --> C["mid = lo + floor((hi - lo) / 2)"]
  C --> D{"Compare nums[mid] with target"}
  D -- equal --> F["Return mid"]
  D -- "less" --> L["lo = mid + 1"]
  D -- "greater" --> H["hi = mid - 1"]
  L --> B
  H --> B
```

*Figure: each step compares with the middle and discards one half until the range is empty.*

### The "first true" form (boundaries)

Many problems ask for a boundary, not equality. Define a predicate that is `false false false true true true` along the array and find the first `true`:

- **First Bad Version**: `isBad(v)` flips from false to true once.
- **Search Insert Position**: first index with `nums[i] >= target`. If none, the answer is `n`.
- **Time Based Key-Value Store**: timestamps for a key are appended in increasing order; `get(key, t)` wants the last timestamp `<= t`, i.e. the first one `> t`, minus one.

For a half-open range `[lo, hi)` where `hi = n` is a valid "answer is beyond the end" result, use `while (lo < hi)`, `hi = mid` when the predicate is true, `lo = mid + 1` otherwise. When the loop ends `lo === hi` is the first true.

### 2D matrix

Search a 2D Matrix (rows sorted, each row starts above the last row's end) is one flattened sorted array: treat index `i` in `0..m*n-1` as `row = floor(i / n)`, `col = i % n`.

## Template

```js
// Exact match, closed range
function binarySearch(nums, target) {
  let lo = 0, hi = nums.length - 1;
  while (lo <= hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (nums[mid] === target) return mid;
    if (nums[mid] < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// First index where predicate is true, half-open [lo, hi)
function firstTrue(n, pred) {
  let lo = 0, hi = n;                  // hi = n means "none is true"
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (pred(mid)) hi = mid;           // mid might be the answer: keep it
    else lo = mid + 1;
  }
  return lo;
}

// Search in a 2D matrix as a flat array
function searchMatrix(matrix, target) {
  const m = matrix.length, n = m ? matrix[0].length : 0;
  const i = firstTrue(m * n, k => matrix[Math.floor(k / n)][k % n] >= target);
  return i < m * n && matrix[Math.floor(i / n)][i % n] === target;
}
```

## Complexity

- **Time**: O(log n). The range halves every iteration, so at most `log2(n) + 1` iterations.
- **Space**: O(1) iterative (recursion would use O(log n) stack).
- 2D matrix: O(log(m·n)).
- Precondition: the data must be sorted. Sorting first costs O(n log n), which is not worth it for a single search; a linear scan wins.

## Recognizing the pattern

Signals:

- "Sorted array", "sorted matrix", "find the first/last/insert position".
- A target complexity of O(log n) in the statement.
- A boolean function that flips exactly once as the input grows (versions, timestamps).

Look-alikes:

- Unsorted data with a lookup: a [hash map](/chapters/hash-maps-and-sets) is O(1).
- Sorted pair-sum: [two pointers](/chapters/two-pointers-opposite-ends) is O(n) and simpler.
- Sorted but rotated: [rotated search](/chapters/rotated-sorted-array-search).
- Minimizing a value where feasibility is monotonic: [binary search on the answer](/chapters/binary-search-on-answer).

## Common pitfalls

- **Infinite loop**: with `lo < hi`, using `lo = mid` (no `+1`) can loop forever; `mid` rounds down.
- `while (lo < hi)` combined with `hi = n - 1` skips the last element; keep the pair of conventions consistent.
- `(lo + hi) / 2` is a fractional number in JS; use `Math.floor` or `>> 1` (and `lo + (hi - lo) / 2` in languages with 32-bit overflow).
- Empty array: `hi = -1`, the loop never runs; return `-1`.
- Duplicates: plain search may return any matching index; for first/last occurrence use the boundary form.
- Returning `lo` vs `-1`: insert position wants `lo`, search wants `-1`.
- Binary search on a linked list is pointless (no O(1) random access).

## Interview talking points

- Start with linear scan O(n), then "the data is sorted, so one comparison can eliminate half".
- State the **invariant** out loud, e.g. "if the target exists, it is within `[lo, hi]`".
- Say which convention you use (closed vs half-open) and why the loop terminates (the range shrinks every iteration).
- Test with: empty, one element, target smaller than all, larger than all, duplicates.
- Mention the generalization: it works on any monotonic predicate, not just arrays.
- Trade-off: needs sorted data and random access; the up-front sort is O(n log n).

## Further reading

- [Binary Search on Rotated Arrays](/chapters/rotated-sorted-array-search), the next topic.
- [Binary Search on the Answer](/chapters/binary-search-on-answer).
- [Sorting Basics](/chapters/sorting-basics).
