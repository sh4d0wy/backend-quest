---
title: Recursion Basics
slug: recursion-basics
category: dsa-foundations
order: 3
must: true
xp: 20
summary: Solve a problem by calling the same function on a smaller input, with a base case that stops the calls.
readingMinutes: 14
exercises: []
---

## TL;DR

- A **recursive** function solves a problem by calling itself on a *smaller* version of the same problem, until it reaches a **base case** it can answer directly.
- Every recursive function needs two things: a **base case** (when to stop) and a **recursive case** that moves *toward* the base case.
- Each call lives on the **call stack**. Depth `d` costs `O(d)` space, and too deep causes a stack overflow (`RangeError: Maximum call stack size exceeded`).
- If a function makes **two or more** recursive calls on overlapping subproblems (naive Fibonacci), time explodes to `O(2^n)`. The cure is **memoization** (cache results), the doorway to dynamic programming.
- Recursion is the foundation for trees, graphs (DFS), backtracking and divide and conquer.

## Intuition

Russian nesting dolls: to count the dolls, open the outer one. If it is empty (base case), the answer is 1. Otherwise the answer is `1 + count(the doll inside)`. You solved a smaller version of the same problem and added a bit of work.

The recipe to design any recursive function:

1. **Define what the function returns** for input `x`, in one sentence ("returns the sum of the array from index `i` to the end").
2. **Base case**: the smallest inputs you can answer without recursion.
3. **Recursive case**: assume the function already works for smaller inputs (trust it), and use that answer to build the answer for `x`.
4. Check that every recursive call is strictly *smaller*, so you reach the base case.

## Worked example: factorial and reverse

`factorial(4) = 4 * 3 * 2 * 1`. In terms of itself: `factorial(n) = n * factorial(n - 1)`, with `factorial(0) = 1`.

```js
function factorial(n) {
  if (n <= 1) return 1;            // base case
  return n * factorial(n - 1);     // recursive case, smaller input
}
```

Trace for `factorial(3)`:

1. `factorial(3)` waits for `factorial(2)`.
2. `factorial(2)` waits for `factorial(1)`.
3. `factorial(1)` returns `1` (base case).
4. `factorial(2)` returns `2 * 1 = 2`.
5. `factorial(3)` returns `3 * 2 = 6`.

```mermaid
graph TD
    A["factorial(3)"] --> B["factorial(2)"]
    B --> C["factorial(1)"]
    C --> D["returns 1"]
    D --> E["returns 2 * 1 = 2"]
    E --> F["returns 3 * 2 = 6"]
```

*Figure: The call stack grows down to the base case, then results flow back up as each call returns.*

Reversing a string recursively shows the "smaller input" idea on arrays and strings too:

```js
// reverse(s) = reverse(everything after the first char) + first char
function reverse(s) {
  if (s.length <= 1) return s;               // base: empty or one char
  return reverse(s.slice(1)) + s[0];
}
```

(That version copies on every call, so it is `O(n^2)`. For an in-place array version, recurse on two indices instead: swap `a[l]` and `a[r]`, then recurse on `l + 1, r - 1`, stopping when `l >= r`.)

## The call stack and why depth matters

Every call pushes a **frame** (arguments, local variables, return address). The frame is popped when the call returns. Node's default stack allows roughly 10,000 frames. A recursion `n = 100000` deep will crash.

So when you analyze recursion, track two things:

- **Time** = number of calls x work per call.
- **Space** = the maximum depth of the stack (plus anything you allocate).

JavaScript engines do not do tail-call optimization in practice, so a "tail-recursive" function still uses `O(n)` stack. If the depth could be huge, convert to a loop.

## Two shapes of recursion

**Linear recursion** (one call per level) like factorial: `n` calls, `O(n)` time, `O(n)` stack.

**Branching recursion** (two or more calls per level) like Fibonacci:

```js
function fib(n) {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}
```

`fib(5)` computes `fib(3)` twice, `fib(2)` three times. The call tree roughly doubles at each level, so time is about `O(2^n)`.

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

*Figure: Part of the call tree of fib(5). The same subproblems (fib(3), fib(2)) are recomputed many times.*

### Fix with memoization

Store each answer the first time you compute it:

```js
function fibMemo(n, memo = new Map()) {
  if (n <= 1) return n;
  if (memo.has(n)) return memo.get(n);
  const result = fibMemo(n - 1, memo) + fibMemo(n - 2, memo);
  memo.set(n, result);
  return result;
}
```

Now each `n` is computed once: `O(n)` time, `O(n)` space. Or go bottom-up with two variables for `O(n)` time and `O(1)` space:

```js
function fibIter(n) {
  let a = 0, b = 1;
  for (let i = 0; i < n; i++) [a, b] = [b, a + b];
  return a;
}
```

This is the seed of [dynamic programming](/chapters/dp-memoization-vs-tabulation).

## A general template

```js
function solve(input) {
  // 1. base case(s): smallest inputs, answered directly
  if (isSmallest(input)) return baseAnswer(input);

  // 2. break into smaller input(s), recurse, trust the results
  const smaller = solve(shrink(input));

  // 3. combine the smaller answer with this level's work
  return combine(input, smaller);
}
```

## Complexity

- **Time**: (number of calls) x (work per call). Linear recursion is `O(n)`; two branches with depth `n` is `O(2^n)`; halving the input per call (binary search) is `O(log n)`.
- **Space**: the maximum stack depth. `O(n)` for linear recursion, `O(log n)` for halving recursion, plus any memo table.
- Memoization changes branching recursion from `O(2^n)` to `O(number of distinct subproblems x work each)`.

## Recognizing the pattern

Signals for recursion:

- The problem is naturally **self-similar**: a tree, nested structure, "the rest of the list", "the left half".
- You can say "the answer for `n` uses the answer for a smaller `n`".
- Definitions in the statement are recursive (Fibonacci, factorial, powers).
- Later topics (trees, DFS, backtracking) are all recursive at heart.

Look-alike: if each step only needs the previous state and the depth could be large, a simple **loop** is safer and uses `O(1)` space.

## Common pitfalls

- **Missing or wrong base case**: infinite recursion and a stack overflow. Check `n = 0`, empty array, `null`.
- **Not shrinking**: calling with the same or bigger input.
- **Off-by-one in the base case**: `n <= 1` versus `n === 0` changes results for `n = 1`.
- **Recomputing overlapping subproblems** without a memo (exponential blowup).
- **Forgetting to return** the recursive result (`fib(n-1) + fib(n-2)` without `return` gives `undefined`).
- **Mutating shared state** (a shared array or object) across calls and not undoing it.
- **Hidden copies**: `slice` in each call turns `O(n)` into `O(n^2)`; pass indices instead.
- **Huge depth** (100k): convert to iteration or an explicit stack.

## Interview talking points

- Start with: "The base case is ..., and each call reduces the problem by ...".
- Write the function's contract in a sentence before coding it; it keeps the logic honest.
- Walk through a tiny trace (`n = 3`) to prove the base and recursive cases agree.
- Give time as calls x work, and space as maximum depth. Do not forget the stack.
- If the call tree has repeated nodes, say "this is overlapping subproblems; memoize" and give the new complexity.
- Offer the iterative version and say when you would prefer it (deep inputs, no tail-call optimization in JS).

## Further reading

- [Big-O & Complexity Analysis](/chapters/big-o-complexity): counting calls.
- [Sorting Basics](/chapters/sorting-basics): merge sort is divide and conquer recursion.
- [Binary Search: The Classic](/chapters/binary-search-classic): recursion that halves the input.
- Visualize call stacks at pythontutor.com (set the language to JavaScript).
