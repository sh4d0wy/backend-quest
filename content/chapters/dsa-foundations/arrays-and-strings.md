---
title: Arrays & Strings Essentials
slug: arrays-and-strings
category: dsa-foundations
order: 2
must: true
xp: 20
summary: Know what array and string operations cost, and the in-place read/write pointer technique for modifying them without extra memory.
readingMinutes: 14
exercises: []
---

## TL;DR

- An array is a block of elements with `O(1)` access by index. A JavaScript string is an **immutable** sequence of characters, also `O(1)` to index.
- Cheap: read/write by index, `push`, `pop` (end of array). Expensive: `shift`, `unshift`, `splice` in the middle, `includes`/`indexOf` (all `O(n)`).
- Strings cannot be changed in place. "Modifying" a string builds a new one, so convert to an array of characters (`split("")`), work, then `join("")`.
- The key technique is **in-place with two indices**: a *read* index scans every element, a *write* index marks where the next kept element goes. This removes elements in `O(n)` time and `O(1)` extra space.
- Edge cases decide interviews: empty input, one element, all equal elements, negative numbers.

## How arrays work

An array stores elements next to each other in memory. To find element `i`, the machine computes `start + i * size`: one step, no searching. That is why indexing is `O(1)`.

The price is paid for inserting or removing in the *middle or front*: everything after that point must shift by one slot.

| Operation (JS) | Cost | Why |
|----------------|------|-----|
| `a[i]`, `a[i] = x` | `O(1)` | direct address |
| `a.push(x)`, `a.pop()` | `O(1)` amortized | works at the end, resize is rare |
| `a.shift()`, `a.unshift(x)` | `O(n)` | every element moves |
| `a.splice(i, 1)` | `O(n)` | elements after `i` move |
| `a.indexOf(x)`, `a.includes(x)` | `O(n)` | linear scan |
| `a.slice()`, `[...a]` | `O(n)` | copies |
| `a.sort()` | `O(n log n)` | comparison sort |
| `a.length` | `O(1)` | stored |

JS arrays are dynamic: they grow as you push. Under the hood the engine doubles capacity when it runs out, which is why `push` is *amortized* `O(1)`.

## How strings work

Strings behave like read-only arrays of characters:

```js
const s = "hello";
s[1];            // "e"   O(1)
s[1] = "a";      // silently does nothing: strings are immutable
s.slice(1, 3);   // "el"  a new string, O(k) for k characters
```

Useful, common operations:

- `s.split("")` gives an array of characters; `arr.join("")` turns it back.
- `s.charCodeAt(i) - 97` maps `"a"` to `0`, `"b"` to `1`, and so on, handy for a 26-slot counting array.
- `s.toLowerCase()`, `s.trim()`, `s.split(" ")` each create new strings in `O(n)`.
- Compare strings with `===`: this is `O(length)`, not `O(1)`.

## The core technique: read pointer and write pointer

Problem shape: "remove or move certain elements in place, keep the order of the rest". Do not call `splice` in a loop, that is `O(n^2)`. Instead, scan with `read` and copy the kept elements to `write`.

### Worked example

Move all zeros to the end of `[0, 1, 0, 3, 12]` while keeping the order of non-zeros.

1. `write = 0`. Scan with `read`.
2. `read=0`: value 0, skip.
3. `read=1`: value 1, copy to `a[write]`, `write = 1`.
4. `read=2`: value 0, skip.
5. `read=3`: value 3, copy to `a[1]`, `write = 2`.
6. `read=4`: value 12, copy to `a[2]`, `write = 3`.
7. Fill positions `write..end` with zeros: `[1, 3, 12, 0, 0]`.

```mermaid
graph TD
    S["start: write = 0"] --> L{"read < n?"}
    L -- no --> F["fill write..n-1 with the dropped value"]
    L -- yes --> K{"keep a[read]?"}
    K -- yes --> C["a[write] = a[read]; write++"]
    K -- no --> N["skip"]
    C --> I["read++"]
    N --> I
    I --> L
```

*Figure: The read/write pointer loop. The write index only advances when an element is kept, so it never passes the read index.*

### Template

```js
// Keep elements that satisfy `keep`, in order, in place. Returns the new length.
function compact(a, keep) {
  let write = 0;
  for (let read = 0; read < a.length; read++) {
    if (keep(a[read], read)) {
      a[write] = a[read];
      write++;
    }
  }
  return write; // a[0..write-1] holds the result; the tail is leftover
}

// Example: remove duplicates from a SORTED array in place.
function removeDuplicatesSorted(a) {
  if (a.length === 0) return 0;
  let write = 1;
  for (let read = 1; read < a.length; read++) {
    if (a[read] !== a[write - 1]) a[write++] = a[read];
  }
  return write;
}
```

## Other everyday array and string moves

- **Reverse in place**: swap `a[i]` and `a[n-1-i]` for `i < n/2` (this is the [opposite-ends two pointers](/chapters/two-pointers-opposite-ends) pattern).
- **Swap**: `[a[i], a[j]] = [a[j], a[i]]`.
- **Traverse backward** when writing into the end of an array so you do not overwrite unread data (merging two sorted arrays from the back).
- **Character counting** with a 26-slot array instead of a map (see [Frequency Counting](/chapters/frequency-counting-bucket-sort)).
- **Build output with an array and `join`**, not repeated `+=` in a hot loop.

## Complexity

- The read/write pointer pass is `O(n)` time and `O(1)` extra space: each element is visited once and the write index never goes back.
- Doing the same with `splice` per removal is `O(n^2)`: each splice shifts up to `n` elements.
- Any string "edit" is `O(n)` because a new string is built. Be honest about it in interviews: "Strings are immutable in JS, so this uses `O(n)` space for the character array."

## Recognizing the pattern

Signals for in-place read/write pointers:

- "Do it **in place**", "with `O(1)` extra space", "modify the input array".
- "Remove / move / partition elements, **keep relative order**".
- The output is "the new length `k`", with the first `k` elements being the answer.

Look-alikes:

- If order does not matter and you only need to remove one element, swap it with the last element and `pop()`: `O(1)`.
- If the input is not sorted and you must dedupe, you need a [set](/chapters/hash-maps-and-sets), not the sorted-array trick.
- If you must keep *all* elements but reorder by a rule across three values, think partitioning (see [Sorting Basics](/chapters/sorting-basics)).

## Common pitfalls

- **Off-by-one** on `write`: after the loop, `write` is the *count* kept, and the last kept index is `write - 1`.
- **Empty and single-element arrays**: check `a.length === 0` before reading `a[0]` or `a[write - 1]`.
- **Removing while iterating forwards with `splice`** skips the element that shifts into the removed slot.
- **Forgetting to fill the tail** when the problem demands zeros (or any filler) after the kept elements.
- **Mutating an input the caller still needs**: copy first (`[...a]`) if the problem forbids mutation.
- **Strings are immutable**: `s[i] = "x"` does nothing and does not throw (outside strict mode errors).
- **Sorting numbers**: `[10, 9, 1].sort()` compares as strings and gives `[1, 10, 9]`. Always pass `(a, b) => a - b`.
- **`.length` of strings with emoji** counts UTF-16 units, not visible characters. Rarely matters, but know it.

## Interview talking points

- Start with the easy answer: "Build a new array of the elements I keep. That is `O(n)` time and `O(n)` space."
- Then improve: "I can reuse the input array with two indices to get `O(1)` extra space."
- Explain the invariant: "Everything before `write` is final; everything between `write` and `read` is garbage we are free to overwrite."
- Say why not `splice`: "Each splice shifts the tail, so it is `O(n^2)`."
- State what you do with the tail and what you return, because many problems specify both.
- Mention string immutability when you convert to a character array.

## Further reading

- [Big-O & Complexity Analysis](/chapters/big-o-complexity): the cost table in context.
- [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends): the other two-index pattern.
- [Hash Maps & Sets](/chapters/hash-maps-and-sets): when the array alone is not enough.
- MDN: `Array.prototype` method reference, including the notes on mutating vs copying methods.
