---
title: Frequency Counting & Bucket Sort
slug: frequency-counting-bucket-sort
category: dsa-arrays-hashing
order: 2
must: true
xp: 20
summary: Count occurrences in a map, then group or rank by count, using bucket sort to get top-k in linear time.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Frequency counting**: one pass builds `value -> count` in a `Map` (or a 26-slot array for lowercase letters).
- Many problems are then answered by comparing or ranking counts: anagrams (equal count tables), majority element (count > n/2), "can I build X from Y" (counts of X <= counts of Y).
- **Grouping by a canonical key**: anagrams share the same sorted-letters string (or the same count signature), so use that as a map key (Group Anagrams).
- **Top-K frequent**: sort the counts in `O(n log n)`, or use **bucket sort** by count for `O(n)`, because a count can never exceed `n`.
- Frequency counting is the bridge from [hash maps](/chapters/hash-maps-and-sets) to heaps and sliding windows.

## Intuition

Counting is "tallying votes". After one pass you know how many times each item appeared, and you have thrown away the order. Problems that only care about *how many*, not *where*, collapse into comparing tally tables.

## Counting in JavaScript

```js
// Generic counter
function count(items) {
  const freq = new Map();
  for (const x of items) freq.set(x, (freq.get(x) ?? 0) + 1);
  return freq;
}

// Lowercase letters: a fixed array is faster and uses O(1) space (26 slots)
function letterCounts(s) {
  const c = new Array(26).fill(0);
  for (const ch of s) c[ch.charCodeAt(0) - 97]++;
  return c;
}
```

### Worked example: valid anagram

`s = "listen"`, `t = "silent"`. Anagrams mean the same letters with the same counts.

1. If lengths differ, return `false` right away.
2. Count `s`: `l1 i1 s1 t1 e1 n1`.
3. Walk `t`, decrementing; if any count goes below zero, return `false`.
4. Equal length and no negatives means all counts hit zero: `true`.

```js
function isAnagram(s, t) {
  if (s.length !== t.length) return false;
  const c = new Array(26).fill(0);
  for (let i = 0; i < s.length; i++) {
    c[s.charCodeAt(i) - 97]++;
    c[t.charCodeAt(i) - 97]--;
  }
  return c.every((n) => n === 0);
}
```

## Pattern: group by a canonical key

Group words that are anagrams of each other. Every anagram class has one *canonical form* (letters sorted, or the 26-count array joined into a string). Use it as the map key:

```js
function groupAnagrams(words) {
  const groups = new Map();
  for (const w of words) {
    const key = [...w].sort().join("");   // "eat","tea","ate" all -> "aet"
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  return [...groups.values()];
}
```

Sorting each word costs `O(L log L)`; using the 26-count signature as the key (`c.join("#")`) costs `O(L)` per word.

## Pattern: majority by counting (and the vote idea)

"Element appearing more than `n/2` times": count and return the key whose count exceeds `n/2`. That is `O(n)` time and `O(n)` space. The constant-space trick (Boyer-Moore voting) keeps one candidate and a counter: same value, `count++`; different, `count--`; at zero, switch candidate. Because the majority outnumbers everyone else combined, it survives the cancelling. Mention it as an optimization, but be ready to give the map version first.

## Pattern: top-K frequent with bucket sort

Goal: the `k` most frequent values. Three approaches:

| Approach | Time | Space |
|----------|------|-------|
| Count, then sort entries by count | `O(n log n)` | `O(n)` |
| Count, then a min-heap of size `k` | `O(n log k)` | `O(n)` |
| Count, then **bucket sort by count** | `O(n)` | `O(n)` |

Bucket sort idea: make an array of `n + 1` buckets where index `i` holds the values that occur exactly `i` times. A value can occur at most `n` times, so the array is big enough. Then read the buckets from the highest index down until you have `k` values.

Worked example: `nums = [1, 1, 1, 2, 2, 3]`, `k = 2`.

1. Counts: `1 -> 3`, `2 -> 2`, `3 -> 1`.
2. Buckets (index = count): `[ [], [3], [2], [1], [], [], [] ]`.
3. Scan from index 6 down: first non-empty is `[1]` at 3, then `[2]` at 2. Result `[1, 2]`.

```mermaid
graph LR
    A["nums"] --> B["count map: value to count"]
    B --> C["buckets: index = count, holds values"]
    C --> D["scan buckets from high index to low"]
    D --> E["collect until k values"]
```

*Figure: Top-K frequent in linear time. Counting then bucketing by count avoids any comparison sort.*

```js
function topKFrequent(nums, k) {
  const freq = new Map();
  for (const x of nums) freq.set(x, (freq.get(x) ?? 0) + 1);

  const buckets = Array.from({ length: nums.length + 1 }, () => []);
  for (const [value, c] of freq) buckets[c].push(value);

  const result = [];
  for (let c = buckets.length - 1; c >= 0 && result.length < k; c--) {
    for (const v of buckets[c]) {
      result.push(v);
      if (result.length === k) break;
    }
  }
  return result;
}
```

## Complexity

- Counting: `O(n)` time. Space `O(u)` for `u` distinct values (`O(1)` for a fixed alphabet like 26 letters).
- Bucket sort top-K: `O(n)` time and `O(n)` space, since the bucket array has `n + 1` slots and each distinct value is placed once.
- Group Anagrams with sorted keys: `O(m * L log L)` for `m` words of length `L`; with count-signature keys, `O(m * L)`.
- Comparing two 26-slot tables is `O(26)`, which is `O(1)`.

## Recognizing the pattern

Signals:

- "Anagram", "permutation of", "same characters", "can construct", "how many times", "most frequent", "appears more than".
- Order does not matter, only multiplicity.
- A **bounded range** of values (letters, digits, counts up to `n`) hints at arrays or bucket sort instead of a comparison sort.

Look-alikes:

- "Longest substring with at most k distinct characters" also counts, but the window moves, so it is a [sliding window](/chapters/variable-size-sliding-window).
- "K-th largest element" is usually a [heap](/chapters/heap-basics-top-k) or quickselect problem; counting helps only when the value range is small.

## Common pitfalls

- **Different lengths** in anagram checks: handle before counting.
- **Uppercase, spaces, unicode**: a 26-slot array only fits lowercase `a-z`; otherwise use a `Map`.
- **Count of zero stays in the map** after decrementing: delete it, or compare using the table size.
- **Bucket array of size `n`** instead of `n + 1`: a value occurring `n` times needs index `n`.
- **Ties** in top-K: ask whether the answer is unique or any order is fine.
- **Key collisions in signatures**: joining counts without a separator makes `[1, 11]` and `[11, 1]` look the same as `"111"`. Use a separator.
- **Majority element**: Boyer-Moore only works when a majority is guaranteed; otherwise verify with a second pass.

## Interview talking points

- Say "order does not matter, only counts, so I'll tally with a map."
- Describe the canonical-key idea for grouping: "all anagrams share one signature."
- For top-K, present sorting `O(n log n)`, then the heap `O(n log k)`, then buckets `O(n)`, and explain *why* buckets work: counts are bounded by `n`.
- Give space honestly: `O(n)` for the map and buckets.
- Mention the `O(1)` space array when the alphabet is fixed.

## Further reading

- [Hash Maps & Sets](/chapters/hash-maps-and-sets): the underlying structure.
- [Heap Basics & Top-K](/chapters/heap-basics-top-k): the `O(n log k)` alternative.
- [Sorting Basics](/chapters/sorting-basics): counting sort and bucket sort.
- [Variable-Size Sliding Window](/chapters/variable-size-sliding-window): counting inside a moving window.
