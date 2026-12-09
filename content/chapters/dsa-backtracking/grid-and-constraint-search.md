---
title: "Backtracking: Grid & Constraint Search"
slug: grid-and-constraint-search
category: dsa-backtracking
order: 2
must: false
xp: 10
summary: Backtrack over a grid or a constrained board, pruning a branch the moment a partial choice already breaks the rules.
readingMinutes: 14
exercises: []
---

## TL;DR

- Same **choose, recurse, un-choose** skeleton as [subsets and permutations](/chapters/subsets-combinations-permutations), but the state lives on a **grid** (Word Search), in **string positions** (Palindrome Partitioning) or on a **board** (N-Queens).
- The craft is **pruning**: check validity *before* recursing, so you cut whole subtrees of the search instead of building invalid answers and rejecting them at the end.
- **Word Search:** DFS from each cell; mark the current cell visited (temporarily overwrite it), explore 4 neighbours, then restore it.
- **N-Queens:** place one queen per row; keep sets for used columns and the two diagonals so each validity check is O(1).
- **Palindrome Partitioning:** at each position try every prefix that is a palindrome, then recurse on the rest.

## Intuition

A maze solver walks forward, hits a dead end, steps back and tries a different turn. It does not wait to reach the exit to realize a corridor is blocked. Backtracking with pruning means *noticing the wall as early as possible*. In N-Queens, once two queens attack each other, no arrangement of the remaining queens can fix it, so you abandon that branch instantly.

## How it works step by step

### Word Search

Find `"SEE"` in a grid; each cell may be used once in a path, moving up, down, left, right.

```mermaid
flowchart TD
  A["dfs(r, c, i)"] --> B{"i == word.length?"}
  B -- yes --> T["return true"]
  B -- no --> C{"out of bounds or letter mismatch?"}
  C -- yes --> F["return false"]
  C -- no --> D["mark cell visited"]
  D --> E["try up, down, left, right with i + 1"]
  E --> G["restore the cell"]
  G --> H["return true if any direction succeeded"]
```

*Figure: Word Search DFS; the checks before marking are the pruning, and restoring the cell is the undo step.*

Marking visited in place (for example set the cell to `'#'`) is O(1) and saves a separate `visited` matrix.

### N-Queens (n = 4)

Place a queen in row 0, then row 1, and so on. A square `(r, c)` is attacked if its column `c`, its "down-right" diagonal (`r - c`) or its "down-left" diagonal (`r + c`) is already taken.

```mermaid
graph TD
  A["row 0: choose a column"] --> B["row 1: only safe columns"]
  B --> C["row 2: only safe columns"]
  C --> D["row 3: only safe columns"]
  B -- "no safe column" --> X["dead end: backtrack to row 0"]
  D --> S["all 4 rows placed: save board"]
```

*Figure: N-Queens search, one row per level; a row with no safe column is a dead end that triggers the backtrack.*

Rows never conflict because we place exactly one queen per row; that already prunes most of the n^n possibilities.

### Palindrome Partitioning

For `"aab"`: try prefix `"a"` (palindrome), recurse on `"ab"` (prefix `"a"`, recurse on `"b"`, giving `["a","a","b"]`); then prefix `"aa"`, recurse on `"b"`, giving `["aa","b"]`; prefix `"aab"` is not a palindrome. Answer: `[["a","a","b"],["aa","b"]]`.

## JavaScript templates

Word Search:

```js
function exist(board, word) {
  const R = board.length, C = board[0].length;
  function dfs(r, c, i) {
    if (i === word.length) return true;
    if (r < 0 || c < 0 || r >= R || c >= C || board[r][c] !== word[i]) return false;
    const saved = board[r][c];
    board[r][c] = '#';                                   // visited
    const found = dfs(r + 1, c, i + 1) || dfs(r - 1, c, i + 1) ||
                  dfs(r, c + 1, i + 1) || dfs(r, c - 1, i + 1);
    board[r][c] = saved;                                 // undo
    return found;
  }
  for (let r = 0; r < R; r++)
    for (let c = 0; c < C; c++)
      if (dfs(r, c, 0)) return true;
  return false;
}
```

N-Queens:

```js
function solveNQueens(n) {
  const res = [], cols = new Set(), diag1 = new Set(), diag2 = new Set();
  const queens = [];                                     // queens[r] = column of the queen in row r
  function bt(r) {
    if (r === n) {
      res.push(queens.map(c => '.'.repeat(c) + 'Q' + '.'.repeat(n - c - 1)));
      return;
    }
    for (let c = 0; c < n; c++) {
      if (cols.has(c) || diag1.has(r - c) || diag2.has(r + c)) continue;   // prune
      cols.add(c); diag1.add(r - c); diag2.add(r + c); queens.push(c);
      bt(r + 1);
      cols.delete(c); diag1.delete(r - c); diag2.delete(r + c); queens.pop();
    }
  }
  bt(0);
  return res;
}
```

Palindrome Partitioning:

```js
function partition(s) {
  const res = [], path = [];
  const isPal = (l, r) => { while (l < r) if (s[l++] !== s[r--]) return false; return true; };
  function bt(start) {
    if (start === s.length) { res.push([...path]); return; }
    for (let end = start; end < s.length; end++) {
      if (!isPal(start, end)) continue;                  // prune: only palindromic prefixes
      path.push(s.slice(start, end + 1));
      bt(end + 1);
      path.pop();
    }
  }
  bt(0);
  return res;
}
```

## Complexity

| Problem | Time (upper bound) | Space |
|---------|--------------------|-------|
| Word Search | O(R * C * 3^L), `L` = word length (4 directions at first, 3 afterwards) | O(L) recursion |
| N-Queens | roughly O(n!) with pruning (far below n^n), plus O(n^2) per solution to build the board | O(n) |
| Palindrome Partitioning | O(n * 2^n): up to 2^(n-1) partitions, each needs a palindrome check/copy | O(n) |

The real running time is usually much lower than these bounds because pruning kills most branches early. For Palindrome Partitioning you can precompute `isPal[l][r]` with dynamic programming to make each check O(1).

## Recognizing the pattern

Signals:

- A grid or board where a path or placement must follow rules and cells **cannot be reused** in a single path.
- "Place n things so that none conflict", "all ways to split a string so that each piece satisfies X".
- You can detect an invalid partial state early.

Look-alikes:

- Shortest path in a grid, or counting connected regions: that is [BFS/DFS flood fill](/chapters/graph-representation-grid-traversal), where cells are visited once globally and nothing is undone.
- Counting unique paths or minimum path cost: [grid DP](/chapters/grid-dp).
- Searching many words at once: add a [trie](/chapters/trie-wildcard-and-grid-search).

## Common pitfalls

- **Not restoring the cell** after the recursive calls, so later searches see `'#'`. Restore even when you return early with `true` if the board is reused.
- **Short-circuit and undo:** with `a || b || c` the undo line still runs after the whole expression is evaluated, which is correct as written above. Do not put `return` before the restore.
- **Missing bounds check order:** check `r`/`c` bounds *before* indexing the board.
- **Using a letter as visited marker** that may occur in the board; use a character outside the alphabet.
- **Word longer than the grid** (`word.length > R * C`): return false immediately, a cheap prune.
- **N-Queens diagonals:** `r - c` identifies one diagonal family and `r + c` the other; mixing them up is a frequent bug. `r - c` can be negative, which a `Set` handles fine.
- **Palindrome Partitioning:** allow single characters; slice bounds `end + 1`; the empty string yields `[[]]` or `[]` depending on the problem statement.
- **Single-cell grid and n = 1** are valid inputs; N-Queens with n = 1 has one solution, with n = 2 or 3 it has none.

## Interview talking points

- "I'll do a DFS from every cell, marking cells visited on the way in and unmarking on the way out, so each path uses a cell at most once."
- Show pruning explicitly: "I reject a cell immediately when the letter does not match, and for N-Queens I track attacked columns and diagonals in sets so each check is O(1)."
- Brute force to optimized for N-Queens: "Trying all n^n placements is hopeless; one queen per row gives n!; pruning by conflicts cuts it to a tiny fraction."
- Optimization ideas worth naming: count letter frequencies to reject impossible words early, search from the rarer end of the word, precompute palindromes with DP.
- Be honest about complexity: exponential worst case, but the constraints (small boards, short words) make it acceptable.

## Further reading

- [Eight queens puzzle (Wikipedia)](https://en.wikipedia.org/wiki/Eight_queens_puzzle)
- [Backtracking (Wikipedia)](https://en.wikipedia.org/wiki/Backtracking)
- Related: [Subsets, Combinations & Permutations](/chapters/subsets-combinations-permutations), [Trie: Wildcards & Grid Word Search](/chapters/trie-wildcard-and-grid-search)
