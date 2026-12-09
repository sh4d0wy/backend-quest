---
title: Fixed-Size Sliding Window
slug: fixed-size-sliding-window
category: dsa-sliding-window
order: 1
must: true
xp: 20
summary: Keep a window of constant length k over a sequence and update its aggregate in O(1) per step by adding the new element and dropping the old one.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **fixed-size sliding window** looks at every contiguous block of exactly `k` elements. Instead of recomputing each block from scratch (O(n·k)), you **slide**: add the element entering on the right, remove the one leaving on the left (O(n)).
- The window keeps a small piece of state: a running sum, a frequency map, or a deque of candidates.
- Use it when the problem says "every subarray/substring of length k", "window of size k", or "permutation/anagram of a fixed word" (the window length is the word length).
- Classic traps: the first window needs special setup, and off-by-one errors on which index leaves the window.

## Intuition

Suppose you want the average temperature of every 3-day stretch in a week. The brute-force way adds three numbers for every stretch. But two neighbouring stretches share two of their three days. Going from days 1-3 to days 2-4 you only *lose* day 1 and *gain* day 4. Reusing the overlap is the whole idea.

```text
nums = [1, 3, 2, 6, -1, 4], k = 3
window [1, 3, 2]   sum = 6
window [3, 2, 6]   sum = 6 - 1 + 6  = 11
window [2, 6, -1]  sum = 11 - 3 + (-1) = 7
window [6, -1, 4]  sum = 7 - 2 + 4  = 9
```

## How it works

1. Build the first window: process indices `0..k-1`, updating your state.
2. For each next index `r` from `k` to `n-1`: add `nums[r]`, remove `nums[r - k]`.
3. After each step the window is `[r-k+1 .. r]`; record the answer (max, min, count, boolean...).

```mermaid
flowchart LR
  A["Build first window of k"] --> B["Record answer"]
  B --> C{"More elements?"}
  C -- yes --> D["Add nums[r], remove nums[r-k]"]
  D --> B
  C -- no --> E["Return best answer"]
```

*Figure: a fixed window is built once, then each step adds one element, removes one, and records the answer.*

### When the state is not just a sum

The state decides how clever you must be:

- **Sum or count**: a single number (Maximum Average Subarray).
- **Frequency map**: add a character on the right (`count[c]++`), remove on the left (`count[c]--`). To compare with a target, track how many letters currently match instead of comparing whole maps each step (Permutation in String).
- **Maximum of the window**: a running value is not enough, because when the max leaves you need the next best. Keep a **deque of indices** whose values are in decreasing order: pop from the back while the new value is bigger, pop from the front when its index leaves the window (Sliding Window Maximum). This is a [monotonic](/chapters/monotonic-stack) structure again.

## Template

```js
// Fixed window of size k: sum version
function maxWindowSum(nums, k) {
  if (k <= 0 || k > nums.length) return null;
  let sum = 0;
  for (let i = 0; i < k; i++) sum += nums[i];   // first window
  let best = sum;
  for (let r = k; r < nums.length; r++) {
    sum += nums[r] - nums[r - k];               // slide by one
    best = Math.max(best, sum);
  }
  return best;
}

// Fixed window with a deque of indices (max of each window)
function windowMaximums(nums, k) {
  const dq = [];            // indices, values decreasing
  let head = 0;             // avoid O(n) shift()
  const out = [];
  for (let r = 0; r < nums.length; r++) {
    while (dq.length > head && nums[dq[dq.length - 1]] <= nums[r]) dq.pop();
    dq.push(r);
    if (dq[head] <= r - k) head++;              // front index left the window
    if (r >= k - 1) out.push(nums[dq[head]]);
  }
  return out;
}
```

## Complexity

- **Time**: O(n). Each element enters the window once and leaves once. The deque version is also O(n): every index is pushed once and popped at most once (amortized).
- **Space**: O(1) for sums; O(k) or O(alphabet) for maps; O(k) for the deque.
- Brute force is O(n·k). When `k` is close to `n/2` that is quadratic, which is the gap the interviewer wants you to close.

## Recognizing the pattern

Signals:

- "contiguous subarray/substring of **length k**" or "every window of size k".
- A fixed pattern length: anagram/permutation of a given string, so the window length equals the pattern length.
- You need an aggregate (sum, max, distinct count) per window.

Look-alikes:

- "Longest/shortest subarray such that..." has no fixed length: use a [variable-size window](/chapters/variable-size-sliding-window).
- "Subsequence" (not contiguous) is not a window.
- Negative numbers are fine for fixed windows (the length is fixed), unlike some variable-window problems.

## Common pitfalls

- **Off-by-one on removal**: the element leaving when `r` arrives is `nums[r - k]`, not `nums[r - k + 1]`.
- Forgetting the **first window** or recording answers before the window is full (`r >= k - 1`).
- `k > n` or `k = 0`: decide what to return and say it out loud.
- Using `Array.shift()` as a deque pop: it is O(n); use an index pointer.
- Comparing two frequency maps every step costs O(alphabet) per step. For lowercase letters that is a constant, but track a `matches` counter if asked to optimize.
- Initializing `best = 0` when all values can be negative; use the first window's value or `-Infinity`.

## Interview talking points

- Start with brute force: "for each start index sum k elements, O(n·k)".
- Spot the waste: "adjacent windows overlap in k-1 elements, so I only need the one that enters and the one that leaves."
- State what you keep (sum, counts, deque) and why it is enough.
- Mention the invariant: after each step the state describes exactly `nums[r-k+1..r]`.
- For window maximum, explain why a plain variable fails (the max can expire) and why a decreasing deque fixes it in amortized O(n).
- Clarify edge cases up front: `k > n`, empty input, negatives.

## Further reading

- [Variable-Size Sliding Window](/chapters/variable-size-sliding-window), the next topic.
- [Monotonic Stack](/chapters/monotonic-stack), the same "keep it ordered" idea behind the deque.
- [Big-O & Complexity Analysis](/chapters/big-o-complexity) for amortized analysis.
