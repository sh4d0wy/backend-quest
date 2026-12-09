---
title: "Two Pointers: 3Sum & K-Sum"
slug: two-pointers-k-sum
category: dsa-two-pointers
order: 2
must: true
xp: 20
summary: Reduce 3Sum and k-sum to 2-sum by sorting, fixing elements, and sweeping two pointers while skipping duplicates.
readingMinutes: 14
exercises: []
---

## TL;DR

- **3Sum**: find all unique triplets that add to a target (usually 0). Sort, fix one element `a[i]`, then run [opposite-ends two pointers](/chapters/two-pointers-opposite-ends) on the rest for `-a[i]`. Time `O(n^2)`.
- The hard part is **uniqueness**: skip repeated values for `i`, and after finding a triplet skip repeated values for `l` and `r`. Sorting makes duplicates adjacent.
- **k-sum** generalizes: fix `k - 2` elements with nested loops (or recursion), finish with two pointers. Time `O(n^(k-1))`.
- **3Sum Closest** is the same loop but tracks the best sum seen instead of exact matches.
- Add **early exits** (smallest possible sum already above target) as an optimization, not as the basis of correctness.

## Intuition

Two-sum on a sorted array costs `O(n)` with two pointers. 3Sum is "for each `x`, solve two-sum for `target - x`", so it costs `n * O(n) = O(n^2)`. The naive approach, three nested loops, is `O(n^3)`. Sorting costs `O(n log n)`, which is dwarfed by the `O(n^2)` main loop, so it is free.

## How it works step by step

Find all unique triplets with sum 0 in `[-1, 0, 1, 2, -1, -4]`.

1. Sort: `[-4, -1, -1, 0, 1, 2]`.
2. `i = 0 (-4)`: need two numbers summing to `4` in `[-1, -1, 0, 1, 2]` (`l=1`, `r=5`): `-1 + 2 = 1 < 4`, `l++`... no pair reaches 4. Move on.
3. `i = 1 (-1)`: need `1`. `l=2 (-1)`, `r=5 (2)`: sum 1, found `[-1, -1, 2]`. Skip duplicates of `l` and `r`, then `l=3 (0)`, `r=4 (1)`: sum 1, found `[-1, 0, 1]`. Pointers cross.
4. `i = 2 (-1)`: same value as `a[1]`, skip (it would repeat the triplets above).
5. `i = 3 (0)`: need `0` with `l=4`, `r=5`: `1 + 2 = 3 > 0`, `r--`, done.
6. Result: `[[-1, -1, 2], [-1, 0, 1]]`.

```mermaid
graph TD
    A["sort the array"] --> B["for each i (skip duplicate values)"]
    B --> C["l = i + 1, r = n - 1"]
    C --> D{"l < r?"}
    D -- no --> B
    D -- yes --> E{"a[i] + a[l] + a[r] vs 0"}
    E -- "== 0" --> F["record; skip duplicate l and r; l++, r--"]
    E -- "< 0" --> G["l++"]
    E -- "> 0" --> H["r--"]
    F --> D
    G --> D
    H --> D
```

*Figure: 3Sum as a loop over a fixed element wrapping a two-pointer sweep. Duplicate skipping happens at all three positions.*

### Template: 3Sum

```js
function threeSum(nums) {
  const a = [...nums].sort((x, y) => x - y);   // copy: don't mutate the caller's array
  const res = [];
  for (let i = 0; i < a.length - 2; i++) {
    if (a[i] > 0) break;                        // smallest is positive: no triplet can reach 0
    if (i > 0 && a[i] === a[i - 1]) continue;   // skip duplicate first element
    let l = i + 1, r = a.length - 1;
    while (l < r) {
      const sum = a[i] + a[l] + a[r];
      if (sum < 0) l++;
      else if (sum > 0) r--;
      else {
        res.push([a[i], a[l], a[r]]);
        l++; r--;
        while (l < r && a[l] === a[l - 1]) l++; // skip duplicate second element
        while (l < r && a[r] === a[r + 1]) r--; // skip duplicate third element
      }
    }
  }
  return res;
}
```

The `a[i] > 0` break is valid for a target of `0` only. With a general target, the equivalent early exit depends on signs; leave it out if unsure.

### Variation: closest sum

Keep `best` (the sum with the smallest `|sum - target|`). Same loops; no duplicate-skipping is required for correctness (duplicates only repeat work). Move `l` when `sum < target`, `r` when `sum > target`, and return immediately on an exact match.

```js
function threeSumClosest(nums, target) {
  const a = [...nums].sort((x, y) => x - y);
  let best = a[0] + a[1] + a[2];
  for (let i = 0; i < a.length - 2; i++) {
    let l = i + 1, r = a.length - 1;
    while (l < r) {
      const sum = a[i] + a[l] + a[r];
      if (Math.abs(sum - target) < Math.abs(best - target)) best = sum;
      if (sum === target) return sum;
      if (sum < target) l++; else r--;
    }
  }
  return best;
}
```

## Generalizing to k-sum

For `kSum(sorted, target, k)`: if `k === 2`, run two pointers; otherwise loop over `i`, skip duplicates, and recurse with `kSum(rest after i, target - a[i], k - 1)`. Each added level multiplies the cost by `n`, hence `O(n^(k-1))`.

```js
function kSum(a, target, k, start = 0) {
  const res = [];
  if (k === 2) {
    let l = start, r = a.length - 1;
    while (l < r) {
      const sum = a[l] + a[r];
      if (sum < target) l++;
      else if (sum > target) r--;
      else {
        res.push([a[l], a[r]]);
        l++; r--;
        while (l < r && a[l] === a[l - 1]) l++;
        while (l < r && a[r] === a[r + 1]) r--;
      }
    }
    return res;
  }
  for (let i = start; i < a.length - k + 1; i++) {
    if (i > start && a[i] === a[i - 1]) continue;
    for (const rest of kSum(a, target - a[i], k - 1, i + 1)) res.push([a[i], ...rest]);
  }
  return res;
}
// usage: kSum([...nums].sort((x, y) => x - y), target, 4)
```

## Complexity

- **3Sum**: sort `O(n log n)` plus `n` sweeps of `O(n)` each: `O(n^2)` time. Space `O(1)` extra, or `O(log n)` to `O(n)` depending on the sort, excluding the output.
- **k-sum**: `O(n^(k-1))` time; `O(k)` recursion depth.
- The output can itself contain up to `O(n^2)` triplets, so `O(n^2)` is optimal in the worst case for listing them.
- Alternative for 3Sum: a hash set per `i` is also `O(n^2)` but needs `O(n)` space and more awkward deduplication; the sorted version is the standard answer.

## Recognizing the pattern

Signals:

- "Find all **unique** triplets / quadruplets that sum to X."
- "Closest sum to target" among a few chosen elements.
- Order of elements in the input is irrelevant (you may sort), and indices are not required in the answer.

Look-alikes:

- "Return the **indices**" of a pair: a [hash map](/chapters/hash-maps-and-sets) on the unsorted array keeps indices.
- "Count subarrays with sum `k`" is about *contiguous* ranges, so use [prefix sums](/chapters/prefix-sums-and-products); 3Sum picks *arbitrary* elements.
- Large `k` (5+) is a sign you misread the problem, or it is a subset-sum / [backtracking](/chapters/subsets-combinations-permutations) problem.

## Common pitfalls

- **Duplicate triplets**: forgetting any of the three skips. Remember the order: compare with the *previous* element, and only skip after a match for `l` and `r`.
- **Skipping `i` incorrectly**: the check is `a[i] === a[i - 1]` (previous), not `a[i + 1]`, which would skip valid triplets like `[-1, -1, 2]`.
- **Skipping `l`/`r` before processing** instead of after a match.
- **Fewer than 3 elements**: return `[]` (loop bound `i < n - 2` handles it).
- **Not sorting** or sorting with the default comparator (string order). Use `(x, y) => x - y`.
- **Overflow in `k-sum`**: sums stay under `2^53` for normal constraints; mention it for big values.
- **Mutating the input** with `sort`; copy if required.
- **Closest sum with `Infinity` initial best** can give `NaN` comparisons; initialize from real elements.

## Interview talking points

- Brute force: "Three nested loops is `O(n^3)`, and dedupe needs a set of triplets."
- Insight: "Sorted, fixing one element reduces it to two-sum, which two pointers solves in `O(n)`, so total `O(n^2)`."
- Explain uniqueness aloud: "Sorting puts equal values together, so I skip a value if it equals the one before it at the same position of the triplet."
- Justify sorting cost: "`O(n log n)` is dominated by `O(n^2)`."
- Say the generalization: "For 4Sum it is two nested loops plus two pointers, `O(n^3)`."
- Mention the memory trade-off compared to the hash-set version, and that the output size bounds the best possible time.

## Further reading

- [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends): the building block.
- [Sorting Basics](/chapters/sorting-basics): why sorting first is cheap.
- [Recursion Basics](/chapters/recursion-basics): the recursive k-sum structure.
- [Hash Maps & Sets](/chapters/hash-maps-and-sets): the unsorted two-sum alternative.
