---
title: Subsets, Combinations & Permutations
slug: subsets-combinations-permutations
category: dsa-backtracking
order: 1
must: true
xp: 20
summary: Generate all subsets, combinations or permutations by choosing, recursing and undoing the choice, pruning branches that cannot work.
readingMinutes: 20
exercises: []
---

## TL;DR

- **Backtracking** builds a solution one choice at a time. At each step: **choose** an option, **recurse** to continue, then **un-choose** (undo) so you can try the next option. It is DFS over a *decision tree*.
- Three classic shapes, all the same skeleton:
  - **Subsets:** each element is in or out. Loop from a `start` index so you never go backwards. 2^n results.
  - **Combinations / Combination Sum:** like subsets, but only keep paths that hit a target or size; prune when the running sum is too big.
  - **Permutations:** order matters, so every step may pick *any unused* element. n! results.
- **Duplicates** in the input: sort first, then skip an element if it equals the previous one *at the same decision level* (`i > start && nums[i] === nums[i - 1]`).
- Always copy the current path (`[...path]`) when saving a result, because the path array keeps changing.
- These problems are exponential by nature; your job is to avoid *extra* work by pruning.

## Intuition

You are choosing a menu: starter, main, dessert. You pick a starter, then a main, then a dessert. To explore all menus you finish one, then go back one step (put the dessert back) and try another dessert; when none are left, go back another step and change the main. That "go back and try the next option" is backtracking.

Picture the search as a tree: each node is a partial solution, each edge is a choice, each leaf (or each node, for subsets) is a candidate answer.

## How it works step by step

### Subsets of `[1, 2, 3]`

At each node, the path so far is itself a valid subset, so record it. Then try adding each later element.

```mermaid
graph TD
  A["[ ]"] --> B["[1]"]
  A --> C["[2]"]
  A --> D["[3]"]
  B --> E["[1,2]"]
  B --> F["[1,3]"]
  E --> G["[1,2,3]"]
  C --> H["[2,3]"]
```

*Figure: the decision tree for subsets of [1,2,3]; each node is one subset, and children only add elements that come later in the array, so no subset appears twice.*

Output: `[], [1], [1,2], [1,2,3], [1,3], [2], [2,3], [3]`, that is 2^3 = 8 subsets.

### The universal skeleton

```mermaid
flowchart TD
  A["backtrack(path, start)"] --> B{"path is a complete answer?"}
  B -- yes --> C["save a COPY of path"]
  B -- no --> D["for each candidate option"]
  C --> D
  D --> E{"option valid and not pruned?"}
  E -- no --> D
  E -- yes --> F["path.push(option)"]
  F --> G["backtrack(path, nextStart)"]
  G --> H["path.pop() : undo"]
  H --> D
```

*Figure: choose, explore, un-choose; the pop at the end is what makes the same path array reusable for the next branch.*

The three problems differ only in four details: **when to save**, **where the loop starts** (`start` vs `0`), **what makes an option valid**, and **whether the next index is `i`, `i + 1` or restarts**.

| Problem | Save when | Loop starts at | Next call | Extra rule |
|---------|-----------|----------------|-----------|------------|
| Subsets | every node | `start` | `i + 1` | none |
| Combination Sum (reuse allowed) | sum equals target | `start` | `i` (same element again) | stop if sum exceeds target |
| Combination Sum II (each used once) | sum equals target | `start` | `i + 1` | skip duplicates at same level |
| Permutations | path length is n | `0` | restart | skip elements already used |
| Generate Parentheses | length is 2n | n/a | n/a | add `(` if open < n, `)` if close < open |

## JavaScript templates

Subsets (and Subsets II with duplicates):

```js
function subsetsWithDup(nums) {
  nums.sort((a, b) => a - b);                  // duplicates must be adjacent
  const res = [], path = [];
  function bt(start) {
    res.push([...path]);                       // copy!
    for (let i = start; i < nums.length; i++) {
      if (i > start && nums[i] === nums[i - 1]) continue;   // same value at same level: skip
      path.push(nums[i]);
      bt(i + 1);
      path.pop();
    }
  }
  bt(0);
  return res;
}
```

Combination Sum (candidates can be reused; all positive):

```js
function combinationSum(candidates, target) {
  const res = [], path = [];
  function bt(start, remaining) {
    if (remaining === 0) { res.push([...path]); return; }
    for (let i = start; i < candidates.length; i++) {
      if (candidates[i] > remaining) continue;      // prune (or break if sorted)
      path.push(candidates[i]);
      bt(i, remaining - candidates[i]);             // i, not i + 1: reuse allowed
      path.pop();
    }
  }
  bt(0, target);
  return res;
}
```

Combination Sum II differs by `bt(i + 1, ...)` and the same duplicate-skip line as Subsets II (after sorting).

Permutations:

```js
function permute(nums) {
  const res = [], path = [], used = new Array(nums.length).fill(false);
  function bt() {
    if (path.length === nums.length) { res.push([...path]); return; }
    for (let i = 0; i < nums.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      path.push(nums[i]);
      bt();
      path.pop();
      used[i] = false;
    }
  }
  bt();
  return res;
}
```

Generate Parentheses and Letter Combinations are the same template with their own validity rules:

```js
function generateParenthesis(n) {
  const res = [];
  (function bt(cur, open, close) {
    if (cur.length === 2 * n) { res.push(cur); return; }
    if (open < n) bt(cur + '(', open + 1, close);
    if (close < open) bt(cur + ')', open, close + 1);   // prune: never close more than opened
  })('', 0, 0);
  return res;
}

function letterCombinations(digits) {
  if (!digits) return [];                       // empty input -> [], not ['']
  const map = { 2: 'abc', 3: 'def', 4: 'ghi', 5: 'jkl', 6: 'mno', 7: 'pqrs', 8: 'tuv', 9: 'wxyz' };
  const res = [];
  (function bt(i, cur) {
    if (i === digits.length) { res.push(cur); return; }
    for (const ch of map[digits[i]]) bt(i + 1, cur + ch);
  })(0, '');
  return res;
}
```

Here the string is built by concatenation, which creates a new value per call, so no explicit undo is needed. With an array `path`, you must pop.

## Complexity

| Problem | Number of results | Time | Space (excluding output) |
|---------|-------------------|------|--------------------------|
| Subsets | 2^n | O(n * 2^n) (copying each) | O(n) recursion |
| Permutations | n! | O(n * n!) | O(n) |
| Combination Sum | bounded by target / min candidate depth | exponential; pruning helps | O(target / min) |
| Generate Parentheses | Catalan number C(n), about 4^n / (n * sqrt(n)) | O(4^n / sqrt(n)) | O(n) |

The `n` factor comes from copying each answer into the result. You cannot beat the output size, so these bounds are tight. If an interviewer says "that's exponential", agree: it must be, because the output is.

## Recognizing the pattern

Signals:

- "Return **all** possible ...", "generate all", "list every combination/permutation/subset".
- Small input size (n up to roughly 10 to 20).
- Constraints like "sum to target", "valid parentheses", "no duplicates in the answer".

Look-alikes:

- "How many ways" or "is it possible" with overlapping subproblems and bigger inputs: that is dynamic programming (counting without listing), not backtracking.
- "Maximum/minimum value" over choices: usually DP or greedy.
- Searching a board: [grid and constraint search](/chapters/grid-and-constraint-search), same skeleton with a different state.

## Common pitfalls

- **Saving the live path:** `res.push(path)` stores a reference that later becomes empty. Push `[...path]`.
- **Forgetting to undo** (`path.pop()` / `used[i] = false`), which corrupts sibling branches.
- **Duplicate results from duplicate inputs:** sort and skip `i > start && nums[i] === nums[i - 1]`. Note `i > start`, not `i > 0`; the latter wrongly forbids using two equal values in one path.
- **Wrong start index:** using `0` in subsets or combinations creates permutations of the same set (`[1,2]` and `[2,1]`).
- **Infinite recursion in Combination Sum** with non-positive candidates; the LeetCode version guarantees positives. Mention that.
- **Empty input:** subsets of `[]` is `[[]]`; letter combinations of `""` is `[]`; permutations of `[]` is `[[]]` by the same logic.
- **Recursion depth** is the path length (small), so stack overflow is not a concern here.

## Interview talking points

- Open with the decision tree: "At each step I choose an element, recurse, then undo the choice. The state is `path` plus a `start` index or a `used` array."
- Call out *what makes states unique*: "`start` prevents reordering the same set; `used` allows any order; the sort-and-skip line prevents duplicates."
- Complexity: "Output-bound: O(n * 2^n) for subsets, O(n * n!) for permutations."
- Pruning: "I stop a branch as soon as the sum exceeds the target, or when a closing parenthesis would be invalid, so I don't explore dead branches."
- Trade-off with DP: "If I only needed to count or optimize and subproblems repeat, I'd use DP; when I must list every solution, backtracking is needed."
- Mention a way to test: tiny inputs where you can enumerate by hand (`[1,2,3]`, `[1,1,2]`, empty).

## Further reading

- [Backtracking (Wikipedia)](https://en.wikipedia.org/wiki/Backtracking)
- [Catalan number (Wikipedia)](https://en.wikipedia.org/wiki/Catalan_number)
- Next: [Backtracking: Grid & Constraint Search](/chapters/grid-and-constraint-search)
