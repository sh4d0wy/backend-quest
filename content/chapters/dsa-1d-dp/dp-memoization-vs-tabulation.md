---
title: "DP: Memoization vs Tabulation"
slug: dp-memoization-vs-tabulation
category: dsa-1d-dp
order: 1
must: true
xp: 20
summary: Dynamic programming solves overlapping subproblems once, top-down by caching recursion (memoization) or bottom-up by filling a table (tabulation).
readingMinutes: 20
exercises: []
---

## TL;DR

- **Dynamic programming (DP)** applies when a problem has **overlapping subproblems** (the same smaller question is asked many times) and **optimal substructure** (the answer is built from answers to smaller questions).
- Recipe: (1) define the **state** ("`dp[i]` = best answer for the first `i` items"), (2) write the **recurrence** (how `dp[i]` comes from smaller states), (3) set the **base cases**, (4) decide the **order** and the final answer.
- **Memoization** = recursion + a cache (top-down). Easiest to write: take the brute-force recursion and add a `Map`.
- **Tabulation** = fill an array from base cases upward (bottom-up). No recursion, easy to space-optimize.
- Interview path: brute force (exponential) -> memoization (polynomial) -> tabulation -> keep only the last few values (O(1) space).

## Intuition

Fibonacci is the standard example. `fib(n) = fib(n-1) + fib(n-2)`. A naive recursion recomputes `fib(3)` again and again: the call tree has about 2^n nodes, but only n + 1 *distinct* subproblems. DP is the observation "stop recomputing; remember."

Climbing Stairs is the same shape: to reach step `n` you came from step `n-1` (one step) or `n-2` (two steps), so `ways(n) = ways(n-1) + ways(n-2)`. Min Cost Climbing Stairs changes "sum" to "min of costs": `best(i) = cost[i] + min(best(i-1), best(i-2))`. Same skeleton, different combiner.

## How it works

```mermaid
graph TD
  F5["fib(5)"] --> F4["fib(4)"]
  F5 --> F3a["fib(3)"]
  F4 --> F3b["fib(3)"]
  F4 --> F2a["fib(2)"]
  F3a --> F2b["fib(2)"]
  F3a --> F1a["fib(1)"]
  F3b --> F2c["fib(2)"]
  F3b --> F1b["fib(1)"]
```

*Figure: the naive call tree for fib(5); fib(3) and fib(2) are computed repeatedly, which is the overlap DP removes.*

### Step 1: brute force (recursion)

```js
const ways = (n) => (n <= 1 ? 1 : ways(n - 1) + ways(n - 2)); // O(2^n)
```

### Step 2: memoization (top-down)

```js
function climbMemo(n, memo = new Map()) {
  if (n <= 1) return 1;                       // base cases
  if (memo.has(n)) return memo.get(n);        // already solved
  const res = climbMemo(n - 1, memo) + climbMemo(n - 2, memo);
  memo.set(n, res);
  return res;
}
```

Each of the n states is computed once, so O(n) time, O(n) space (cache + recursion depth).

### Step 3: tabulation (bottom-up)

```js
function climbTab(n) {
  const dp = Array(n + 1).fill(0);
  dp[0] = dp[1] = 1;
  for (let i = 2; i <= n; i++) dp[i] = dp[i - 1] + dp[i - 2];
  return dp[n];
}
```

### Step 4: space optimization

`dp[i]` needs only the previous two values, so keep two variables:

```js
function climbO1(n) {
  let prev = 1, cur = 1;                      // ways(0), ways(1)
  for (let i = 2; i <= n; i++) [prev, cur] = [cur, prev + cur];
  return cur;                                  // O(n) time, O(1) space
}
```

```mermaid
flowchart LR
  A[Brute force recursion] --> B[Add cache: memoization]
  B --> C[Flip to loops: tabulation]
  C --> D[Keep only last states: O of 1 space]
```

*Figure: the usual progression of an interview DP answer.*

## Memoization vs tabulation

| | Memoization (top-down) | Tabulation (bottom-up) |
|---|---|---|
| Style | Recursive + `Map`/array cache | Iterative loops |
| Computes | Only states actually reached | All states in the range |
| Ordering | Automatic (recursion resolves it) | You must pick a valid order |
| Stack risk | Deep recursion (n = 100,000 may overflow) | None |
| Space optimization | Hard | Easy (rolling variables) |
| Best for | Getting a correct solution fast; sparse state space | Final, tight solution |

## Template

```js
// Generic top-down skeleton
function solve(input) {
  const memo = new Map();
  const go = (state) => {
    if (isBase(state)) return baseValue(state);
    const key = encode(state);                 // number or string
    if (memo.has(key)) return memo.get(key);
    let best = /* identity: Infinity, 0, ... */ 0;
    for (const choice of choices(state)) best = combine(best, go(next(state, choice)));
    memo.set(key, best);
    return best;
  };
  return go(startState);
}
```

How to find the state: ask "what is the smallest set of facts that fully describes where I am?" For stairs it is just the step index. If the cache key is too big (a whole array), your state is wrong.

## Complexity

- Time = (number of distinct states) x (work per state). Stairs: n states x O(1) = O(n).
- Space = states stored. Rolling variables cut it to O(1) when each state depends on a bounded window of earlier ones.
- Without memoization the same recurrence is typically exponential (here about O(2^n), more precisely O(phi^n)).

## Recognizing the pattern

Signals: "number of ways to...", "minimum/maximum cost to...", "is it possible to...", choices made step by step, and a brute force that recurses with obviously repeating arguments.

- Greedy look-alike: if a locally best choice is provably safe, no DP is needed (see [Greedy](/chapters/greedy-choice-and-exchange)). If a counterexample to greedy exists (coins 1, 3, 4 for amount 6), you need DP.
- "Generate all subsets/permutations" asks for the actual lists, which is backtracking; DP only counts or optimizes.
- Next step: [1-D DP patterns](/chapters/dp-one-dimensional-patterns).

## Common pitfalls

- Missing or wrong **base cases** (`n = 0` and `n = 1`, empty input).
- Off-by-one between `dp` index and the problem's index (`dp[i]` for the first `i` items needs size `n + 1`).
- Memo key that does not capture the whole state (stale results) or captures too much (no reuse).
- Forgetting `memo.has(n)` and using `if (memo[n])`, which treats a cached `0` as missing.
- Tabulation in the wrong order: reading `dp[i-1]` before it is computed.
- Rolling variables updated in the wrong order (use destructuring swap).
- Recursion depth overflow on large n: switch to tabulation.

## Interview talking points

- Start with the brute-force recurrence out loud, then point at the repeated calls: "this recomputes the same subproblem, so I'll cache."
- State the four parts: state, recurrence, base cases, answer.
- Give complexity before and after: exponential to O(n) time.
- Offer both styles and the trade-off: memoization is quicker to write and computes only needed states; tabulation avoids recursion and enables O(1) space.
- Finish with the space optimization and say when it is not possible (if you need to reconstruct the choices, you may need the full table).
- Do not claim DP is "just recursion"; it is recursion with a proven overlap and a finite state space.

## Further reading

- [1-D DP Patterns](/chapters/dp-one-dimensional-patterns) and [Recursion Basics](/chapters/recursion-basics).
- [Big-O & Complexity Analysis](/chapters/big-o-complexity).
- "Dynamic Programming" in the Algorithms chapter by Erickson (free online), chapter 3.
