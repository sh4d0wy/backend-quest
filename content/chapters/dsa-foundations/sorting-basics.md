---
title: Sorting Basics
slug: sorting-basics
category: dsa-foundations
order: 4
must: false
xp: 10
summary: Know merge sort and quicksort, why sorting costs O(n log n), and when the built-in sort or a counting approach is the right tool.
readingMinutes: 12
exercises: []
---

## TL;DR

- Comparison sorts (merge sort, quicksort, heap sort) cannot beat `O(n log n)` in general. Simple ones (bubble, insertion, selection) are `O(n^2)`.
- In interviews, **use the built-in sort** unless asked to implement one: `arr.sort((a, b) => a - b)`. It is `O(n log n)`.
- **Always pass a comparator for numbers.** Default `sort()` compares as strings.
- **Merge sort**: split in half, sort each half, merge. Always `O(n log n)`, needs `O(n)` extra space, stable.
- **Quicksort**: pick a pivot, partition into smaller/larger, recurse. `O(n log n)` average, `O(n^2)` worst case, in place.
- If values are in a tiny known range (like 0, 1, 2), **counting sort** or a partition pass sorts in `O(n)`.
- Sorting first is a classic enabler: it makes duplicates adjacent, enables [two pointers](/chapters/two-pointers-opposite-ends) and [binary search](/chapters/binary-search-classic).

## Why sorting matters

Many problems become easy on sorted data: duplicates sit next to each other, the smallest and largest are at the ends, and you can binary search. The cost is `O(n log n)`, so sorting is a good move when the alternative is `O(n^2)`.

## Using the built-in sort

```js
const nums = [10, 9, 1];
nums.sort();                    // [1, 10, 9]  WRONG: string comparison
nums.sort((a, b) => a - b);     // [1, 9, 10]  ascending
nums.sort((a, b) => b - a);     // descending

words.sort((a, b) => a.length - b.length || a.localeCompare(b));
people.sort((p, q) => p.age - q.age);   // sort objects by a field
```

Notes: `sort` **mutates** the array and returns it; copy first (`[...nums].sort(...)`) if you must not mutate. JS sort is **stable** (equal elements keep their original order). The comparator returns negative (a first), zero (tie), or positive (b first).

## Merge sort

### Intuition

Merging two *already sorted* lists is easy and linear: keep a pointer in each, repeatedly take the smaller front element. So: split the array, sort both halves recursively (see [Recursion Basics](/chapters/recursion-basics)), merge.

### Worked example

Sort `[5, 2, 4, 1]`:

1. Split: `[5, 2]` and `[4, 1]`.
2. Split again: `[5] [2]` and `[4] [1]` (single elements are sorted: base case).
3. Merge `[5]` and `[2]` into `[2, 5]`; merge `[4]` and `[1]` into `[1, 4]`.
4. Merge `[2, 5]` and `[1, 4]`: take 1, then 2, then 4, then 5. Result `[1, 2, 4, 5]`.

```mermaid
graph TD
    A["5 2 4 1"] --> B["5 2"]
    A --> C["4 1"]
    B --> D["5"]
    B --> E["2"]
    C --> F["4"]
    C --> G["1"]
    D --> H["merge: 2 5"]
    E --> H
    F --> I["merge: 1 4"]
    G --> I
    H --> J["merge: 1 2 4 5"]
    I --> J
```

*Figure: Merge sort splits until single elements, then merges sorted halves back up. There are log n levels and each level does O(n) merging work.*

### Template

```js
function mergeSort(a) {
  if (a.length <= 1) return a;
  const mid = Math.floor(a.length / 2);
  const left = mergeSort(a.slice(0, mid));
  const right = mergeSort(a.slice(mid));
  return merge(left, right);
}

function merge(l, r) {
  const out = [];
  let i = 0, j = 0;
  while (i < l.length && j < r.length) {
    if (l[i] <= r[j]) out.push(l[i++]);   // <= keeps it stable
    else out.push(r[j++]);
  }
  while (i < l.length) out.push(l[i++]);  // leftovers from one side
  while (j < r.length) out.push(r[j++]);
  return out;
}
```

## Quicksort

Pick a **pivot**, **partition** so smaller elements are left of it and larger right, then recurse on both sides. On average the pivot splits the array roughly evenly (`log n` levels, `O(n)` per level). If you always pick a bad pivot (the smallest element of an already-sorted array) the split is 1 vs `n-1` and it degrades to `O(n^2)`. A random pivot makes that unlikely.

```js
function quickSort(a, lo = 0, hi = a.length - 1) {
  if (lo >= hi) return a;
  const p = a[lo + Math.floor(Math.random() * (hi - lo + 1))];
  let i = lo, j = hi;
  while (i <= j) {                       // Hoare-style partition
    while (a[i] < p) i++;
    while (a[j] > p) j--;
    if (i <= j) { [a[i], a[j]] = [a[j], a[i]]; i++; j--; }
  }
  quickSort(a, lo, j);
  quickSort(a, i, hi);
  return a;
}
```

## When you can beat O(n log n)

If the values come from a small fixed set, skip comparisons:

- **Counting sort**: count each value, then write them out. For three colors (0, 1, 2) that is one counting pass plus one write pass: `O(n)` time, `O(1)` space.
- **Dutch national flag** (three-way partition): one pass with three pointers (`low`, `mid`, `high`), swapping 0s to the front and 2s to the back, in place.
- **Bucket sort** for values spread over a known range (see [Frequency Counting & Bucket Sort](/chapters/frequency-counting-bucket-sort)).

```js
// Sort an array containing only 0, 1, 2 in place (Dutch national flag).
function sortColors(a) {
  let lo = 0, mid = 0, hi = a.length - 1;
  while (mid <= hi) {
    if (a[mid] === 0) { [a[lo], a[mid]] = [a[mid], a[lo]]; lo++; mid++; }
    else if (a[mid] === 1) mid++;
    else { [a[mid], a[hi]] = [a[hi], a[mid]]; hi--; }   // do not mid++: new a[mid] is unchecked
  }
}
```

## Comparison of the algorithms

| Algorithm | Best | Average | Worst | Extra space | Stable |
|-----------|------|---------|-------|-------------|--------|
| Insertion | `O(n)` | `O(n^2)` | `O(n^2)` | `O(1)` | yes |
| Merge | `O(n log n)` | `O(n log n)` | `O(n log n)` | `O(n)` | yes |
| Quick | `O(n log n)` | `O(n log n)` | `O(n^2)` | `O(log n)` stack | no |
| Heap | `O(n log n)` | `O(n log n)` | `O(n log n)` | `O(1)` | no |
| Counting | `O(n + k)` | `O(n + k)` | `O(n + k)` | `O(k)` | yes |

## Complexity

- Comparison sorting is `O(n log n)`: merge sort has `log n` levels of halving and each level merges `n` elements in total.
- Merge sort uses `O(n)` for the merge buffers plus `O(log n)` stack; quicksort uses only `O(log n)` stack on average.
- Counting sort is `O(n + k)` where `k` is the range of values: great when `k` is small, bad when values are huge.
- The comparison-sort lower bound `O(n log n)` comes from needing to distinguish `n!` orderings with yes/no questions: `log2(n!)` is about `n log n`.

## Recognizing the pattern

Reach for sorting when:

- "Find duplicates / pairs / closest values" and `n` is large: sort and scan neighbors.
- "Merge", "intervals", "meeting rooms": sort by start, then sweep.
- Values come from a tiny set (colors, digits, `0/1/2`): counting or partitioning.
- "Top k": sorting works (`O(n log n)`), but a [heap](/chapters/heap-basics-top-k) or bucket sort is faster.

Look-alike: if you only need the min, max or one k-th element, full sorting is overkill.

## Common pitfalls

- **Default `sort()` on numbers** sorts lexicographically (and puts `-1` before `-2`).
- **Comparator returning a boolean** (`a > b`) instead of a number: works inconsistently.
- **Subtracting values that may overflow or be `NaN`/`Infinity`**: `a - b` with `Infinity` gives `NaN`.
- **Mutating the caller's array** with `sort`.
- **Recursion depth** with a poor quicksort pivot on large sorted input.
- **Merge sort `slice` copies** make the constant factor higher; it is still `O(n log n)`.
- Forgetting that sorting **loses original indices**: store pairs `[value, index]` first when you need them.

## Interview talking points

- "I'd sort first, `O(n log n)`, which makes the rest a linear scan, so the total is `O(n log n)` instead of `O(n^2)`."
- Say you use the built-in sort and name its comparator; implement merge sort only if asked.
- Explain merge sort in one sentence: "split, sort halves recursively, merge in linear time".
- Know the quicksort worst case and the random-pivot fix.
- For a few distinct values, say "counting sort / three pointers gives `O(n)` and `O(1)` space".
- State whether the sort mutates the input, and whether stability matters.

## Further reading

- [Recursion Basics](/chapters/recursion-basics): merge sort and quicksort are recursive.
- [Big-O & Complexity Analysis](/chapters/big-o-complexity): why `n log n`.
- [Binary Search: The Classic](/chapters/binary-search-classic): needs sorted input.
- MDN: `Array.prototype.sort`, including the comparator rules and stability guarantee.
