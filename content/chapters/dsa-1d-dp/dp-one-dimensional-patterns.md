---
title: 1-D DP Patterns
slug: dp-one-dimensional-patterns
category: dsa-1d-dp
order: 2
must: true
xp: 20
summary: Problems where the answer at index i depends on a few earlier indices, such as house robber, decode ways and coin change, solved with one array or rolling variables.
readingMinutes: 24
exercises: []
---

## TL;DR

- In 1-D DP, `dp[i]` depends on a **small, fixed set of earlier entries** (house robber, decode ways) or on **`dp[i - something]` for several choices** (coin change). One array, one loop.
- Four patterns cover most interview questions:
  1. **Take or skip** (House Robber): `dp[i] = max(dp[i-1], dp[i-2] + nums[i])`.
  2. **Count ways with 1- or 2-step transitions** (Decode Ways): `dp[i] = (valid 1-digit ? dp[i-1]) + (valid 2-digit ? dp[i-2])`.
  3. **Unbounded choices** (Coin Change): `dp[a] = 1 + min(dp[a - coin])` over all coins.
  4. **Track min and max together** (Maximum Product Subarray): negatives flip them.
- Always write the state in words first: "`dp[i]` = best/number of ... considering the first `i` elements."
- Use rolling variables once it works, when only the last 1-2 values matter.

## Pattern 1: take or skip (House Robber)

You cannot rob two adjacent houses. At house `i` you either skip it (best so far is `dp[i-1]`) or rob it (`nums[i]` plus the best up to `i-2`).

`nums = [2, 7, 9, 3, 1]`

| i | nums[i] | dp[i] = max(dp[i-1], dp[i-2] + nums[i]) |
|---|---|---|
| 0 | 2 | 2 |
| 1 | 7 | max(2, 7) = 7 |
| 2 | 9 | max(7, 2+9) = 11 |
| 3 | 3 | max(11, 7+3) = 11 |
| 4 | 1 | max(11, 11+1) = 12 |

```mermaid
flowchart LR
  A["dp[i-2]"] -- "rob house i: add nums[i]" --> C["dp[i]"]
  B["dp[i-1]"] -- "skip house i" --> C
```

*Figure: dp[i] chooses between skipping house i (carry dp[i-1]) and robbing it (dp[i-2] plus its value).*

```js
function rob(nums) {
  let prev2 = 0, prev1 = 0;                    // best up to i-2, i-1
  for (const x of nums) [prev2, prev1] = [prev1, Math.max(prev1, prev2 + x)];
  return prev1;
}

// House Robber II: houses in a circle -> first and last are adjacent.
// Answer = best of (skip last house) and (skip first house).
function robCircle(nums) {
  if (nums.length === 1) return nums[0];
  return Math.max(rob(nums.slice(0, -1)), rob(nums.slice(1)));
}
```

The circle trick is a reusable idea: **reduce a new constraint to two runs of the old problem.**

## Pattern 2: counting ways (Decode Ways)

`"226"` decodes with A=1 ... Z=26. At position `i`, the last character can be a code by itself (`1-9`, not `0`), or the last two characters can form a code (`10-26`).

- `"2","2","6"` -> BBF; `"22","6"` -> VF; `"2","26"` -> BZ. Answer 3.

```js
function numDecodings(s) {
  const n = s.length;
  let prev2 = 1, prev1 = s[0] === '0' ? 0 : 1; // dp[0] = 1 (empty), dp[1]
  for (let i = 2; i <= n; i++) {
    let cur = 0;
    if (s[i - 1] !== '0') cur += prev1;                       // one digit
    const two = Number(s.slice(i - 2, i));
    if (two >= 10 && two <= 26) cur += prev2;                 // two digits
    [prev2, prev1] = [prev1, cur];
  }
  return prev1;
}
```

`dp[0] = 1` ("one way to decode nothing") is the base case that makes the recurrence work. `"0"` alone is invalid, `"06"` is invalid (leading zero), `"10"` and `"20"` are valid only as two digits.

## Pattern 3: unbounded choices (Coin Change)

Fewest coins to make `amount`. State: `dp[a]` = fewest coins for amount `a`. Try each coin as the *last* coin: `dp[a] = 1 + min(dp[a - c])`.

Why greedy fails: coins `[1, 3, 4]`, amount 6. Greedy takes 4+1+1 = 3 coins; the best is 3+3 = 2 coins.

```mermaid
graph TD
  A6["dp[6]"] -- "coin 1" --> A5["dp[5]"]
  A6 -- "coin 3" --> A3["dp[3]"]
  A6 -- "coin 4" --> A2["dp[2]"]
```

*Figure: dp[6] tries each coin as the last one and builds on the answer for the remaining amount.*

```js
function coinChange(coins, amount) {
  const dp = Array(amount + 1).fill(Infinity);
  dp[0] = 0;                                    // zero coins make amount 0
  for (let a = 1; a <= amount; a++)
    for (const c of coins)
      if (c <= a && dp[a - c] + 1 < dp[a]) dp[a] = dp[a - c] + 1;
  return dp[amount] === Infinity ? -1 : dp[amount];
}
```

Counting the *number of combinations* (a related variant) flips the loops: coins outer, amounts inner, so each combination is counted in one canonical order. Amounts outer would count permutations.

## Pattern 4: track extremes (Maximum Product Subarray)

For sums, the best subarray ending at `i` is `max(x, best + x)` (Kadane). For products a very negative value times a negative `x` becomes the new maximum, so keep **both** the max and min product ending here.

```js
function maxProduct(nums) {
  let hi = nums[0], lo = nums[0], best = nums[0];
  for (let i = 1; i < nums.length; i++) {
    const x = nums[i];
    const a = hi * x, b = lo * x;
    hi = Math.max(x, a, b);
    lo = Math.min(x, a, b);
    best = Math.max(best, hi);
  }
  return best;
}
```

A zero resets both through the `x` option. The same "keep both sides" idea shows up whenever an operation can flip order.

## Template

```js
// 1-D tabulation skeleton
function dp1d(input) {
  const n = input.length;
  const dp = Array(n + 1).fill(BASE_FILL);   // Infinity for min, 0 for count/max
  dp[0] = BASE;                              // answer for "nothing"
  for (let i = 1; i <= n; i++) {
    for (const prevState of transitions(i)) // 1-2 fixed steps, or a loop over choices
      dp[i] = combine(dp[i], dp[prevState] + cost(i, prevState));
  }
  return dp[n];
}
```

## Complexity

| Problem | Time | Space (optimized) |
|---|---|---|
| House Robber (I, II) | O(n) | O(1) |
| Decode Ways | O(n) | O(1) |
| Coin Change | O(amount x coins) | O(amount) |
| Max Product Subarray | O(n) | O(1) |

Time = states x transitions per state. Coin change has `amount` states and `coins.length` transitions each.

## Recognizing the pattern

Signals: a sequence or a target number, "you cannot pick adjacent", "number of ways to decode/climb/reach", "fewest items to reach a target", "contiguous subarray with max product", and a recurrence that looks only a few steps back.

- **Look-alikes**: "longest/best over *subsequences* or *strings*" often needs a nested loop or two indexes, see [DP: sequences, strings & partitions](/chapters/dp-sequence-and-partition); two sequences at once is 2-D DP.
- If a greedy choice is provably safe (sorting + picking), skip DP.
- If the problem needs the actual combinations listed, it is backtracking.

## Common pitfalls

- Forgetting `dp[0]` semantics (empty prefix); Decode Ways dies without it.
- Initializing a min-DP to `0` instead of `Infinity` (or a max-DP of negatives to `0`).
- Not guarding `dp[a - c]` when `c > a` (negative index gives `undefined`).
- Returning `Infinity` instead of `-1` for impossible coin amounts.
- House Robber II: single house input (`nums.length === 1`) breaks the two-slice trick.
- Decode Ways: `"0"`, `"30"`, `"100"` and leading zeros; test them.
- Max Product: tracking only the max; overwriting `hi` before computing `lo` from the old value (compute `a` and `b` first, as above).
- Loop order in coin-style counting (combinations vs permutations).

## Interview talking points

- Define `dp[i]` in a sentence before writing code.
- Present the recurrence as a choice: "at each step I either skip or take."
- Walk the tiny example in a table, like the house robber one above.
- Mention the upgrade path: memoized recursion, bottom-up array, then rolling variables since only two previous values matter.
- For coin change, say why greedy fails and give the `[1, 3, 4]` counterexample.
- For circular variants, say "break the circle into two linear problems."
- State complexity as states x transitions.

## Further reading

- [DP: Memoization vs Tabulation](/chapters/dp-memoization-vs-tabulation) for the method.
- [DP: Sequences, Strings & Partitions](/chapters/dp-sequence-and-partition) for the next level.
- Kadane's algorithm write-ups; Erickson, "Algorithms", chapter 3.
