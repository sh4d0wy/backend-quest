---
title: "Trie: Wildcards & Grid Word Search"
slug: trie-wildcard-and-grid-search
category: dsa-tries
order: 2
must: false
xp: 10
summary: Combine a trie with DFS to match patterns containing wildcards, or to search a grid for many words at once while pruning dead branches.
readingMinutes: 12
exercises: []
---

## TL;DR

- A trie plus DFS lets you explore **many possibilities at once, sharing work** between words with the same prefix.
- **Wildcards** (`.` matches any letter): at a `.`, branch into *every* child of the current node; at a normal letter, follow one child.
- **Grid word search with many words:** build a trie of all words, then DFS from each cell, moving along trie edges and grid neighbours together. If the trie has no child for the next letter, **stop immediately** (pruning).
- This beats running a single-word search once per word, because a shared prefix is walked once, not once per word.
- Optimizations that matter: store the full word at its end node, remove found words/branches from the trie, and mark visited cells in place.

## Intuition

Searching a grid for one word means trying every start cell and extending a path letter by letter. For 1,000 words you would repeat that 1,000 times. A trie turns the dictionary into one structure: at any cell, the trie node you hold tells you *exactly which next letters could still lead to some word*. If the neighbour's letter isn't among the node's children, no word can use this path, so you abandon it right away.

For wildcards, the trie answers "what can come next?" and the wildcard simply says "try all of them".

## How it works step by step

### Wildcard search

Words stored: `bad`, `dad`, `mad`. Query `.ad`:

```mermaid
graph TD
  R((root)) --> B((b))
  R --> D((d))
  R --> M((m))
  B --> BA((a))
  D --> DA((a))
  M --> MA((a))
  BA --> BD(("d *"))
  DA --> DD(("d *"))
  MA --> MD(("d *"))
```

*Figure: a trie for bad, dad, mad; the query ".ad" tries b, d and m at the first level, then follows a and d under each.*

`.` expands to b, d and m. Under `b` the path `a`, `d` succeeds, so the answer is true. If we had asked for `b..`, only one branch is explored at the first step but two wildcard levels fan out below it.

### Word Search II on a grid

```mermaid
flowchart TD
  A["for each cell (r, c)"] --> B["dfs(r, c, trieNode)"]
  B --> C{"in bounds and letter has a trie child?"}
  C -- no --> X["return (prune)"]
  C -- yes --> D["move to child, mark cell visited"]
  D --> E{"child holds a full word?"}
  E -- yes --> F["record word, clear it so it is not found twice"]
  E -- no --> G["try 4 neighbours"]
  F --> G
  G --> H["unmark cell (backtrack)"]
```

*Figure: DFS over the grid driven by the trie; failing the child check is what prunes the search, and unmarking the cell on the way out is the backtracking step.*

## JavaScript templates

Add-and-search with wildcard (`.` matches any one letter):

```js
class WordDictionary {
  constructor() { this.root = { kids: {}, end: false }; }

  addWord(word) {
    let n = this.root;
    for (const ch of word) n = n.kids[ch] ??= { kids: {}, end: false };
    n.end = true;
  }

  search(word) {
    const dfs = (i, node) => {
      if (i === word.length) return node.end;
      const ch = word[i];
      if (ch === '.') {
        for (const child of Object.values(node.kids)) {
          if (dfs(i + 1, child)) return true;    // any branch may match
        }
        return false;
      }
      const next = node.kids[ch];
      return next ? dfs(i + 1, next) : false;
    };
    return dfs(0, this.root);
  }
}
```

Word Search II (find all dictionary words in a board):

```js
function findWords(board, words) {
  const root = {};
  for (const w of words) {
    let n = root;
    for (const ch of w) n = n[ch] ??= {};
    n.word = w;                                 // store the whole word at the end node
  }
  const rows = board.length, cols = board[0].length;
  const found = [];

  function dfs(r, c, parent) {
    const ch = board[r][c];
    const node = parent[ch];
    if (!node) return;                          // prune: no word continues this way
    if (node.word) { found.push(node.word); node.word = null; }  // avoid duplicates
    board[r][c] = '#';                          // mark visited
    if (r > 0) dfs(r - 1, c, node);
    if (r < rows - 1) dfs(r + 1, c, node);
    if (c > 0) dfs(r, c - 1, node);
    if (c < cols - 1) dfs(r, c + 1, node);
    board[r][c] = ch;                           // backtrack
    // Optional: if node has no children left, delete parent[ch] to prune more.
  }

  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) dfs(r, c, root);
  return found;
}
```

Note that `'#'` is never a key in the trie (inputs are lowercase letters), so a visited cell finds no child and stops automatically.

## Complexity

- **Wildcard search:** a query without dots is O(L). With `k` dots the worst case branches by the alphabet size at each dot: O(A^k * L)-ish, bounded by the number of nodes in the trie. In practice fine, since the trie is sparse.
- **Word Search II:** building the trie is O(total word characters). The DFS is bounded by `O(R * C * 3^(L-1))` per start cell (4 directions on the first step, at most 3 afterwards because you cannot step back), where `L` is the longest word, but trie pruning cuts this dramatically. Space is the trie plus the O(L) recursion.

## Recognizing the pattern

Signals:

- A pattern with `.`/`?`/`*` placeholders against stored words, and the dictionary is added to over time.
- "Find all words from a list in a board". The key word is *all* words (many).
- A DFS where the next valid move depends on the **prefix so far**.

Look-alikes:

- Single-word grid search: plain [grid backtracking](/chapters/grid-and-constraint-search), no trie needed.
- Wildcard matching of one pattern against one string (regex style) is dynamic programming, not a trie.
- Plain prefix lookup: [trie basics](/chapters/trie-basics) is enough.

## Common pitfalls

- **Reusing a cell** in the same path. Mark it visited before recursing and restore it after.
- **Duplicate results:** the same word can be reached from different start cells. Null out `node.word` once found (or use a `Set`).
- **Not pruning:** searching each word separately, or never removing exhausted trie branches, passes small tests but times out on large boards.
- **Wildcard base case:** a query shorter than the stored word must still require `end === true` at the last node.
- **Forgetting to restore the board** after DFS, corrupting later searches.
- **Recursion depth** is bounded by the longest word, which is small, so this is rarely a stack issue.
- **Empty board or empty word list:** return `[]` early.

## Interview talking points

- Brute force: "For each word, run a grid DFS: roughly `words * R * C * 3^L`." Optimized: "Build a trie once and run a single DFS per cell, carrying the trie node, so common prefixes are shared and impossible paths are cut immediately."
- Explain pruning as the main win and mention the optional extra: delete leaf nodes of found words so later searches skip them.
- For wildcards: "A normal letter follows one edge; a dot tries all edges. Worst case is exponential in the number of dots, but bounded by the trie size."
- Say what you mark as visited and how you undo it, since that is where bugs live.
- Trade-off: the trie costs extra memory up front; for a handful of words, repeated single-word search is simpler.

## Further reading

- [Trie (Wikipedia)](https://en.wikipedia.org/wiki/Trie)
- [Backtracking (Wikipedia)](https://en.wikipedia.org/wiki/Backtracking)
- Related: [Trie Basics](/chapters/trie-basics), [Backtracking: Grid & Constraint Search](/chapters/grid-and-constraint-search)
