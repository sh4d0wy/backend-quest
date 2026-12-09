---
title: "DP: Sequences, Strings & Partitions"
slug: dp-sequence-and-partition
category: dsa-1d-dp
order: 3
must: false
xp: 10
summary: 1-D DP over a sequence or string, such as longest increasing subsequence, palindromic substrings, word break and subset-sum partition.
readingMinutes: 18
exercises: []
---

## TL;DR

- These problems still use a 1-D array, but a transition may look at **all earlier positions** (`for j < i`) or **expand from a centre**, so time is often O(n²).
- **Longest Increasing Subsequence (LIS)**: `dp[i]` = longest increasing subsequence **ending at** `i`; `dp[i] = 1 + max(dp[j])` for `j < i` with `nums[j] < nums[i]`. O(n²), or O(n log n) with binary search ("tails" array).
- **Word Break / partition into valid pieces**: `dp[i]` = "the first `i` characters can be split into valid words"; try every `j < i`.
- **Subset sum / Partition Equal Subset Sum**: `dp[s]` = "some subset sums to `s`"; iterate `s` **downwards** so each item is used once.
- **Palindromes**: expand around each centre (O(n²), O(1) space), or DP on substrings.

## Pattern: "ending at i" (LIS)

When the answer is a subsequence (not contiguous), the state is usually "**best subsequence that ends exactly at `i`**", and the final answer is the max over all `i`.

`nums = [10, 9, 2, 5, 3, 7, 101, 18]`: `dp = [1,1,1,2,2,3,4,4]`, answer 4 (for example 2, 3, 7, 18).

```js
function lengthOfLIS(nums) {                 // O(n^2)
  const dp = Array(nums.length).fill(1);
  let best = 1;
  for (let i = 1; i < nums.length; i++) {
    for (let j = 0; j < i; j++)
      if (nums[j] < nums[i]) dp[i] = Math.max(dp[i], dp[j] + 1);
    best = Math.max(best, dp[i]);
  }
  return nums.length ? best : 0;
}

// O(n log n): tails[k] = smallest possible tail of an increasing subsequence of length k+1
function lengthOfLISFast(nums) {
  const tails = [];
  for (const x of nums) {
    let lo = 0, hi = tails.length;           // first index with tails[idx] >= x
    while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < x) lo = m + 1; else hi = m; }
    tails[lo] = x;                            // replace or append
  }
  return tails.length;                        // length is right; tails itself is not the subsequence
}
```

```mermaid
flowchart LR
  J["dp[j] for every j before i"] -- "if nums[j] less than nums[i]" --> I["dp[i] = 1 + max of those"]
```

*Figure: dp[i] looks back at every earlier element that can precede nums[i] in an increasing run.*

`Is Subsequence` is the easy cousin: two pointers (advance `j` in `s` whenever `s[j] === t[i]`), no DP needed.

## Pattern: partition into valid pieces (Word Break)

`dp[i]` = true if `s[0..i)` can be segmented. `dp[0] = true` (empty prefix). `dp[i]` is true if some `j < i` has `dp[j]` true **and** `s.slice(j, i)` is in the dictionary.

```js
function wordBreak(s, wordDict) {
  const words = new Set(wordDict);
  const dp = Array(s.length + 1).fill(false);
  dp[0] = true;
  for (let i = 1; i <= s.length; i++)
    for (let j = 0; j < i; j++)
      if (dp[j] && words.has(s.slice(j, i))) { dp[i] = true; break; }
  return dp[s.length];
}
```

`s = "leetcode"`, words `{leet, code}`: `dp[4]` true (leet), `dp[8]` true because `dp[4]` and `"code"` is a word. Time O(n² x cost of slicing), bounded further by only trying `j` where `i - j <= maxWordLength`.

## Pattern: subset sum (Partition Equal Subset Sum)

Can the array be split into two equal-sum halves? Equivalent: is there a subset summing to `total / 2`? If `total` is odd, no.

`dp[s]` = some subset reaches sum `s`. For each number, update sums **from high to low**, so the same number is not used twice (this is 0/1 knapsack in one dimension).

```js
function canPartition(nums) {
  const total = nums.reduce((a, b) => a + b, 0);
  if (total % 2) return false;
  const target = total / 2;
  const dp = Array(target + 1).fill(false);
  dp[0] = true;
  for (const x of nums)
    for (let s = target; s >= x; s--)        // downwards: each item once
      if (dp[s - x]) dp[s] = true;
  return dp[target];
}
```

Going upwards would let `x` be reused (an unbounded knapsack, as in coin change).

## Pattern: palindromic substrings (expand around centre)

Every palindrome has a centre: a character (odd length) or a gap between two characters (even length). Expand outward while the ends match. There are 2n - 1 centres.

```js
function countSubstrings(s) {
  let count = 0;
  const expand = (l, r) => {
    while (l >= 0 && r < s.length && s[l] === s[r]) { count++; l--; r++; }
  };
  for (let i = 0; i < s.length; i++) { expand(i, i); expand(i, i + 1); }
  return count;
}
```

For Longest Palindromic Substring, the same loop records the widest `(l, r)` instead of counting. The DP alternative is `isPal[l][r] = s[l] === s[r] && isPal[l+1][r-1]`, which is 2-D and uses O(n²) space; expansion is shorter and lighter.

```mermaid
graph LR
  C["centre i"] --> E1["compare s[i-1], s[i+1]"]
  E1 --> E2["compare s[i-2], s[i+2]"]
  E2 --> S["stop at first mismatch"]
```

*Figure: expanding outward from a centre until the characters stop matching.*

## Complexity

| Problem | Time | Space |
|---|---|---|
| LIS (DP) | O(n²) | O(n) |
| LIS (tails + binary search) | O(n log n) | O(n) |
| Word Break | O(n² x slice cost) | O(n + dictionary) |
| Subset sum partition | O(n x target) (pseudo-polynomial) | O(target) |
| Palindromic substrings (expand) | O(n²) | O(1) |

"Pseudo-polynomial" means the cost depends on the numeric *value* of the target, not just the input length.

## Recognizing the pattern

Signals: "longest increasing/…subsequence", "can the string be segmented", "split into two groups with equal sum", "number of palindromic substrings", "subset with sum X".

- Contiguous window with a condition: sliding window, not DP.
- Two strings (LCS, edit distance) or a grid: 2-D DP.
- Need to list all partitions: backtracking.
- A *sorted* subset-sum with huge values: different techniques; interviews use small targets.

## Common pitfalls

- Defining LIS `dp[i]` as "best among the first `i`" instead of "ending at `i`", then the recurrence does not work, and forgetting to take the max over all `i`.
- Initializing LIS `dp` to 0 instead of 1 (every element alone is length 1).
- Word Break: missing `dp[0] = true`; slicing inclusive/exclusive errors; not using a `Set` for lookup.
- Subset sum: iterating upwards (reuse), forgetting the odd-total early exit, `target` array sized `target` instead of `target + 1`.
- Palindromes: only expanding from odd centres; even-length ones (`"abba"`) are missed.
- Binary-search LIS: using `<=` vs `<` wrongly (strictly vs non-strictly increasing).

## Interview talking points

- Start with the "ending at i" or "prefix of length i" definition; that sentence is most of the solution.
- LIS: give the O(n²) DP first, then mention the O(n log n) tails improvement and why `tails` is sorted (which allows binary search).
- Subset sum: "this is 0/1 knapsack; I iterate downwards so each element is used at most once."
- Be honest about pseudo-polynomial time.
- Palindromes: contrast expand-around-centre (O(n²) time, O(1) space) with the table DP (O(n²) both) and mention Manacher's O(n) exists but is not expected.
- Always state base cases and the answer's location (`dp[n]` vs max over all `dp[i]`).

## Further reading

- [1-D DP Patterns](/chapters/dp-one-dimensional-patterns) and [DP: Memoization vs Tabulation](/chapters/dp-memoization-vs-tabulation).
- [Knapsack & State-Machine DP](/chapters/dp-knapsack-and-state-machines) for the general knapsack family.
- [String DP: LCS & Edit Distance](/chapters/string-dp-lcs-edit-distance).
- [Binary Search: The Classic](/chapters/binary-search-classic) for the LIS speed-up.
