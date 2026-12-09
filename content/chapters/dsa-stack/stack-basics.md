---
title: Stack Basics
slug: stack-basics
category: dsa-stack
order: 1
must: true
xp: 20
summary: A last-in-first-out structure used to match nested pairs, undo work, and evaluate expressions by pushing and popping the most recent item.
readingMinutes: 11
exercises: []
---

## TL;DR

- A **stack** is last-in, first-out (LIFO): you only touch the top. `push` and `pop` are O(1).
- In JavaScript an array already is one: `arr.push(x)`, `arr.pop()`, `arr[arr.length - 1]` to peek.
- Use a stack whenever the **most recent unfinished thing** must be handled first: matching brackets, nested structures, undo, expression evaluation, DFS (the call stack is a stack).
- Extra-state trick: store `(value, extra)` pairs, e.g. "value plus the minimum so far", to answer queries in O(1) (Min Stack).

## Intuition

A stack of plates: you add and remove from the top only. Nested things behave the same way. In `( [ { } ] )` the last bracket opened must be the first one closed. When you meet `}` you ask "what was opened most recently?" and the stack answers instantly.

## How it works

Valid Parentheses on `"([)]"`:

```text
'('  push            stack: (
'['  push            stack: ( [
')'  top is '[' != '(' -> invalid
```

and on `"{[]}"`:

```text
'{' push -> '[' push -> ']' matches top '[' pop -> '}' matches top '{' pop -> stack empty: valid
```

```mermaid
flowchart TD
  A["Read next character c"] --> B{"Opening bracket?"}
  B -- yes --> C["push c"]
  B -- no --> D{"Stack empty or top does not match c?"}
  D -- yes --> X["Return false"]
  D -- no --> E["pop"]
  C --> F{"More input?"}
  E --> F
  F -- yes --> A
  F -- no --> G{"Stack empty?"}
  G -- yes --> OK["Return true"]
  G -- no --> X
```

*Figure: bracket matching pushes openers and pops on a matching closer; a leftover stack means unmatched openers.*

### Three recurring uses

1. **Matching/nesting**: brackets, HTML tags, decoding nested strings.
2. **Evaluating expressions**: Reverse Polish Notation. Numbers are pushed; an operator pops two operands (the right operand is popped first), computes, and pushes the result. Mind division: truncate toward zero with `Math.trunc`.
3. **Stack with extra info**: Min Stack keeps, with each pushed value, the minimum at that moment, so `getMin` is O(1) and `pop` simply discards both.

## Template

```js
// Matching pairs
function isValid(s) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  for (const c of s) {
    if (c in pairs) {
      if (stack.pop() !== pairs[c]) return false; // pop of empty is undefined
    } else stack.push(c);
  }
  return stack.length === 0;
}

// Stack with O(1) min
class MinStack {
  constructor() { this.s = []; }               // entries: [value, minSoFar]
  push(v) {
    const min = this.s.length ? Math.min(v, this.s[this.s.length - 1][1]) : v;
    this.s.push([v, min]);
  }
  pop() { this.s.pop(); }
  top() { return this.s[this.s.length - 1][0]; }
  getMin() { return this.s[this.s.length - 1][1]; }
}

// Reverse Polish Notation
function evalRPN(tokens) {
  const st = [];
  for (const t of tokens) {
    if (['+', '-', '*', '/'].includes(t)) {
      const b = st.pop(), a = st.pop();         // b is the right operand
      st.push(t === '+' ? a + b : t === '-' ? a - b : t === '*' ? a * b : Math.trunc(a / b));
    } else st.push(Number(t));
  }
  return st[0];
}
```

## Complexity

- **Time**: O(n) for a single pass; every element is pushed and popped at most once. `push`, `pop`, `peek` are O(1).
- **Space**: O(n) in the worst case (e.g. `"(((((("`).
- Min Stack: O(1) per operation, O(n) extra space for the stored minima.

## Recognizing the pattern

Signals:

- Nested or paired structure ("valid", "balanced", "matching").
- "Undo the last step", "most recent", "evaluate this postfix/infix expression".
- You convert recursion into a loop with an explicit stack.

Look-alikes:

- First-in-first-out needs a queue, not a stack.
- "Next greater/smaller element" uses a stack, but a special ordered one: [monotonic stack](/chapters/monotonic-stack).
- Counting brackets with only one type can be done with a single counter; a stack is needed once there are several types.

## Common pitfalls

- Popping from an empty stack (`)` as first character). In JS `pop()` returns `undefined`, which silently mismatches; make the check explicit.
- Returning `true` without checking the stack is empty at the end (`"(("`).
- Odd-length strings can never be valid; an easy early exit.
- RPN operand order: `a - b` where `b` was popped first. Division must truncate toward zero (`Math.trunc`), not `Math.floor` for negatives.
- Using `shift()`/`unshift()` instead of `push()`/`pop()`: O(n).
- Min Stack: storing only a single global minimum breaks after the minimum is popped.

## Interview talking points

- Say the key property: "the thing I must close first is the one I opened last, which is LIFO, so a stack fits."
- Explain what is pushed (characters, indices, or pairs) and what each pop means.
- Clarify input assumptions: only brackets? empty string valid? Integer division rules in RPN.
- For Min Stack, explain the trade: O(n) extra space buys O(1) `getMin`; the alternative scanning for the min is O(n).
- Mention that recursion uses the call stack, and deep recursion can overflow; an explicit stack avoids that.

## Further reading

- [Monotonic Stack](/chapters/monotonic-stack), the next topic.
- [Recursion Basics](/chapters/recursion-basics) for the call stack.
- [Tree DFS & Traversals](/chapters/tree-dfs-traversals) for iterative DFS with an explicit stack.
