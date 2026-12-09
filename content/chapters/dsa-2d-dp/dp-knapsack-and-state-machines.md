---
title: Knapsack & State-Machine DP
slug: dp-knapsack-and-state-machines
category: dsa-2d-dp
order: 3
must: false
xp: 10
summary: DP over items plus a capacity or a small extra state, covering knapsack, target sums, buy-sell cooldowns and interval DP.
readingMinutes: 13
exercises: []
---

## TL;DR

- **Knapsack DP**: `dp[i][w]` = best result using the first `i` items with capacity (or target) `w`. For each item you choose: take it or skip it.
- **0/1 vs unbounded**: in 0/1 each item is used at most once; in unbounded (Coin Change II) an item can be reused. This changes the loop direction in the 1-D version.
- **State-machine DP**: give each day a few named states (holding, sold, cooldown) and write how you move between them.
- **Interval DP** (Burst Balloons): `dp[l][r]` is the best answer for the segment between `l` and `r`; you try every "last" element `k` inside it.
- Always say the state in words first; the recurrence follows.

## Knapsack: take it or skip it

Each item gives a choice. For 0/1 knapsack with item weight `wt` and value `val`:

`dp[i][w] = max(dp[i-1][w], dp[i-1][w-wt] + val)` (skip, take).

Many interview problems are the counting or boolean flavor of this:

- **Target Sum**: assign `+` or `-` to each number to reach a target. Let `P` be the sum of numbers with `+`. Then `P - (total - P) = target`, so `P = (total + target) / 2`. The problem becomes "count subsets summing to `P`" (if `total + target` is odd or negative, the answer is 0).
- **Ones and Zeroes**: capacity has **two** dimensions (zeros allowed, ones allowed), so `dp[z][o]`, still take-or-skip per string.
- **Coin Change II** (number of combinations): unbounded, each coin reusable.

```mermaid
graph TD
    A["Item i, capacity w"] --> B["Skip: dp[i-1][w]"]
    A --> C["Take: dp[i-1][w - wt] + val"]
    B --> D["dp[i][w] = best of the two"]
    C --> D
```

*Figure: every item is a binary choice, and the table keeps the better branch for each capacity.*

### The loop direction trick (1-D version)

Row `i` only needs row `i-1`, so you can use one array. The direction of the capacity loop decides whether an item can be reused:

- **0/1** (each item once): loop capacity **downward**, so `dp[w - wt]` still holds the previous item's value.
- **Unbounded** (reuse allowed): loop **upward**, so `dp[w - wt]` may already include the current item.
- **Combinations vs permutations**: put the **coins loop outside** and the amount loop inside to count combinations (Coin Change II). Swapping the loops counts ordered sequences instead.

```js
// Count subsets of nums summing to target (0/1, count version). Target Sum reduces to this.
function countSubsets(nums, target) {
  const dp = new Array(target + 1).fill(0);
  dp[0] = 1; // one way to make 0: take nothing
  for (const x of nums) {
    for (let w = target; w >= x; w--) dp[w] += dp[w - x]; // downward: use each item once
  }
  return dp[target];
}

// Coin Change II: number of combinations, coins reusable.
function change(amount, coins) {
  const dp = new Array(amount + 1).fill(0);
  dp[0] = 1;
  for (const coin of coins)                       // coins outside: combinations
    for (let w = coin; w <= amount; w++) dp[w] += dp[w - coin]; // upward: reuse allowed
  return dp[amount];
}
```

Worked mini example, `change(5, [1, 2])`: after coin 1, `dp = [1,1,1,1,1,1]`. After coin 2: `dp[2]=2, dp[3]=2, dp[4]=3, dp[5]=3`. Answer 3 (`1+1+1+1+1`, `1+1+1+2`, `1+2+2`).

## State-machine DP

Some problems have a rule about what you may do next (buy before sell, a cooldown day after selling). Model each day with a few **states** and describe the allowed transitions.

Best Time to Buy and Sell Stock with Cooldown:

```mermaid
graph LR
    H["hold"] -->|sell| S["sold"]
    S -->|cooldown| R["rest"]
    R -->|buy| H
    R -->|do nothing| R
    H -->|do nothing| H
```

*Figure: three states for the cooldown stock problem; each arrow is a one-day transition.*

```js
function maxProfit(prices) {
  let hold = -Infinity, sold = 0, rest = 0; // best profit ending the day in each state
  for (const p of prices) {
    const prevSold = sold;
    sold = hold + p;                 // sell what we hold today
    hold = Math.max(hold, rest - p); // keep holding, or buy (only from rest)
    rest = Math.max(rest, prevSold); // stay resting, or finish yesterday's cooldown
  }
  return Math.max(sold, rest);
}
```

Each new state is computed from yesterday's states, so the space is O(1).

## Interval DP in one paragraph

**Burst Balloons**: `dp[l][r]` = max coins from bursting everything strictly between `l` and `r`. Trick: choose `k` as the **last** balloon to burst in `(l, r)`; then its neighbors are exactly `nums[l]` and `nums[r]`, and the left and right parts are independent: `dp[l][r] = max over k of dp[l][k] + dp[k][r] + nums[l]*nums[k]*nums[r]`. Fill by increasing interval length. Time O(n^3).

## Complexity

- Knapsack / subset counting: **time** O(n * W), **space** O(W) with the 1-D array (O(n*W) for the 2-D table). Note this is *pseudo-polynomial*: it depends on the numeric value `W`, not just input size.
- State machine: O(n) time, O(1) space.
- Interval DP: O(n^3) time, O(n^2) space.

## Recognizing the pattern

- "Choose a subset", "can we reach exactly this sum", "number of ways to make an amount", "assign +/- signs": knapsack.
- A daily decision with restrictions between actions: state machine.
- "Best order to remove/burst/split in a range": interval DP; think about the **last** operation.
- Look-alikes: if only sorting and a local choice is needed, it is [greedy](/chapters/greedy-choice-and-exchange). Coin Change (minimum coins) is 1-D DP, covered earlier.

## Common pitfalls

- Wrong loop direction (reusing items in 0/1 knapsack, or not allowing reuse in unbounded).
- Combinations vs permutations: the loop order matters.
- Target Sum: forgetting the parity and negative-target checks.
- State machine: using today's already-updated state instead of yesterday's (save the old value first).
- Initializing "impossible" states with 0 instead of `-Infinity` or `Infinity`.

## Interview talking points

- Define state and choice: "for each item I either take it or skip it, so the state is (item index, remaining capacity)."
- Walk from brute force (2^n subsets) to memoization to a table; mention the 1-D compression last.
- Be ready to say why it is "pseudo-polynomial" and that knapsack is NP-hard in general.
- For state machines, draw the states and arrows on the whiteboard before writing code.
- For interval DP, explain the "last element" trick; it is what makes subproblems independent.

## Further reading

- [Grid DP](/chapters/grid-dp) and [String DP](/chapters/string-dp-lcs-edit-distance) for the 2-D table basics.
- NeetCode "2-D Dynamic Programming" and "1-D Dynamic Programming" playlists.
