---
title: Big-O & Complexity Analysis
slug: big-o-complexity
category: dsa-foundations
order: 1
must: true
xp: 20
summary: Describe how running time and memory grow with input size, so you can compare solutions and say why one is better.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Big-O** describes how the work (or memory) of an algorithm *grows* as the input size `n` grows. It ignores constants and small terms: `3n + 10` is just `O(n)`.
- Common classes, from best to worst: `O(1)`, `O(log n)`, `O(n)`, `O(n log n)`, `O(n^2)`, `O(2^n)`, `O(n!)`.
- Count loops: one pass is `O(n)`, a loop inside a loop over the same data is `O(n^2)`, halving the problem each step is `O(log n)`.
- Always state **time and space**, and say which case you mean (worst case unless told otherwise).
- In interviews, the usual story is: brute force `O(n^2)`, then trade memory (a hash map) or ordering (sort, two pointers) for speed.

## Intuition: growth, not seconds

Seconds depend on your laptop, the language and the input. Big-O ignores all that and asks one question: *if the input gets 10 times bigger, how much slower does this get?*

- Reading every element of a list once: 10x more input, about 10x more work. That is `O(n)`.
- Comparing every pair of elements: 10x more input, about 100x more work. That is `O(n^2)`.
- Looking something up in a hash map: 10x more input, about the same work. That is `O(1)`.

We drop constants because they do not change the *shape* of the growth, and we keep only the fastest-growing term because it dominates for large `n`. So `5n^2 + 20n + 7` becomes `O(n^2)`.

## The classes you must know

| Class | Name | Typical source | n = 1,000 means about |
|-------|------|----------------|------------------------|
| `O(1)` | constant | array index, hash map lookup | 1 step |
| `O(log n)` | logarithmic | binary search, halving each step | 10 steps |
| `O(n)` | linear | one loop over the input | 1,000 steps |
| `O(n log n)` | linearithmic | good sorting (merge sort) | 10,000 steps |
| `O(n^2)` | quadratic | nested loops over all pairs | 1,000,000 steps |
| `O(2^n)` | exponential | all subsets, naive Fibonacci recursion | more than atoms in the universe |
| `O(n!)` | factorial | all permutations | do not even try |

A rule of thumb for the limits in interviews: `O(n^2)` is fine for `n` up to a few thousand, `O(n log n)` or `O(n)` is needed for `n` around a million, and `O(2^n)` only for `n` of about 20.

```mermaid
graph LR
    A["O(1)"] --> B["O(log n)"]
    B --> C["O(n)"]
    C --> D["O(n log n)"]
    D --> E["O(n^2)"]
    E --> F["O(2^n)"]
    F --> G["O(n!)"]
```

*Figure: Complexity classes ordered from slowest growth (left, best) to fastest growth (right, worst).*

## How to count: a worked example

Read the code and count how many times the innermost line runs.

```js
function hasDuplicateSlow(nums) {
  for (let i = 0; i < nums.length; i++) {          // runs n times
    for (let j = i + 1; j < nums.length; j++) {    // runs up to n-1, n-2, ... 1 times
      if (nums[i] === nums[j]) return true;        // the "work" line
    }
  }
  return false;
}
```

The work line runs `(n-1) + (n-2) + ... + 1 = n(n-1)/2` times. Drop the constant and the lower term: `O(n^2)`. Space is `O(1)`, because we only use two index variables.

Now trade memory for time:

```js
function hasDuplicateFast(nums) {
  const seen = new Set();                 // grows up to n entries: O(n) space
  for (const x of nums) {                 // n iterations
    if (seen.has(x)) return true;         // average O(1)
    seen.add(x);                          // average O(1)
  }
  return false;
}
```

Time `O(n)`, space `O(n)`. This "pay memory to save time" move is the most common optimization in interviews (see [Hash Maps & Sets](/chapters/hash-maps-and-sets)).

### Rules for combining

- **Sequential steps add**: a loop of `n` then another loop of `n` is `O(n + n) = O(n)`.
- **Nested steps multiply**: a loop of `n` that does an `O(m)` step inside is `O(n * m)`. Use two variables when two different inputs are involved, never call both `n`.
- **Halving is logarithmic**: `while (n > 1) n = n / 2` runs `log2(n)` times.
- **Recursion**: count the number of calls times the work per call. Fibonacci with two recursive calls and depth `n` is about `O(2^n)` (see [Recursion Basics](/chapters/recursion-basics)).

### Hidden costs

Some innocent-looking lines are not `O(1)`:

- `arr.includes(x)`, `arr.indexOf(x)` are `O(n)`.
- `arr.shift()` and `arr.unshift(x)` are `O(n)` (everything moves). `push`/`pop` are `O(1)`.
- `arr.slice()`, spread `[...arr]`, `arr.concat()` copy: `O(n)`.
- `str += ch` in a loop can be `O(n^2)` overall in the worst case in other languages; in modern JS engines it is usually optimized, but building with an array and `join` is the safe habit.
- `arr.sort()` is `O(n log n)`.

## Space complexity

Space counts **extra** memory your algorithm allocates, usually not the input itself. A new array or map of size `n` is `O(n)`. A few variables is `O(1)`. Recursion uses the **call stack**: depth `d` costs `O(d)` space even if you allocate nothing else.

## Best, average, worst case

Big-O in interviews means the **worst case** unless you say otherwise. Hash map lookup is `O(1)` *on average* but `O(n)` in the worst case if every key collides; say "average O(1)" and move on. Quicksort is `O(n log n)` on average and `O(n^2)` worst case. Mention the distinction when it matters.

## Complexity

This chapter is about the vocabulary itself, so the summary is the table above. The one derivation worth remembering: the nested-loop total `n(n-1)/2` is `O(n^2)` because the `n^2/2` term dominates and the `1/2` is a constant. Amortized cost is the other idea to know: appending to a dynamic array is `O(1)` *amortized*, because the occasional resize (`O(n)`) is spread over many cheap appends.

## Recognizing the pattern

You are doing complexity analysis any time an interviewer asks "can you do better?" or "what is the time complexity?". Signals for the target complexity:

- `n` up to about 10^5 or 10^6: aim for `O(n)` or `O(n log n)`.
- `n` up to a few thousand: `O(n^2)` is acceptable.
- `n` up to about 20: exponential (try all subsets) is acceptable.
- "Sorted input" hints `O(log n)` (binary search) or `O(n)` (two pointers).

Look-alike that is *not* what it seems: two nested loops are not always `O(n^2)`. If the inner loop only runs a constant number of times, or the total work across all outer iterations is bounded by `n` (as in a sliding window where each pointer only moves forward), the whole thing is `O(n)`.

## Common pitfalls

- **Forgetting two inputs.** Comparing two arrays of sizes `a` and `b` is `O(a * b)`, not `O(n^2)`.
- **Ignoring hidden costs** such as `includes`, `shift`, `slice`, string concatenation and sorting inside a loop.
- **Forgetting space for recursion** and for the output you build.
- **Calling `O(2n)` or `O(n + 5)` different from `O(n)`.** They are the same class.
- **Mixing worst and average** without saying which one you quote.
- **Treating `n` as the number, not the size.** For a numeric input like `n = 1_000_000`, a loop to `n` is linear in the *value*, which is fine, but be explicit.

## Interview talking points

- Say the brute force first with its complexity: "Checking every pair is `O(n^2)` time and `O(1)` space."
- Name the bottleneck: "The inner scan repeats work; I can remember what I have seen."
- Then state the trade-off out loud: "A hash set makes it `O(n)` time at the cost of `O(n)` extra space."
- Always give both time and space, and say *which* variables `n` and `m` stand for.
- Mention amortized and average cases when they apply, rather than hiding them.
- If asked "can we do better?", ask what is allowed: more memory, sorting the input, mutating it. Each unlocks a different technique.

## Further reading

- [Arrays & Strings Essentials](/chapters/arrays-and-strings): which array operations cost what.
- [Recursion Basics](/chapters/recursion-basics): counting calls and stack depth.
- [Sorting Basics](/chapters/sorting-basics): why `O(n log n)` is the sorting floor.
- Grokking-style cheat sheet: the "Big-O Cheat Sheet" (bigocheatsheet.com) lists the complexity of every common data structure operation.
