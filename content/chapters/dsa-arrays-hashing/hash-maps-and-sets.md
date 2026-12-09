---
title: Hash Maps & Sets
slug: hash-maps-and-sets
category: dsa-arrays-hashing
order: 1
must: true
xp: 20
summary: Use a hash table for average O(1) insert and lookup, turning O(n^2) searches into O(n) passes.
readingMinutes: 15
exercises: []
---

## TL;DR

- A **hash map** (`Map`) stores key to value; a **hash set** (`Set`) stores just keys. Insert, lookup and delete are **`O(1)` on average**.
- They work by turning a key into a number (a *hash*) that picks a bucket in an array, so no scanning is needed.
- The big interview move: replace an inner loop ("is there another element that...?") with a lookup. `O(n^2)` becomes `O(n)` at the cost of `O(n)` memory.
- Three recurring uses: **membership/duplicates** (Set), **complement lookup** (Two Sum: store what you have seen), **grouping/counting by key** (Map of key to list or count).
- Choose a good **key**: a number, a string, or a string built from a structure (like `"3,4"` for a coordinate or a sorted word). Objects and arrays as keys compare by reference, which is rarely what you want.

## Intuition

A list is a pile of papers: finding one means checking each. A hash table is a filing cabinet: the key tells you the drawer. Computing the drawer is a fixed amount of work no matter how many papers there are.

```mermaid
graph LR
    K["key: 'apple'"] --> H["hash function"]
    H --> I["index 3"]
    I --> B0["bucket 0"]
    I --> B3["bucket 3: apple -> 5"]
    I --> B7["bucket 7"]
```

*Figure: A key is hashed to a bucket index; lookup goes straight to that bucket instead of scanning all entries.*

Two different keys can land in the same bucket (a **collision**). The table handles it by keeping a short list in the bucket. With a good hash function and enough buckets those lists stay tiny, which is why the average cost is `O(1)`. In the worst case, everything collides and it degrades to `O(n)`. Quote "average `O(1)`" in interviews.

## Map and Set in JavaScript

```js
const m = new Map();
m.set("a", 1);          // insert / update
m.get("a");             // 1, or undefined if missing
m.has("a");             // true
m.delete("a");
m.size;                 // O(1)
for (const [k, v] of m) {}        // iterates in insertion order

const s = new Set([1, 2, 2, 3]);  // {1, 2, 3}
s.add(4); s.has(2); s.delete(1);
```

Plain objects (`{}`) also work as maps for string keys, but `Map` is safer: no prototype keys like `"constructor"`, any key type, a real `.size`, and ordered iteration.

Keys of type number and string are compared by value (`1` and `"1"` are different keys in a `Map`). Arrays and objects are compared by reference: `new Set([[1,2]]).has([1,2])` is `false`. Convert to a string key: `` `${r},${c}` ``.

## The three patterns

### 1. Seen before? (duplicates)

```js
function containsDuplicate(nums) {
  const seen = new Set();
  for (const x of nums) {
    if (seen.has(x)) return true;
    seen.add(x);
  }
  return false;
}
```

### 2. Complement lookup (Two Sum)

Find two indices whose values add to `target`. Brute force checks every pair: `O(n^2)`. Instead, for each `x` ask "have I already seen `target - x`?"

Worked example: `nums = [2, 7, 11, 15]`, `target = 9`.

1. `x = 2`: need `7`. Not in map. Store `2 -> index 0`.
2. `x = 7`: need `2`. Found at index 0. Answer `[0, 1]`.

```js
function twoSum(nums, target) {
  const indexOf = new Map();                 // value -> index
  for (let i = 0; i < nums.length; i++) {
    const need = target - nums[i];
    if (indexOf.has(need)) return [indexOf.get(need), i];
    indexOf.set(nums[i], i);                 // set AFTER checking: don't pair an element with itself
  }
  return [];
}
```

```mermaid
graph TD
    A["for each x at index i"] --> B{"map has target - x?"}
    B -- yes --> C["return index of target - x, and i"]
    B -- no --> D["map.set(x, i)"]
    D --> A
```

*Figure: Two Sum with a hash map. One pass; each element is checked against everything seen before it.*

### 3. Group or count by key

```js
// Map a key to a list of items that share it.
function groupBy(items, keyFn) {
  const groups = new Map();
  for (const item of items) {
    const k = keyFn(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}
```

Counting is the same with a number instead of a list: `counts.set(x, (counts.get(x) ?? 0) + 1)`. See [Frequency Counting & Bucket Sort](/chapters/frequency-counting-bucket-sort).

### Building a good key

Anagram check: two words are anagrams if their sorted letters are equal, or their letter-count arrays are equal. A Sudoku validity check keeps a set of strings like `"row3:5"`, `"col4:5"`, `"box1:5"` and fails when a value repeats. Sets of strings built this way handle "have I seen this combination?" for coordinates, pairs and states.

### Sets for sequences

"Longest consecutive sequence" in an unsorted array: put everything in a set, and only start counting from numbers `x` where `x - 1` is *not* in the set (the start of a run), then walk `x+1, x+2, ...`. Each number is visited at most twice, so it is `O(n)` without sorting.

## Complexity

- `Map`/`Set` `get`, `set`, `has`, `delete`: `O(1)` average, `O(n)` worst case with heavy collisions.
- One pass with `n` lookups is `O(n)` time and up to `O(n)` space for the table.
- Two Sum: brute force `O(n^2)` time `O(1)` space; hash map `O(n)` time `O(n)` space; sorted + two pointers `O(n log n)` time `O(1)` space (see [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends)).
- Building a string key of length `L` costs `O(L)`, so "O(1) lookup" really means `O(L)` for long keys. Mention it when keys are strings.

## Recognizing the pattern

Signals:

- "Find if any two elements...", "does a duplicate exist", "first non-repeating", "are these the same multiset".
- A nested loop whose inner step is just "search for a specific value".
- "Return indices" (store value to index) or "group by" (store key to list).
- Input is unsorted and you may use extra memory.

Look-alikes:

- If the input is **sorted** and memory must be `O(1)`, use two pointers.
- If you need the **order** of keys by value (smallest, largest, range queries), a hash map does not help; use sorting, a heap or a tree.
- If the key space is tiny (26 letters, digits), a plain **array** of counts is simpler and faster than a Map.

## Common pitfalls

- **Pairing an element with itself**: in Two Sum, insert into the map *after* the lookup (or check the index differs).
- **Duplicates overwrite**: `map.set(x, i)` replaces an earlier index; fine for Two Sum, wrong if you need all indices.
- **Falsy values**: `if (map.get(k))` fails for `0`; use `has` or `?? 0`.
- **Object keys**: using `{}` with keys like `"__proto__"`, or arrays as keys by reference. Use `Map` and string keys.
- **`1` versus `"1"`** are different `Map` keys.
- **Mutating while iterating** a Map or Set is allowed but can revisit or skip entries; collect first, then change.
- **Empty input**: return the right "nothing found" value (`[]`, `false`, `0`).
- **Negative zero and NaN**: `Set` treats `NaN` equal to itself and `0` equal to `-0`; rarely matters.

## Interview talking points

- Brute force first: "Checking all pairs is `O(n^2)` time, `O(1)` space."
- Spot the repeated work: "The inner loop is only asking whether one specific value exists."
- Optimize: "A hash map answers that in `O(1)` on average, so one pass is `O(n)` time, `O(n)` space."
- Say the trade-off clearly: you buy time with memory, and hash lookups are average-case.
- Name what the key and value are before you code ("key: value, value: index").
- Mention the alternative (sort + two pointers) and when it wins (memory limits, already sorted).
- Explain collisions in one sentence if asked how a hash map works.

## Further reading

- [Frequency Counting & Bucket Sort](/chapters/frequency-counting-bucket-sort): counting with maps.
- [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends): the sorted, constant-memory alternative.
- [Big-O & Complexity Analysis](/chapters/big-o-complexity): average versus worst case.
- MDN: `Map` and `Set` reference pages.
