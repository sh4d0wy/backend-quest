---
title: Variable-Size Sliding Window
slug: variable-size-sliding-window
category: dsa-sliding-window
order: 2
must: true
xp: 20
summary: Grow a window with a right pointer and shrink it with a left pointer to keep a condition valid, finding the longest or shortest valid subarray in O(n).
readingMinutes: 15
exercises: []
---

## TL;DR

- A **variable-size window** `[left, right]` expands by moving `right` and shrinks by moving `left`, so the window always (or at the moment you record) satisfies a condition.
- Two flavours: **longest valid** window (expand always, shrink only while invalid) and **shortest valid** window (expand until valid, then shrink while still valid).
- Each pointer only moves forward, so the total work is O(n) even though there is a loop inside a loop.
- You need a cheap way to know "is the window valid?": a running sum, a count map, or a counter of distinct/needed letters.
- Works on arrays of non-negative numbers and on strings. With negative numbers the condition is no longer monotonic and you usually need [prefix sums](/chapters/prefix-sums-and-products) with a hash map instead.

## Intuition

Picture a caterpillar. The head (`right`) stretches forward to eat more. When the caterpillar has eaten something it cannot hold (a repeated letter, a sum that is too big), the tail (`left`) pulls in until things are fine again. The caterpillar never moves backwards, so each element is touched at most twice.

The trick that makes this correct is **monotonicity**: if a window is valid, shrinking it keeps it valid (for "at most" conditions), or if a window is invalid, growing it keeps it invalid. Then there is never a reason to move a pointer backwards.

## How it works

Worked example, longest substring without repeating characters, `s = "abcabcbb"`:

```text
right=0 'a'  window "a"    ok          best=1
right=1 'b'  window "ab"   ok          best=2
right=2 'c'  window "abc"  ok          best=3
right=3 'a'  "abca" repeat -> move left past first 'a' -> "bca"   best=3
right=4 'b'  "bcab" repeat -> "cab"
right=5 'c'  -> "abc"
right=6 'b'  "abcb" repeat -> "cb"
right=7 'b'  "cbb" repeat -> "b"
answer 3
```

```mermaid
flowchart TD
  S["left = 0, right = 0, empty state"] --> E["Add s[right] to state"]
  E --> V{"Window invalid?"}
  V -- yes --> SH["Remove s[left] from state, left++"]
  SH --> V
  V -- no --> R["Record best, e.g. right - left + 1"]
  R --> N{"right at end?"}
  N -- no --> I["right++"] --> E
  N -- yes --> D["Return best"]
```

*Figure: expand right every step, shrink left while the window is invalid, record after the window is valid.*

### Longest vs shortest

- **Longest valid** (Longest Substring Without Repeating Characters, Longest Repeating Character Replacement): shrink while invalid, then record `right - left + 1`.
- **Shortest valid** (Minimum Size Subarray Sum, Minimum Window Substring): record *inside* the shrink loop, `while (valid) { record; remove s[left]; left++ }`.

Longest Repeating Character Replacement shows how to define validity: a window is valid if `windowSize - maxFreq <= k` (the letters that are not the most common one can all be replaced). A well known simplification never decreases `maxFreq` when shrinking, because only a larger `maxFreq` can produce a larger answer.

Best Time to Buy and Sell Stock can be seen as a window too: `left` is the buy day, and whenever `prices[right] < prices[left]` the window restarts at `right`.

Minimum Window Substring tracks `need` (counts required) and a `have` counter of how many distinct needed letters are fully satisfied, so validity is an O(1) check instead of comparing maps.

## Template

```js
// Longest valid window (here: no repeated characters)
function longestUnique(s) {
  const seen = new Map();            // char -> count in window
  let left = 0, best = 0;
  for (let right = 0; right < s.length; right++) {
    seen.set(s[right], (seen.get(s[right]) ?? 0) + 1);
    while (seen.get(s[right]) > 1) { // invalid: shrink
      seen.set(s[left], seen.get(s[left]) - 1);
      left++;
    }
    best = Math.max(best, right - left + 1);
  }
  return best;
}

// Shortest valid window (here: sum >= target, non-negative numbers)
function minSubarrayLen(target, nums) {
  let left = 0, sum = 0, best = Infinity;
  for (let right = 0; right < nums.length; right++) {
    sum += nums[right];
    while (sum >= target) {          // valid: try to shrink
      best = Math.min(best, right - left + 1);
      sum -= nums[left++];
    }
  }
  return best === Infinity ? 0 : best;
}
```

## Complexity

- **Time**: O(n). `right` moves n times, `left` moves at most n times in total, so the inner `while` is amortized O(1) per step.
- **Space**: O(1) for a sum; O(min(n, alphabet)) for a map of counts.
- Brute force checks every pair `(i, j)`: O(n²) (or O(n³) if validity is recomputed). Say this first, then fix it.

## Recognizing the pattern

Signals:

- "longest/shortest/smallest **contiguous** subarray or substring such that...".
- Conditions like "at most k distinct", "no repeats", "sum at least target", "contains all characters of t".
- Input is non-negative numbers or a string, so growing a window moves the condition in one direction.

Look-alikes:

- Fixed length asked: [fixed-size window](/chapters/fixed-size-sliding-window).
- Array contains **negative numbers** and asks for a sum equal to k: the window is not monotonic; use prefix sums plus a hash map.
- "Subsequence" or "any pairs": not contiguous, so not a window (maybe [two pointers](/chapters/two-pointers-opposite-ends) or DP).

## Common pitfalls

- Recording the answer at the wrong moment (before shrinking for "longest", outside the loop for "shortest").
- Forgetting to remove `s[left]` from the state when moving `left`.
- Returning `Infinity` when no window exists; decide on `0` or `-1` and handle it.
- Using `if` instead of `while` for shrinking: one removal may not restore validity.
- Empty string or `target` larger than the sum of the whole array.
- Comparing two maps at every step; keep a counter such as `have/need` for O(1) validity.
- Window length is `right - left + 1`, not `right - left`.

## Interview talking points

- Brute force: all O(n²) substrings, each checked in O(n) or O(1). State it, then say "adjacent windows share most of their content".
- Explain the two pointers as a window and why each pointer only moves forward (monotonic condition), giving O(n) total.
- Say what state you maintain and that adding/removing one element updates it in O(1).
- Explain whether you record before or after shrinking, and why (longest vs shortest).
- Name the limit: negative numbers break it; mention prefix sums as the alternative.
- Walk one small example aloud, writing `left`, `right`, and the state.

## Further reading

- [Fixed-Size Sliding Window](/chapters/fixed-size-sliding-window), the previous topic.
- [Hash Maps & Sets](/chapters/hash-maps-and-sets) for the count maps used as window state.
- [Prefix Sums & Products](/chapters/prefix-sums-and-products) for when windows fail (negatives).
