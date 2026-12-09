---
title: "Two Pointers: Opposite Ends"
slug: two-pointers-opposite-ends
category: dsa-two-pointers
order: 1
must: true
xp: 20
summary: Put one pointer at each end of a sorted or symmetric sequence and move them toward each other to replace nested loops with one pass.
readingMinutes: 16
exercises: []
---

## TL;DR

- Place `left = 0` and `right = n - 1`, then move them **toward each other** based on a rule, until they meet. Each step discards at least one index forever, so the whole scan is **`O(n)`**.
- It works when you can **justify discarding** an end: because the array is **sorted** (Two Sum II), because the structure is **symmetric** (palindromes), or because one side is clearly the limiting factor (Container With Most Water).
- Typical forms: palindrome checks, pair-sum in a sorted array, merging or building results from the **ends** (squares of a sorted array), area/volume problems.
- Space is `O(1)`: only two indices. No hash map needed when the data is sorted.
- The question to ask at every step: "Which pointer can I move without losing the answer, and why?"

## Intuition

Think of two people searching a sorted bookshelf from opposite ends for two books whose page counts add to 500. If the current pair totals too much, the person holding the *thickest* book must move inward: the other person already holds the smallest remaining book, and even that pairing overshoots, so the thick book cannot work with anything. If it totals too little, the person holding the *thinnest* book moves inward by the same argument. Every move rules out a whole row of pairs without checking them.

## How it works: pair sum in a sorted array

Find two numbers in a sorted array that add to `target`. Brute force checks all pairs: `O(n^2)`.

Worked example: `a = [1, 3, 4, 6, 9]`, `target = 10`.

1. `l=0 (1)`, `r=4 (9)`: sum 10. Found.

Another: `a = [2, 7, 11, 15]`, `target = 9`.

1. `l=0 (2)`, `r=3 (15)`: sum 17 > 9. Too big; the `15` cannot pair with any element (the smallest left element `2` already overshoots). `r--`.
2. `l=0 (2)`, `r=2 (11)`: 13 > 9. `r--`.
3. `l=0 (2)`, `r=1 (7)`: 9. Found.

```mermaid
graph TD
    A["l = 0, r = n - 1"] --> B{"l < r?"}
    B -- no --> Z["no answer"]
    B -- yes --> C{"compare a[l] + a[r] with target"}
    C -- "equal" --> D["return answer"]
    C -- "too small" --> E["l++ (need a bigger value)"]
    C -- "too big" --> F["r-- (need a smaller value)"]
    E --> B
    F --> B
```

*Figure: The decision loop. Sortedness lets us choose which pointer to move, and each move discards one candidate.*

### Template

```js
function twoSumSorted(a, target) {
  let l = 0, r = a.length - 1;
  while (l < r) {
    const sum = a[l] + a[r];
    if (sum === target) return [l, r];     // add +1 if the problem uses 1-based indices
    if (sum < target) l++;                 // need a larger sum
    else r--;                              // need a smaller sum
  }
  return [];
}
```

## Pattern 1: symmetric checks (palindromes)

A palindrome reads the same from both ends. Compare `s[l]` and `s[r]`, move inward; any mismatch means false. For "ignore non-alphanumerics", skip those characters with inner loops.

```js
function isPalindrome(s) {
  let l = 0, r = s.length - 1;
  const isAlnum = (c) => /[a-z0-9]/i.test(c);
  while (l < r) {
    while (l < r && !isAlnum(s[l])) l++;
    while (l < r && !isAlnum(s[r])) r--;
    if (s[l].toLowerCase() !== s[r].toLowerCase()) return false;
    l++; r--;
  }
  return true;
}
```

**Palindrome with one deletion allowed**: on the *first* mismatch you have two choices, delete the left char or delete the right char. Check whether `s[l+1..r]` or `s[l..r-1]` is a palindrome using a helper; if either is, return true. Still `O(n)`, because the helper runs at most twice.

## Pattern 2: build a result from both ends

Squares of a sorted array that may contain negatives: the largest square is at one of the two ends (a big negative or a big positive). Fill the output **from the back**, comparing `|a[l]|` and `|a[r]|` and taking the larger.

```js
function sortedSquares(a) {
  const out = new Array(a.length);
  let l = 0, r = a.length - 1;
  for (let k = a.length - 1; k >= 0; k--) {
    if (Math.abs(a[l]) > Math.abs(a[r])) { out[k] = a[l] * a[l]; l++; }
    else { out[k] = a[r] * a[r]; r--; }
  }
  return out;
}
```

Merging two sorted arrays in place uses the same instinct with pointers moving **backward** from the ends, writing into the spare space at the back of the first array so nothing unread is overwritten.

## Pattern 3: maximize a quantity (Container With Most Water)

Given bar heights, choose two bars to maximize `min(height) * distance`. Start with the widest pair. The area is limited by the **shorter** bar. Moving the taller bar inward can only shrink the width and cannot raise the limiting height, so it can never help. So move the **shorter** pointer.

```js
function maxArea(h) {
  let l = 0, r = h.length - 1, best = 0;
  while (l < r) {
    best = Math.max(best, Math.min(h[l], h[r]) * (r - l));
    if (h[l] < h[r]) l++; else r--;
  }
  return best;
}
```

## Pattern 4: trapping water (the "limiting side" idea)

Water above a bar is `min(maxLeft, maxRight) - height`. Keep `leftMax` and `rightMax`. Whichever side currently has the *smaller* max is the limiting side, so its water level is already known; handle that side and move its pointer.

```js
function trap(h) {
  let l = 0, r = h.length - 1, leftMax = 0, rightMax = 0, water = 0;
  while (l < r) {
    if (h[l] < h[r]) {
      leftMax = Math.max(leftMax, h[l]);
      water += leftMax - h[l];
      l++;
    } else {
      rightMax = Math.max(rightMax, h[r]);
      water += rightMax - h[r];
      r--;
    }
  }
  return water;
}
```

Why correct: when `h[l] < h[r]`, there is a bar at least as tall as `h[l]` on the right (`h[r]`), so the right side cannot be the limit for position `l`; only `leftMax` matters.

## Complexity

- **Time `O(n)`**: `l` only increases and `r` only decreases, and the loop stops when they meet, so there are at most `n` moves. (Inner skip loops in the palindrome also move the same pointers, so the total stays `O(n)`.)
- **Space `O(1)`** beyond the output. The `sortedSquares` output of size `n` is required by the problem.
- Compare: brute force pairs is `O(n^2)`; hash map is `O(n)` time but `O(n)` space; sorting first then two pointers is `O(n log n)` time, `O(1)` space.

## Recognizing the pattern

Signals:

- The input is **sorted** (or you may sort it) and you need a **pair** meeting a condition.
- "Palindrome", "reverse", "symmetric", "from both ends".
- "Maximize/minimize something that depends on two positions and the distance between them."
- "In place with `O(1)` extra space" on an array.
- Output built largest-first or smallest-first from two sorted ends.

Look-alikes:

- **Unsorted array pair-sum with original indices needed**: sorting loses indices; use a [hash map](/chapters/hash-maps-and-sets).
- **Pointers moving in the same direction** (fast/slow, window) are different: see [Arrays & Strings Essentials](/chapters/arrays-and-strings) for read/write pointers and the [sliding window](/chapters/variable-size-sliding-window) chapters.
- **Three or more elements**: fix one and use two pointers for the rest, see [3Sum & K-Sum](/chapters/two-pointers-k-sum).

## Common pitfalls

- **`l <= r` vs `l < r`**: for pairs you need two *different* elements, so use `<`. For palindromes either works, since the middle char matches itself.
- **Moving the wrong pointer**: always be able to explain why that move cannot lose the answer.
- **Not sorted**: the sum rule only works on sorted data.
- **Empty or one-element input**: the loop simply does not run; return the right default.
- **Skipping characters** in palindromes: guard the inner loops with `l < r` so they cannot cross.
- **Case and unicode** in palindromes: normalize case; clarify the alphabet.
- **1-based vs 0-based** answers in problem statements.
- **Mutating** when the problem asks for a new array.

## Interview talking points

- Brute force: "All pairs is `O(n^2)`."
- Observation: "Because it is sorted, if the sum is too big, the right element is too large for *every* remaining left element, so I can discard it."
- Optimization: "Two pointers gives `O(n)` time and `O(1)` space."
- Compare with the hash-map solution: same time, more memory, but works on unsorted data and preserves indices.
- For optimization problems, state the **discard argument** out loud (why the shorter bar can be dropped, why the limiting side is known).
- Run edge cases: empty, one element, all equal, negatives, answer at the extremes.

## Further reading

- [Two Pointers: 3Sum & K-Sum](/chapters/two-pointers-k-sum): the next step.
- [Hash Maps & Sets](/chapters/hash-maps-and-sets): the unsorted alternative.
- [Sorting Basics](/chapters/sorting-basics): when to sort first.
- [Binary Search: The Classic](/chapters/binary-search-classic): another way to exploit sorted order.
