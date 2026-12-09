---
title: Grid DP
slug: grid-dp
category: dsa-2d-dp
order: 1
must: true
xp: 20
summary: Fill a table where each cell depends on its top and left neighbors to count paths or minimize a path cost.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Grid DP** means the state is a cell `(r, c)` and `dp[r][c]` answers a question about "the best way to reach (or start from) this cell".
- The recurrence usually looks at the cell above and the cell to the left: `dp[r][c] = f(dp[r-1][c], dp[r][c-1])`.
- Recipe: define the state in words, write the recurrence, set the base cases (first row and column), pick a fill order so dependencies are computed first, read the answer from the target cell.
- When each row only needs the previous row, keep **one row** and cut space from O(m*n) to O(n).
- When moves are not just right/down (a path can go in any of four directions, as in Longest Increasing Path in a Matrix), use **memoized DFS** instead of a fixed fill order.

## Intuition

Imagine a robot at the top-left of a grid that can only move right or down. To reach cell `(r, c)` it must have come from `(r-1, c)` or `(r, c-1)`. So the number of ways to reach `(r, c)` is the sum of the ways to reach those two cells. That sentence is the entire algorithm: the answer for a big problem is built from answers to smaller, overlapping problems (see [Recursion Basics](/chapters/recursion-basics) and [1-D DP](/chapters/dp-one-dimensional-patterns) for the same idea in a line).

Without DP, you would recurse from the bottom-right and branch twice per step, giving O(2^(m+n)) calls, because the same cell is reached again and again. With a table, each cell is computed **once**.

```mermaid
graph LR
    A["dp[r-1][c] (above)"] --> C["dp[r][c]"]
    B["dp[r][c-1] (left)"] --> C
    C --> D["dp[r][c+1] (right)"]
    C --> E["dp[r+1][c] (below)"]
```

*Figure: each cell is computed from the cell above and the cell to its left, and then feeds the cells to its right and below.*

## Worked example: Unique Paths on a 3 x 4 grid

State: `dp[r][c]` = number of ways to reach `(r, c)` from `(0, 0)`.
Base cases: the whole first row and first column are `1` (only one straight path).
Recurrence: `dp[r][c] = dp[r-1][c] + dp[r][c-1]`.

| | c=0 | c=1 | c=2 | c=3 |
|---|---|---|---|---|
| **r=0** | 1 | 1 | 1 | 1 |
| **r=1** | 1 | 2 | 3 | 4 |
| **r=2** | 1 | 3 | 6 | **10** |

The answer is the bottom-right cell: 10. For `dp[2][2]` we added the cell above (3) and the cell to the left (3).

**Minimum Path Sum** is the same table with a different recurrence: `dp[r][c] = grid[r][c] + min(dp[r-1][c], dp[r][c-1])`. Counting uses `+`; optimizing uses `min` or `max`. The shape never changes.

## Template

```js
// Min path sum, moving only right or down. m rows, n cols.
function minPathSum(grid) {
  const m = grid.length, n = grid[0].length;
  const dp = Array.from({ length: m }, () => new Array(n).fill(0));
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < n; c++) {
      if (r === 0 && c === 0) dp[r][c] = grid[r][c];
      else if (r === 0) dp[r][c] = grid[r][c] + dp[r][c - 1];       // only from the left
      else if (c === 0) dp[r][c] = grid[r][c] + dp[r - 1][c];       // only from above
      else dp[r][c] = grid[r][c] + Math.min(dp[r - 1][c], dp[r][c - 1]);
    }
  }
  return dp[m - 1][n - 1];
}

// Space-optimized: one row. dp[c] holds "above" until overwritten with the new value;
// dp[c-1] has already been updated, so it is "left".
function uniquePaths(m, n) {
  const dp = new Array(n).fill(1);
  for (let r = 1; r < m; r++)
    for (let c = 1; c < n; c++) dp[c] += dp[c - 1];
  return dp[n - 1];
}

// Four-direction moves: memoized DFS (no fixed fill order exists).
function longestIncreasingPath(matrix) {
  const m = matrix.length, n = matrix[0].length;
  const memo = Array.from({ length: m }, () => new Array(n).fill(0));
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  function dfs(r, c) {
    if (memo[r][c]) return memo[r][c];
    let best = 1;
    for (const [dr, dc] of dirs) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < m && nc >= 0 && nc < n && matrix[nr][nc] > matrix[r][c])
        best = Math.max(best, 1 + dfs(nr, nc));
    }
    return (memo[r][c] = best);
  }
  let ans = 0;
  for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) ans = Math.max(ans, dfs(r, c));
  return ans;
}
```

The last one needs no cycle check because the path must strictly increase, so you can never revisit a cell. That is what makes memoization safe.

## Complexity

- **Time:** O(m * n). Each cell is computed once, with O(1) work per cell (O(4) for the DFS version, still constant).
- **Space:** O(m * n) for the full table, O(n) with the single-row trick. The memoized DFS also uses O(m * n) for the memo plus recursion depth up to O(m * n) in the worst case.

## Recognizing the pattern

- The input is a grid, and you are asked to **count** paths, find a **minimum/maximum cost** path, or decide reachability, with fixed moves (right/down).
- Brute force would be a recursion that branches at every cell with overlapping subproblems.
- Obstacles in the grid just set `dp[r][c] = 0` (counting) or skip the cell.
- Look-alikes: if you need the **shortest path with free movement in all directions and equal edge costs**, that is BFS, not DP (see [BFS on Graphs](/chapters/graph-representation-grid-traversal)). If you need all paths listed, that is backtracking.

## Common pitfalls

- Forgetting base cases: the first row and first column have no "above" or "left", so reading `dp[-1][c]` gives `undefined` and silently produces `NaN`.
- Initializing with `new Array(m).fill(new Array(n))`: every row is the **same array**. Use `Array.from`.
- Wrong fill order: the loops must visit cells after their dependencies. Right/down moves mean row-major order is fine.
- In the single-row trick, getting the update order wrong overwrites a value you still need.
- Using DP for the four-direction case without memoization: plain DFS is exponential.

## Interview talking points

- Start by stating the state in one sentence: "`dp[r][c]` is the number of ways to reach cell `(r, c)`." Interviewers listen for this.
- Brute force first: "Recursion from the end branches twice per step, O(2^(m+n)), with repeated subproblems." Then: "Caching results by cell gives O(m*n)."
- Mention the space optimization after the basic version works, not before. Say it keeps only the previous row.
- For movement in four directions, explain that the dependency graph is a DAG (values must increase), so memoized DFS is correct and each cell is solved once.
- Trade-off: top-down (memo) is easier to write and computes only reachable states; bottom-up is iterative, avoids stack overflow on big grids, and enables the space trick.

## Further reading

- [String DP: LCS & Edit Distance](/chapters/string-dp-lcs-edit-distance), the same table idea over two strings.
- [Recursion Basics](/chapters/recursion-basics) for memoization fundamentals.
- NeetCode "2-D Dynamic Programming" playlist; LeetCode Explore card "Dynamic Programming".
