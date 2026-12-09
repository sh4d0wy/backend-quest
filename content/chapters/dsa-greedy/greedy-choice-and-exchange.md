---
title: "Greedy: Local Choice & Exchange Argument"
slug: greedy-choice-and-exchange
category: dsa-greedy
order: 1
must: true
xp: 20
summary: Make the best-looking choice at each step, and prove with an exchange argument that it never hurts the final answer.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **greedy** algorithm builds an answer by repeatedly taking the choice that looks best *right now* and never reconsidering it.
- It is only correct when a proof shows that some optimal solution contains the greedy choice. The usual proof is an **exchange argument**: take any optimal solution, swap in the greedy choice, and show it is no worse.
- Typical shape: **sort** by some key, then do one pass keeping a running value (a sum, a count, a "farthest" pointer). Time is O(n log n) for the sort, O(n) for the pass.
- Greedy vs DP: DP tries all choices and keeps the best; greedy commits to one. If you cannot argue why the local choice is safe, you probably need DP.
- Test your greedy idea on a small counterexample before coding.

## Intuition

Making change for 41 cents with US coins: take the biggest coin that fits (25), then 10, 5, 1. That is greedy and happens to be optimal for US coins. With coins `{1, 3, 4}` and target 6, greedy picks `4 + 1 + 1` (3 coins) but `3 + 3` uses 2. Same idea, different data, greedy breaks. This is the key lesson: **greedy is not a technique you apply blindly, it is a claim you must justify**.

## The exchange argument

Say the greedy algorithm picks item `g` first. Let `OPT` be any optimal solution.

1. If `OPT` already contains `g`, done.
2. Otherwise `OPT` contains some other item `x` in the position where `g` would go. **Exchange**: replace `x` with `g`.
3. Show the new solution is still valid and no worse than `OPT`. So an optimal solution containing `g` exists.
4. Repeat for the remaining subproblem.

```mermaid
graph TD
    A["Take any optimal solution OPT"] --> B{"Does OPT contain the greedy choice g?"}
    B -->|yes| E["Done: greedy is consistent with OPT"]
    B -->|no| C["Swap g in for the item x that OPT used instead"]
    C --> D["Still valid and not worse"]
    D --> E
```

*Figure: the exchange argument shows some optimal solution always agrees with the greedy choice.*

Example: Assign Cookies. Children have greed factors, cookies have sizes; maximize satisfied children. Sort both. Give the **smallest cookie that satisfies the least greedy unsatisfied child**. Exchange: if an optimal solution gives that child a bigger cookie, swap it with the smaller one; the child is still happy, and the bigger cookie is now free for someone else, so nothing gets worse.

## Worked example: Maximum Subarray (Kadane's idea)

Array `[-2, 1, -3, 4, -1, 2, 1, -5, 4]`. Greedy rule: a running sum that has gone negative can only hurt whatever comes next, so **drop it and restart**.

| i | x | running sum (after max(x, sum + x)) | best so far |
|---|---|---|---|
| 0 | -2 | -2 | -2 |
| 1 | 1 | 1 | 1 |
| 2 | -3 | -2 | 1 |
| 3 | 4 | 4 | 4 |
| 4 | -1 | 3 | 4 |
| 5 | 2 | 5 | 5 |
| 6 | 1 | 6 | **6** |
| 7 | -5 | 1 | 6 |
| 8 | 4 | 5 | 6 |

## Common greedy shapes

Each of these is a problem pattern with its safety argument in one line.

- **Sort, then match** (Assign Cookies): matching smallest-to-smallest wastes nothing.
- **Collect every upward move** (Best Time to Buy and Sell Stock II): an arbitrary number of transactions allowed, so profit = sum of all positive day-to-day differences.
- **Running total with reset** (Maximum Subarray, Gas Station): if the tank goes negative at station `i` starting from `s`, no start in `[s, i]` works, so restart at `i + 1`. If total gas >= total cost, a solution exists.
- **Group in order** (Hand of Straights): always start the next group at the **smallest** remaining card, since it has no other way to be used. Use a count map plus sorted keys.
- **Filter compatible items** (Merge Triplets to Form Target Triplet): skip any triplet with a value exceeding the target in some position; among the remaining, check each target position is hit.
- **Range of possible values** (Valid Parenthesis String): track `lo` and `hi`, the minimum and maximum possible number of open parentheses, treating `*` as `(`, `)` or empty.

```js
// Kadane: maximum subarray sum
function maxSubArray(nums) {
  let sum = 0, best = -Infinity;
  for (const x of nums) {
    sum = Math.max(x, sum + x); // restart if the old sum is a burden
    best = Math.max(best, sum);
  }
  return best;
}

// Valid Parenthesis String: track the range of possible open counts
function checkValidString(s) {
  let lo = 0, hi = 0;
  for (const ch of s) {
    if (ch === "(") { lo++; hi++; }
    else if (ch === ")") { lo--; hi--; }
    else { lo--; hi++; }            // '*' could be ')' or '('
    if (hi < 0) return false;       // too many ')' even if every '*' is '('
    lo = Math.max(lo, 0);           // can't have negative opens; treat extra '*' as empty
  }
  return lo === 0;
}

// Generic: sort by a key, then a single pass
function greedy(items, key) {
  items.sort((a, b) => key(a) - key(b));
  let state = 0;
  for (const it of items) {
    // if (it is compatible with state) { take it; update state }
  }
  return state;
}
```

## Complexity

- **Time:** O(n) for a single pass, O(n log n) when sorting is needed first. Hand of Straights is O(n log n) with sorted keys.
- **Space:** O(1) for running-value greedies, O(n) when you need a count map.
- The speed is the payoff: DP for the same problem is often O(n^2).

## Recognizing the pattern

- You are asked for a maximum/minimum/feasibility and the input has a natural order (sorted, or an order you can impose).
- A running value would obviously benefit from "throw away the bad prefix" or "always pick the smallest/largest available".
- Constraints like n up to 10^5 or 10^6 suggest O(n log n) or O(n), where DP over states is too slow.
- Look-alikes that need DP: coin change with arbitrary denominations, 0/1 knapsack, longest increasing subsequence in O(n^2). If a greedy attempt has a small counterexample, switch to [DP](/chapters/dp-knapsack-and-state-machines).

## Common pitfalls

- Trusting intuition without testing a counterexample.
- Sorting by the wrong key (for example, by start time when end time is correct, see [interval scheduling](/chapters/interval-scheduling-sweep)).
- Kadane with an initial `best = 0` fails on all-negative arrays.
- Not handling ties or empty input.
- Gas Station: forgetting the global check `totalGas >= totalCost`.

## Interview talking points

- Say "I think a greedy choice works here: always take X. Let me check it against a counterexample." Then try one quickly.
- Argue safety out loud with the exchange argument: "if an optimal answer did not use my choice, I can swap it in without making things worse."
- Contrast with DP: "Greedy commits to one choice, so it is O(n) after sorting; DP would explore all choices and cost O(n^2)."
- Mention what breaks greedy, such as coin systems like `{1, 3, 4}`.
- State complexity including the sort.

## Further reading

- [Greedy: Jumps & Partitions](/chapters/greedy-jump-and-partition)
- [Merge Intervals Pattern](/chapters/merge-intervals-pattern)
- *Algorithm Design* by Kleinberg and Tardos, chapter 4 (greedy algorithms); NeetCode "Greedy" playlist.
