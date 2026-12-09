---
title: Prefix Sums & Products
slug: prefix-sums-and-products
category: dsa-arrays-hashing
order: 3
must: true
xp: 20
summary: Precompute running sums or products so any range total, or everything-except-me value, is two lookups away.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **prefix sum** array `P` stores `P[i] = a[0] + ... + a[i-1]`. The sum of any range `a[l..r]` is `P[r+1] - P[l]` in `O(1)` after one `O(n)` pass.
- A **prefix product** works the same way. "Product of everything except `a[i]`" is *(product of everything left of `i`)* times *(product of everything right of `i`)*, with no division needed.
- Combine prefix sums with a **hash map** to count subarrays with a target sum in `O(n)`: if `prefix - k` was seen before, a subarray ends here.
- Prefix sums turn "sum of a subarray" from `O(n)` per query into `O(1)`; they are the first tool for any **range query** on static data.
- Keep a dummy `0` at the front of `P` to avoid special-casing ranges that start at index 0.

## Intuition

Imagine an odometer. To know how far you drove between mile marker 40 and mile marker 100, you do not retrace the trip: you subtract two readings. A prefix sum array is that list of odometer readings.

## Prefix sums step by step

For `a = [3, 1, 4, 1, 5]`:

| i | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| `P[i]` | 0 | 3 | 4 | 8 | 9 | 14 |

`P[i]` is the sum of the first `i` elements, so `P[0] = 0`. Sum of `a[1..3]` (that is `1 + 4 + 1 = 6`): `P[4] - P[1] = 9 - 3 = 6`.

```mermaid
graph LR
    A["a: 3 1 4 1 5"] --> B["P: 0 3 4 8 9 14"]
    B --> C["sum l..r = P[r+1] - P[l]"]
```

*Figure: One pass builds the prefix array; every later range sum is a subtraction of two entries.*

```js
function buildPrefix(a) {
  const P = new Array(a.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) P[i + 1] = P[i] + a[i];
  return P;
}
const rangeSum = (P, l, r) => P[r + 1] - P[l];   // inclusive l..r
```

The same idea also computes running totals directly (a running sum is just the prefix array without the leading 0).

## Prefix and suffix products: everything except me

Task: for each `i`, `out[i]` = product of all other elements, **without division** (division breaks on zeros) and in `O(n)`.

For `a = [1, 2, 3, 4]`:

1. Left pass: `out[i]` = product of everything to the left of `i`. `out = [1, 1, 2, 6]`.
2. Right pass: keep a running `right` product from the end and multiply it in. `i=3`: `out[3] = 6 * 1 = 6`, `right = 4`. `i=2`: `out[2] = 2 * 4 = 8`, `right = 12`. `i=1`: `out[1] = 1 * 12 = 12`, `right = 24`. `i=0`: `out[0] = 1 * 24 = 24`.
3. Result: `[24, 12, 8, 6]`.

```js
function productExceptSelf(a) {
  const n = a.length;
  const out = new Array(n).fill(1);
  let left = 1;
  for (let i = 0; i < n; i++) { out[i] = left; left *= a[i]; }
  let right = 1;
  for (let i = n - 1; i >= 0; i--) { out[i] *= right; right *= a[i]; }
  return out;
}
```

The output array does not count as extra space in most statements, so this is `O(1)` extra space.

## Prefix sum + hash map: subarrays with sum k

Count the contiguous subarrays whose sum is exactly `k` (the array may contain negatives, so a sliding window does not work).

Idea: let `prefix` be the running total up to the current index. A subarray ending here has sum `k` if some earlier prefix equals `prefix - k`. So keep a map of *how many times each prefix value has occurred*, and add that count to the answer.

Worked example: `a = [1, 2, 3]`, `k = 3`. Start with `map = {0: 1}` (the empty prefix).

1. `x = 1`: prefix 1. Need `1 - 3 = -2`: none. map `{0:1, 1:1}`.
2. `x = 2`: prefix 3. Need `0`: seen once, so `count = 1` (subarray `[1,2]`). map `{0:1, 1:1, 3:1}`.
3. `x = 3`: prefix 6. Need `3`: seen once, `count = 2` (subarray `[3]`).

```js
function subarraySum(a, k) {
  const seen = new Map([[0, 1]]);   // prefix 0 occurs once: allows subarrays starting at index 0
  let prefix = 0, count = 0;
  for (const x of a) {
    prefix += x;
    count += seen.get(prefix - k) ?? 0;
    seen.set(prefix, (seen.get(prefix) ?? 0) + 1);
  }
  return count;
}
```

Order matters: look up `prefix - k` *before* inserting the current prefix (matters when `k = 0`).

## Complexity

- Build prefix array: `O(n)` time, `O(n)` space. Each range query: `O(1)`. With `q` queries: `O(n + q)` instead of `O(n * q)`.
- Product except self: `O(n)` time, `O(1)` extra space (excluding the output).
- Subarray sum equals `k`: `O(n)` time, `O(n)` space for the map.
- Prefix techniques assume the array is **static**. If updates are interleaved with queries, you need a Fenwick tree or segment tree (beyond this course).

## Recognizing the pattern

Signals:

- "Sum of elements between index `i` and `j`", many queries.
- "Number of subarrays with sum `k`" / "sum divisible by `k`", especially with **negative numbers** (rules out sliding window).
- "Product of all elements except itself", "without using division".
- "Running total", "balance at each step".

Look-alikes:

- Subarrays of all-**non-negative** numbers with sum `>= k` can use a [sliding window](/chapters/variable-size-sliding-window) in `O(1)` space.
- If you only need one aggregate of the entire array, a plain loop is enough.

## Common pitfalls

- **Off-by-one in indexing**: use a length-`n+1` array with `P[0] = 0`, and `P[r+1] - P[l]` for inclusive ranges.
- **Forgetting the empty prefix** `{0: 1}` in the hash map version, which misses subarrays that start at index 0.
- **Inserting before lookup** in the map version (wrong when `k = 0`).
- **Division for product-except-self**: fails with zeros, and some inputs forbid it.
- **Overflow**: JS numbers are exact only up to `2^53 - 1`. Large products can lose precision; note it if constraints are big.
- **Negative zero**: `-0` can show up from `0 * -1`. `Object.is(-0, 0)` is false; `===` treats them equal. Tests that use deep equality may care.
- **Reusing the input array** as the prefix array when the caller expects it unchanged.

## Interview talking points

- Brute force: "Summing each range is `O(n)` per query, so `O(n * q)`."
- Insight: "Differences of running totals give any range, so I precompute once."
- For subarray count: "`sum(l..r) = P[r] - P[l-1]`, so I need earlier prefixes equal to `P[r] - k`; a hash map of prefix counts finds them in `O(1)`."
- State why a sliding window is *not* valid with negative numbers: the sum is no longer monotonic as the window grows.
- Explain the two-pass trick for products and why it avoids division.
- Give space trade-offs: `O(n)` extra array versus a single running variable when you only need the total.

## Further reading

- [Hash Maps & Sets](/chapters/hash-maps-and-sets): the map used in the subarray-sum trick.
- [Arrays & Strings Essentials](/chapters/arrays-and-strings): in-place passes.
- [Variable-Size Sliding Window](/chapters/variable-size-sliding-window): the non-negative alternative.
- Search for "difference array": the inverse technique for range *updates*.
