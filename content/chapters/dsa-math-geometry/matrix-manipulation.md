---
title: Matrix Manipulation
slug: matrix-manipulation
category: dsa-math-geometry
order: 2
must: true
xp: 20
summary: Rotate, traverse and rewrite 2-D arrays in place using careful index bounds and layer-by-layer reasoning.
readingMinutes: 13
exercises: []
---

## TL;DR

- These problems test **index discipline**, not algorithms. The idea is simple; getting every boundary right is the work.
- **Transpose** swaps `matrix[i][j]` with `matrix[j][i]`.
- **Rotate 90 degrees clockwise** in place = transpose, then reverse each row. Counter-clockwise = transpose, then reverse each column (or reverse rows first, then transpose).
- **Spiral traversal**: keep four boundaries (`top`, `bottom`, `left`, `right`) and shrink them after walking each side.
- **Set Matrix Zeroes** in O(1) extra space: use the first row and first column as markers.
- Draw a 3x3 and a 3x4 example before coding; test non-square and single-row/column inputs.

## Intuition

A matrix is an array of arrays: `matrix[row][col]`, with `m` rows and `n` columns. In-place problems forbid allocating another `m x n` grid, so you must **never overwrite a value you still need**. The two tools: swap in cycles, or use the matrix itself as storage for flags.

## Transpose and rotate

Rotating clockwise sends `(r, c)` to `(c, n-1-r)`. Instead of memorizing that, compose two simple operations:

```mermaid
graph LR
    A["Original"] --> B["Transpose: swap (i,j) with (j,i)"]
    B --> C["Reverse each row"]
    C --> D["Rotated 90 degrees clockwise"]
```

*Figure: a clockwise rotation is a transpose followed by reversing every row.*

Worked example:

| Original | After transpose | After reversing rows (result) |
|---|---|---|
| 1 2 3 | 1 4 7 | 7 4 1 |
| 4 5 6 | 2 5 8 | 8 5 2 |
| 7 8 9 | 3 6 9 | 9 6 3 |

For the transpose in place of a square matrix, loop only over `j > i` (the upper triangle), or you will swap every pair twice and undo your work. Transpose Matrix for a non-square `m x n` input returns a new `n x m` matrix, since it cannot be done in place.

## Spiral traversal

Walk the top row left to right, the right column top to bottom, the bottom row right to left, the left column bottom to top, then move the boundaries inward.

```mermaid
graph TD
    A["top, bottom, left, right"] --> B["Walk top row; top++"]
    B --> C["Walk right column; right--"]
    C --> D{"top <= bottom ?"}
    D -->|yes| E["Walk bottom row; bottom--"]
    D -->|no| H["Stop"]
    E --> F{"left <= right ?"}
    F -->|yes| G["Walk left column; left++ and repeat"]
    F -->|no| H
    G --> A
```

*Figure: the spiral loop with the two boundary checks that protect single-row and single-column leftovers.*

The two checks matter: after finishing the top row and right column, a 1-row or 1-column remainder would otherwise be walked **twice**.

## Set Matrix Zeroes (O(1) space)

If a cell is 0, zero its entire row and column. The naive way stores the rows and columns to zero in two sets (O(m + n) space). To get O(1), use the first row and first column as the marker storage:

1. Remember whether the first row and the first column originally contain a 0 (two booleans).
2. For every other cell that is 0, mark `matrix[i][0] = 0` and `matrix[0][j] = 0`.
3. For every other cell, zero it if its row marker or column marker is 0.
4. Finally, zero the first row and column if their booleans say so.

Order matters: handle the first row and column last, or the markers get destroyed before they are read.

## Template

```js
function rotate(matrix) {            // square n x n, clockwise, in place
  const n = matrix.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      [matrix[i][j], matrix[j][i]] = [matrix[j][i], matrix[i][j]];
  for (const row of matrix) row.reverse();
}

function spiralOrder(matrix) {
  const res = [];
  let top = 0, bottom = matrix.length - 1, left = 0, right = matrix[0].length - 1;
  while (top <= bottom && left <= right) {
    for (let c = left; c <= right; c++) res.push(matrix[top][c]);
    top++;
    for (let r = top; r <= bottom; r++) res.push(matrix[r][right]);
    right--;
    if (top <= bottom) {
      for (let c = right; c >= left; c--) res.push(matrix[bottom][c]);
      bottom--;
    }
    if (left <= right) {
      for (let r = bottom; r >= top; r--) res.push(matrix[r][left]);
      left++;
    }
  }
  return res;
}

function setZeroes(matrix) {
  const m = matrix.length, n = matrix[0].length;
  let firstRow = matrix[0].includes(0);
  let firstCol = matrix.some((row) => row[0] === 0);
  for (let i = 1; i < m; i++)
    for (let j = 1; j < n; j++)
      if (matrix[i][j] === 0) { matrix[i][0] = 0; matrix[0][j] = 0; }
  for (let i = 1; i < m; i++)
    for (let j = 1; j < n; j++)
      if (matrix[i][0] === 0 || matrix[0][j] === 0) matrix[i][j] = 0;
  if (firstRow) matrix[0].fill(0);
  if (firstCol) for (let i = 0; i < m; i++) matrix[i][0] = 0;
}
```

## Complexity

- **Time:** O(m * n) for each of these: every cell is visited a constant number of times.
- **Space:** O(1) extra for rotate and Set Matrix Zeroes (in place), O(1) beyond the output for spiral, O(m * n) for a non-square transpose (new matrix).
- You cannot beat O(m * n) time since each cell may need to be read.

## Recognizing the pattern

- A 2-D array with "in place", "rotate", "spiral", "zero out a row/column", "transpose".
- A prompt that forbids extra matrix space: look for a **transform trick** (transpose + reverse) or **self-storage markers**.
- Look-alikes: path counting or cost minimization on a grid is [Grid DP](/chapters/grid-dp); connected regions and shortest steps on a grid are [graph traversals](/chapters/graph-representation-grid-traversal).

## Common pitfalls

- Transposing with both loops over the full range (swaps back to the original).
- Creating a matrix with `new Array(m).fill(new Array(n))` (all rows share one array).
- Mixing up `rows` and `cols` for non-square matrices.
- Spiral: walking the last row/column twice, or crashing on an empty or single-row input.
- Set Matrix Zeroes: zeroing cells as you scan, so new zeros trigger more zeroing; and overwriting the first row/column markers too early.
- Forgetting that `matrix[0]` is undefined for an empty matrix.

## Interview talking points

- Describe the idea in one sentence first: "Rotate = transpose, then reverse rows."
- Brute force: copy into a new matrix with `new[c][n-1-r] = old[r][c]`, O(n^2) space. Then show the in-place version and explain that it keeps O(1) space.
- For Set Matrix Zeroes, go through the progression: two sets (O(m+n)), then the marker trick (O(1)), and why the first row/column need their own flags.
- Walk a small example by hand, including a 1xN case, before running code.
- Mention that a rotation can also be done by swapping four cells at a time in layers.

## Further reading

- [Math & Number Tricks](/chapters/math-number-tricks)
- [Grid DP](/chapters/grid-dp)
- NeetCode "Math & Geometry" playlist.
