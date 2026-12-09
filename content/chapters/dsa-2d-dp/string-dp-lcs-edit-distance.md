---
title: "String DP: LCS & Edit Distance"
slug: string-dp-lcs-edit-distance
category: dsa-2d-dp
order: 2
must: true
xp: 20
summary: Compare two strings with a table indexed by prefix lengths to find longest common subsequences, edit distances and matches.
readingMinutes: 16
exercises: []
---

## TL;DR

- Two-string DP uses a table `dp[i][j]` where `i` and `j` are **prefix lengths** of string `a` and string `b`.
- The recurrence branches on one question: do `a[i-1]` and `b[j-1]` (the last characters of the prefixes) match?
- **LCS** (longest common subsequence): match gives `1 + dp[i-1][j-1]`, mismatch gives `max(dp[i-1][j], dp[i][j-1])`.
- **Edit distance**: match gives `dp[i-1][j-1]`, mismatch gives `1 + min(insert, delete, replace)`.
- Allocate a table of size `(m+1) x (n+1)`; row 0 and column 0 are the empty-prefix base cases.
- Many problems are LCS in disguise: Longest Palindromic Subsequence is LCS of a string and its reverse.

## Intuition

A **subsequence** keeps characters in order but may skip some (`"ace"` is a subsequence of `"abcde"`). A **substring** must be contiguous. LCS is about subsequences.

Looking at the last characters of two prefixes, there are only two situations:

1. They are equal. That character can extend whatever the best answer was for both prefixes without it.
2. They differ. At least one of them is not used, so drop one and take the better result.

That is a small, finite set of choices over smaller prefixes, which is exactly what DP needs.

```mermaid
graph TD
    S["dp[i][j]: compare a[i-1] and b[j-1]"] -->|equal| M["1 + dp[i-1][j-1]"]
    S -->|different| D["max( dp[i-1][j], dp[i][j-1] )"]
```

*Figure: LCS recurrence, one branch for a match and one for a mismatch.*

## Worked example: LCS of "abcde" and "ace"

Rows are prefixes of `a`, columns are prefixes of `b`. Row 0 and column 0 are 0 (an empty string has no common part).

| | "" | a | c | e |
|---|---|---|---|---|
| **""** | 0 | 0 | 0 | 0 |
| **a** | 0 | 1 | 1 | 1 |
| **ab** | 0 | 1 | 1 | 1 |
| **abc** | 0 | 1 | 2 | 2 |
| **abcd** | 0 | 1 | 2 | 2 |
| **abcde** | 0 | 1 | 2 | **3** |

Cell (abc, c): last chars match, so `1 + dp[ab][a] = 1 + 1 = 2`. Cell (abcd, c): `d != c`, so `max(dp[abc][c], dp[abcd][a]) = max(2, 1) = 2`. Answer 3 (`"ace"`).

## Edit distance

Minimum number of insert, delete or replace operations to turn `a` into `b`. When the last characters differ, the three options map to three neighbors:

- **replace** `a[i-1]` with `b[j-1]`: `dp[i-1][j-1] + 1`
- **delete** `a[i-1]`: `dp[i-1][j] + 1`
- **insert** `b[j-1]`: `dp[i][j-1] + 1`

Base cases are not zero here: `dp[i][0] = i` (delete everything) and `dp[0][j] = j` (insert everything).

## Template

```js
function lcs(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
}

// Longest Palindromic Subsequence = LCS(s, reverse(s))
const lps = (s) => lcs(s, [...s].reverse().join(""));
```

Other problems in this family change the recurrence, not the table. Distinct Subsequences counts instead of maximizing: on a match, `dp[i][j] = dp[i-1][j-1] + dp[i-1][j]` (use or skip the character). Interleaving String uses `dp[i][j]` = "can the first `i+j` characters of `s3` be formed from `a[0..i)` and `b[0..j)`". Regular Expression Matching adds cases for `.` and `*` (a `*` either matches zero copies, `dp[i][j-2]`, or consumes one more character if the previous pattern character matches).

## Complexity

- **Time:** O(m * n), one O(1) computation per cell.
- **Space:** O(m * n) for the table. Because row `i` depends only on row `i-1`, you can keep two rows (O(min(m, n))) when you only need the value, not the actual string.
- To **reconstruct** the string (not just its length), keep the full table and walk back from `dp[m][n]`: on a match go diagonally and emit the character, otherwise move toward the larger neighbor.

## Recognizing the pattern

- Two strings (or a string and a pattern) and a question about their relationship: longest common part, number of ways to form one from the other, minimal edits, can one match/interleave the other.
- A single string where the answer depends on both ends (palindromic subsequence) often reduces to a two-index table over the same string.
- Look-alikes: **longest common substring** (contiguous) resets to 0 on mismatch instead of taking the max. **Longest common prefix** needs no DP. If only one string with a "best ending at i" state is needed, it is [1-D DP](/chapters/dp-one-dimensional-patterns).

## Common pitfalls

- Off-by-one between the table index and the string index: `dp[i][j]` is about the first `i` characters, so you compare `a[i-1]` and `b[j-1]`.
- Wrong base cases for edit distance (zeros instead of `i` and `j`).
- Forgetting the `+1` size so the empty-prefix row and column exist.
- Mixing up subsequence and substring.
- In regex matching, mishandling `*` at the pattern start or treating `a*` as one unit when it means "zero or more of `a`".

## Interview talking points

- State the meaning: "`dp[i][j]` is the LCS length of the first `i` characters of `a` and the first `j` of `b`."
- Explain the recurrence as a decision on the last characters: use both, or drop one.
- Brute force: try every subsequence of `a` (2^m) and check against `b`. Better: the same recursion with memo is O(m*n) states.
- Say what each edit-distance neighbor means (diagonal = replace, up = delete, left = insert); interviewers love this.
- Offer the two-row optimization, and note that it blocks reconstruction of the actual answer.

## Further reading

- [Grid DP](/chapters/grid-dp) for the single-table idea.
- [Knapsack & State-Machine DP](/chapters/dp-knapsack-and-state-machines).
- Wikipedia: "Levenshtein distance"; NeetCode "2-D Dynamic Programming" playlist.
