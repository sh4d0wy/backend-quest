---
title: "Greedy: Jumps & Partitions"
slug: greedy-jump-and-partition
category: dsa-greedy
order: 2
must: false
xp: 10
summary: Sweep once while tracking the farthest reachable index or the last occurrence of a value, to decide jumps or cuts.
readingMinutes: 9
exercises: []
---

## TL;DR

- Some greedy problems are a **single left-to-right sweep** that keeps a boundary: the **farthest index reachable** so far, or the **last position** where a character appears.
- Jump Game: you are stuck only if the current index passes the farthest reachable position.
- Jump Game II: count a jump each time you reach the end of the range covered by the previous jump (a BFS by levels, without a queue).
- Partition Labels: cut when the sweep index equals the largest last-occurrence seen in the current piece.
- All are O(n) time, O(1) or O(alphabet) space.

## Intuition

Instead of asking "which jump should I take from here?" (which branches), ask "what is the **farthest** I could possibly be?" Reachability on a line is *monotonic*: if you can reach index 7, you can also reach every index before it that you passed. So one number, `farthest`, summarizes everything.

## Jump Game: can I reach the last index?

`nums[i]` is the max jump length from `i`. Sweep `i`; if `i > farthest`, index `i` is unreachable, so stop with `false`. Otherwise update `farthest = max(farthest, i + nums[i])`.

Worked: `[2, 3, 1, 1, 4]`

| i | nums[i] | farthest before | reachable? | farthest after |
|---|---------|-----------------|------------|----------------|
| 0 | 2 | 0 | yes | 2 |
| 1 | 3 | 2 | yes | 4 |
| 2 | 1 | 4 | yes | 4 |
| 3 | 1 | 4 | yes | 4 |
| 4 | 4 | 4 | yes | 8 |

`[3, 2, 1, 0, 4]` fails: `farthest` stays 3, so at `i = 4` we have `4 > 3`.

## Jump Game II: minimum number of jumps

Think in **levels**, like BFS. The first jump can land anywhere in `[1, nums[0]]`. Among those, the next jump's reach is the farthest `i + nums[i]`. When `i` reaches the end of the current level, you must take another jump, and the new level ends at the farthest you saw.

```mermaid
graph LR
    A["Index 0"] -->|jump 1 covers| B["Level 1: indices 1..2"]
    B -->|jump 2 covers| C["Level 2: indices 3..4"]
    C --> D["Reached the end"]
```

*Figure: each jump extends coverage to a new window; the answer is the number of windows needed.*

## Partition Labels

Split a string so each letter appears in at most one part; maximize the number of parts. Precompute `last[ch]`. Sweep, keeping `end = max(end, last[s[i]])`. When `i === end`, no letter in this piece appears later: cut.

## Template

```js
function canJump(nums) {
  let farthest = 0;
  for (let i = 0; i < nums.length; i++) {
    if (i > farthest) return false;
    farthest = Math.max(farthest, i + nums[i]);
  }
  return true;
}

function jump(nums) {
  let jumps = 0, curEnd = 0, farthest = 0;
  for (let i = 0; i < nums.length - 1; i++) {   // stop before the last index
    farthest = Math.max(farthest, i + nums[i]);
    if (i === curEnd) { jumps++; curEnd = farthest; }
  }
  return jumps;
}

function partitionLabels(s) {
  const last = {};
  for (let i = 0; i < s.length; i++) last[s[i]] = i;
  const sizes = [];
  let start = 0, end = 0;
  for (let i = 0; i < s.length; i++) {
    end = Math.max(end, last[s[i]]);
    if (i === end) { sizes.push(end - start + 1); start = i + 1; }
  }
  return sizes;
}
```

## Complexity

- **Time:** O(n) for each: one pass (plus one preprocessing pass for Partition Labels).
- **Space:** O(1) for the jump games; O(26) = O(1) for lowercase Partition Labels, O(k) for k distinct characters in general.
- Why not DP? `dp[i] = min over j of dp[j] + 1` is O(n^2). The monotonic structure of reach lets greedy collapse it.

## Recognizing the pattern

- An array of "how far can I move" values, with a reachability or minimum-steps question.
- A string to split into the fewest/most parts where each part must be "self-contained" (all occurrences of a character inside it).
- You can summarize the state by a single boundary that only grows.
- Look-alikes: if jump costs differ or each position has a price, that is [DP](/chapters/dp-knapsack-and-state-machines). If the question needs shortest paths on a general graph, use BFS.

## Common pitfalls

- Jump Game II: looping to `nums.length` instead of `nums.length - 1` adds an extra jump.
- Jump Game: forgetting `i > farthest` early exit, or breaking on a `0` (a zero is fine if something earlier jumps past it).
- Partition Labels: using a first-occurrence map, or cutting when `i` is merely at the end of a letter's *first* piece.
- Single-element array: answer is `true` / `0` jumps.

## Interview talking points

- Explain "farthest reachable" as the one number that summarizes all possibilities, because reach is monotonic.
- Brute force: recursion or DP over positions, O(n^2) or exponential; greedy gives O(n).
- Justify safety: any index at or before `farthest` is reachable, so choosing the max reach never excludes a better option.
- For Jump Game II, say it is BFS by levels without a queue.
- Mention edge cases: length 1, zeros, large jumps.

## Further reading

- [Greedy: Local Choice & Exchange Argument](/chapters/greedy-choice-and-exchange)
- [Interval Scheduling & Sweep Line](/chapters/interval-scheduling-sweep)
- NeetCode "Greedy" playlist.
