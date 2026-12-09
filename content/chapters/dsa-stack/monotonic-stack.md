---
title: Monotonic Stack
slug: monotonic-stack
category: dsa-stack
order: 2
must: true
xp: 20
summary: A stack kept in increasing or decreasing order so each element finds its next greater or smaller neighbor in amortized O(n).
readingMinutes: 13
exercises: []
---

## TL;DR

- A **monotonic stack** keeps its contents sorted (always decreasing or always increasing). Before pushing a new element you **pop everything that breaks the order**.
- The moment an element is popped, the new element is exactly the answer for it: "next greater element", "next smaller element", "days until a warmer day".
- Store **indices** (so you can compute distances and look up values).
- Each element is pushed once and popped once: O(n) total, even with a `while` inside a `for`.
- Typical triggers: "next greater/smaller", "how many days until", "largest rectangle", "span".

## Intuition

Imagine people standing in a line facing right, and for each person you want to know who is the first taller person to their right. Walk from left to right with a list of people still "waiting" for someone taller. When a new person arrives, every waiting person shorter than them has found their answer and leaves the list. Everyone taller keeps waiting. The waiting list is therefore always decreasing in height: that is the monotonic stack.

## How it works

Daily Temperatures: for each day, how many days until a warmer day? `temps = [73, 74, 75, 71, 69, 72, 76, 73]`. The stack holds indices of days still waiting.

```text
i=0 73: stack []        -> push 0                 stack [0]
i=1 74: 74 > 73 -> pop 0, ans[0]=1  -> push 1     stack [1]
i=2 75: pop 1, ans[1]=1 -> push 2                 stack [2]
i=3 71: push 3                                    stack [2,3]
i=4 69: push 4                                    stack [2,3,4]
i=5 72: pop 4 (ans 1), pop 3 (ans 2) -> push 5    stack [2,5]
i=6 76: pop 5 (ans 1), pop 2 (ans 4) -> push 6    stack [6]
i=7 73: push 7                                    stack [6,7]  (6 and 7 stay 0)
```

```mermaid
flowchart TD
  A["For each index i"] --> B{"Stack not empty and nums[i] > nums[top]?"}
  B -- yes --> C["pop top, answer for top = i"]
  C --> B
  B -- no --> D["push i"]
  D --> E["next i"]
  E --> A
```

*Figure: new element pops every smaller waiting index (resolving their answers), then waits itself.*

### Variations

- **Direction**: for "next greater" keep a decreasing stack and pop while `nums[i] > nums[top]`; for "next smaller" keep an increasing stack and pop while `nums[i] < nums[top]`.
- **Previous** greater/smaller: after popping, the new top (if any) is the answer for `i`.
- **Largest Rectangle in Histogram**: keep an increasing stack of bar indices. When a shorter bar `i` arrives, each popped bar of height `h` is finished: its rectangle spans from just after the new top to `i - 1`, so width is `i - top - 1` (or `i` if the stack is empty). Add a sentinel `0` bar at the end to flush everything.
- **Car Fleet**: sort cars by position from the closest to the target; compute arrival times; a car that arrives no later than the one ahead joins its fleet. A stack of arrival times keeps only slower fleets (or just count increases).

## Template

```js
// Next greater element distance (days until warmer)
function dailyTemperatures(temps) {
  const ans = new Array(temps.length).fill(0);
  const stack = [];                              // indices, temps decreasing
  for (let i = 0; i < temps.length; i++) {
    while (stack.length && temps[i] > temps[stack[stack.length - 1]]) {
      const j = stack.pop();
      ans[j] = i - j;
    }
    stack.push(i);
  }
  return ans;                                    // leftovers keep 0
}

// Largest rectangle in a histogram
function largestRectangle(heights) {
  const stack = [];                              // indices, heights increasing
  let best = 0;
  for (let i = 0; i <= heights.length; i++) {
    const h = i === heights.length ? 0 : heights[i];   // sentinel
    while (stack.length && h < heights[stack[stack.length - 1]]) {
      const height = heights[stack.pop()];
      const left = stack.length ? stack[stack.length - 1] : -1;
      best = Math.max(best, height * (i - left - 1));
    }
    stack.push(i);
  }
  return best;
}
```

## Complexity

- **Time**: O(n). Each index is pushed once and popped at most once, so the inner `while` is amortized O(1). (Car Fleet adds an O(n log n) sort.)
- **Space**: O(n) for the stack and the answer array.
- Brute force scans right from every element: O(n²).

## Recognizing the pattern

Signals:

- "For each element, find the **next/previous** greater/smaller element."
- "How many days/steps until..." or "span" questions.
- Rectangles or areas bounded by the nearest lower bar.

Look-alikes:

- Plain bracket matching: [basic stack](/chapters/stack-basics), no ordering needed.
- Window maximum: a monotonic **deque** with removal from the front too, see [fixed-size window](/chapters/fixed-size-sliding-window).
- Need the k-th largest overall: use a [heap](/chapters/heap-basics-top-k).

## Common pitfalls

- Pushing **values** instead of indices, then not being able to compute distances.
- Wrong comparison direction, or `>` vs `>=` for equal values (decide: should equal values resolve each other?). In histograms equal heights are fine either way.
- Forgetting the leftover elements: they have no answer (use `0`, `-1`, or the sentinel trick).
- Width calculation in the histogram: use the **new** top after popping, not the popped index.
- Forgetting that `nums[stack.at(-1)]` on an empty stack is undefined; check `stack.length` first.
- Circular arrays (Next Greater Element II) need two passes over `2n` indices.

## Interview talking points

- Brute force first: for each element scan right, O(n²).
- "I keep a stack of elements still waiting for an answer; it stays sorted because anything smaller than the newcomer is resolved and removed."
- Justify O(n): each element enters and leaves once, so the nested loop does not mean quadratic.
- State clearly what the stack stores (indices) and the invariant (decreasing values).
- For the histogram, explain why a popped bar's rectangle is bounded by the new top (previous smaller) and the current bar (next smaller).
- Offer the trade-off: O(n) extra memory buys linear time.

## Further reading

- [Stack Basics](/chapters/stack-basics), the previous topic.
- [Fixed-Size Sliding Window](/chapters/fixed-size-sliding-window) for the monotonic deque.
- [Big-O & Complexity Analysis](/chapters/big-o-complexity) for amortized analysis.
