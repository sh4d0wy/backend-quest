---
title: Trie (Prefix Tree) Basics
slug: trie-basics
category: dsa-tries
order: 1
must: true
xp: 20
summary: Store words in a tree where each edge is a character, so insert, exact search and prefix search cost time proportional to the word length.
readingMinutes: 13
exercises: []
---

## TL;DR

- A **trie** (say "try", also called a prefix tree) stores strings character by character. Each node has children keyed by character, plus a flag `isEnd` meaning "a word ends here".
- **Insert, search and startsWith** all cost **O(L)**, where `L` is the length of the word or prefix, independent of how many words are stored.
- Words sharing a prefix share nodes, so `car`, `card` and `care` store `c-a-r` only once.
- Use a trie for **prefix questions**: autocomplete, "does any word start with ...", longest common prefix, dictionary lookups with early exit.
- Trade-off: tries use more memory than a hash set (many small nodes) but answer prefix queries that a hash set cannot do efficiently.

## Intuition

Imagine a phone's autocomplete. Type `ca`: the phone has already walked two steps down a tree and now only looks at what hangs below that spot. It never scans the full dictionary. A hash set answers "is `card` a word?" in O(L) but cannot answer "which words start with `ca`?" without checking every key. A trie makes the prefix the *address*.

## How it works step by step

Insert `car`, `card`, `cat`:

```mermaid
graph TD
  R((root)) --> C((c))
  C --> A((a))
  A --> T(("t *"))
  A --> RR(("r *"))
  RR --> D(("d *"))
```

*Figure: a trie holding car, card and cat; nodes marked with * have isEnd = true. The path c-a is shared by all three words.*

- **insert(word):** start at the root; for each character, follow the child if it exists, otherwise create it. After the last character, set `isEnd = true`.
- **search(word):** walk the same path. If a character's child is missing, return false. At the end return `node.isEnd` (so `ca` is *not* a word even though the path exists).
- **startsWith(prefix):** walk the path; return true if you get through all characters, ignoring `isEnd`.

```mermaid
flowchart TD
  S["walk(word)"] --> L["for each char c"]
  L --> Q{"child c exists?"}
  Q -- no --> F["return null: path missing"]
  Q -- yes --> M["move to child"]
  M --> L
  L -- "done" --> E["return the node reached"]
```

*Figure: one shared helper walks a path; search checks the node's isEnd flag, startsWith only checks that the node exists.*

## JavaScript template

```js
class TrieNode {
  constructor() {
    this.children = new Map();   // or {} for lowercase a-z, or an array of 26
    this.isEnd = false;
  }
}

class Trie {
  constructor() { this.root = new TrieNode(); }

  insert(word) {
    let node = this.root;
    for (const ch of word) {
      if (!node.children.has(ch)) node.children.set(ch, new TrieNode());
      node = node.children.get(ch);
    }
    node.isEnd = true;
  }

  #walk(s) {
    let node = this.root;
    for (const ch of s) {
      node = node.children.get(ch);
      if (!node) return null;
    }
    return node;
  }

  search(word) { const n = this.#walk(word); return n !== null && n.isEnd; }
  startsWith(prefix) { return this.#walk(prefix) !== null; }
}
```

For a fixed alphabet you may use an array of 26 slots (`children[ch.charCodeAt(0) - 97]`), which is faster but wastes memory when sparse. A `Map` handles any characters.

Longest common prefix of a list of words can use a trie (insert everything, follow the single-child path while `isEnd` is false), but sorting or comparing the first and last string works too. Mention both.

## Complexity

| Operation | Time | Space |
|-----------|------|-------|
| insert / search / startsWith | O(L) | O(L) new nodes per insert in the worst case |
| Build from `n` words, average length `L` | O(n * L) | O(n * L) worst case, less with shared prefixes |

With an alphabet of size `A`, an array-based node costs O(A) per node, a `Map`-based node only what it uses.

## Recognizing the pattern

Signals:

- "Prefix", "starts with", "autocomplete", "dictionary of words", "implement a prefix tree".
- Many queries over the same word list, where each query is a prefix or needs early termination.
- Searching a board/grid for many words from a dictionary (see [trie with grid search](/chapters/trie-wildcard-and-grid-search)).

Look-alikes:

- Only exact membership checks: a `Set` is simpler and enough.
- Sorted list with prefix queries: binary search finds the range too, with less memory.
- Substring (not prefix) search: needs suffix structures or other algorithms.

## Common pitfalls

- **Confusing prefix with word:** `search("ca")` must be false when only `car` was inserted; check `isEnd`.
- **Forgetting to set `isEnd`**, so every word looks like a mere prefix.
- **Empty string:** `startsWith("")` is true; `search("")` is false unless you inserted `""`. Decide and test.
- **Case sensitivity and non-letters:** normalize input or use a `Map`.
- **Shared prefixes:** inserting `car` then `card` must keep `r` marked as an end.
- **Memory:** a 26-array per node for a huge sparse dictionary can use far more memory than a `Map`.
- **Private methods** (`#walk`) need Node 12+; fine on LeetCode, but replace with a normal method if unsure.

## Interview talking points

- "I'll store each character as an edge. Words sharing a prefix share a path, and an `isEnd` flag marks complete words."
- State complexity: O(L) per operation regardless of dictionary size, O(total characters) space.
- Compare with a hash set: "A hash set gives O(L) exact lookup (hashing reads the string) but no prefix queries; a trie gives both. The price is memory overhead per node."
- Compare with sorting plus binary search: fewer moving parts, O(L log n) per query, less memory.
- Real-world: autocomplete, spell check, IP routing tables (compressed tries), T9 keyboards.
- Optimizations you can mention: compressed trie (radix tree), storing a word count at each node for top-k suggestions.

## Further reading

- [Trie (Wikipedia)](https://en.wikipedia.org/wiki/Trie)
- [Radix tree (Wikipedia)](https://en.wikipedia.org/wiki/Radix_tree)
- Next: [Trie: Wildcards & Grid Word Search](/chapters/trie-wildcard-and-grid-search)
