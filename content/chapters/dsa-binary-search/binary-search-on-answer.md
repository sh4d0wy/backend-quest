---
title: Binary Search on the Answer
slug: binary-search-on-answer
category: dsa-binary-search
order: 3
must: false
xp: 10
summary: Binary search over the range of possible answers, using a monotonic feasibility check, to find the minimum or maximum value that satisfies a condition.
readingMinutes: 9
exercises: []
---

## TL;DR

- Sometimes the array is not what you search: you search the **range of possible answers**. Guess a value `x`, test "is `x` feasible?" in O(n), and halve the range.
- It works when feasibility is **monotonic**: if `x` works, every larger `x` works too (for "minimum x that works") or the reverse.
- Recipe: define `lo`/`hi` bounds, write `canDo(x)`, then run the "first true" binary search.
- Cost: O(n · log(range)).
- Median of Two Sorted Arrays is a harder cousin: you binary search on *how many elements to take from the first array* (the partition) instead of a value.

## Intuition

Koko eats bananas from piles at `k` bananas per hour and must finish within `h` hours. Eating faster never hurts: if speed 5 finishes in time, speed 6 does too. So speeds look like `no no no yes yes yes`. We want the first `yes`. We cannot compute it directly, but we can *test* any speed by simulating the hours, and the boundary can be found by binary search without trying every speed.

## How it works

Piles `[3, 6, 7, 11]`, `h = 8`.

1. Range of speeds: `lo = 1`, `hi = max(piles) = 11` (faster than the biggest pile gives no extra benefit).
2. `mid = 6`: hours = 1 + 1 + 2 + 2 = 6 <= 8, feasible, so try smaller: `hi = 6`.
3. `mid = 3`: hours = 1 + 2 + 3 + 4 = 10 > 8, not feasible: `lo = 4`.
4. `mid = 5`: 1 + 2 + 2 + 3 = 8 <= 8: `hi = 5`. `mid = 4`: 1+2+2+3 = 8: `hi = 4`. Done: answer 4.

```mermaid
flowchart TD
  A["Choose lo and hi that surely contain the answer"] --> B{"lo < hi?"}
  B -- no --> Z["Return lo"]
  B -- yes --> C["mid = lo + floor((hi - lo) / 2)"]
  C --> D{"canDo(mid)?"}
  D -- "yes" --> E["hi = mid"]
  D -- "no" --> F["lo = mid + 1"]
  E --> B
  F --> B
```

*Figure: probe a candidate answer with a feasibility check and keep the half where the boundary must be.*

### Median of Two Sorted Arrays, in one paragraph

Instead of merging, binary search the cut position `i` in the smaller array `A`; the cut in `B` is `j = half - i`. A cut is correct when `A[i-1] <= B[j]` and `B[j-1] <= A[i]` (every left element is at most every right element). If `A[i-1] > B[j]` move the cut left, else right. The median comes from the cut's boundary values. This is O(log(min(m, n))). Treat it as a stretch goal.

## Template

```js
// Smallest x in [lo, hi] for which canDo(x) is true (canDo is monotonic)
function minFeasible(lo, hi, canDo) {
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (canDo(mid)) hi = mid;      // mid works: look for something smaller
    else lo = mid + 1;
  }
  return lo;
}

// Koko eating bananas
function minEatingSpeed(piles, h) {
  const hours = k => piles.reduce((t, p) => t + Math.ceil(p / k), 0);
  return minFeasible(1, Math.max(...piles), k => hours(k) <= h);
}
```

For "largest x that works", flip it: `lo = mid` when feasible with `mid = lo + ((hi - lo + 1) >> 1)` (round up to avoid an infinite loop).

## Complexity

- **Time**: O(n · log R), where `R = hi - lo` is the size of the answer range and `n` the cost of one feasibility check.
- **Space**: O(1) besides what `canDo` uses.
- Compared with trying every candidate, O(n · R), this is exponentially fewer probes.

## Recognizing the pattern

Signals:

- "Find the **minimum** value such that..." or "the **maximum** value possible...", with a constraint to satisfy.
- Easy to verify a guess, hard to compute directly (speeds, capacities, days, distances).
- Answer lies in a bounded numeric range.

Look-alikes:

- A sorted array with a target: [classic search](/chapters/binary-search-classic).
- Non-monotonic feasibility (a value works, a larger one fails, a still larger one works): binary search is invalid.
- "Count the ways / best arrangement" often needs [DP](/chapters/dp-one-dimensional-patterns) or [greedy](/chapters/greedy-choice-and-exchange) instead.

## Common pitfalls

- Wrong bounds: `lo` too high skips answers (speed 0 would divide by zero, so start at 1); `hi` too low excludes them.
- Using `Math.floor` instead of `Math.ceil` in the feasibility math (Koko needs whole hours per pile).
- Infinite loop when searching for the maximum and `mid` rounds down.
- Not proving monotonicity. Say it explicitly: "if speed k finishes in time, so does k + 1".
- Large products: sums of big ranges can exceed `Number.MAX_SAFE_INTEGER` in other problems; watch sizes.

## Interview talking points

- Identify the "answer space" and say why it is monotonic. That is 80% of the solution.
- Brute force: try every candidate, O(R · n). Optimization: binary search over candidates, O(log R · n).
- Describe `canDo(x)` separately, including its own complexity, then compose.
- Justify the bounds (smallest and largest sensible answers).
- Be honest about the median problem: it needs the partition idea and careful edge handling; explain the invariant and the sentinels (`-Infinity`/`Infinity`) for empty sides.

## Further reading

- [Binary Search: The Classic](/chapters/binary-search-classic).
- [Binary Search on Rotated Arrays](/chapters/rotated-sorted-array-search).
- [Greedy](/chapters/greedy-choice-and-exchange), often the engine inside `canDo`.
