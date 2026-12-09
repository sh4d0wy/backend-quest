---
title: Math & Number Tricks
slug: math-number-tricks
category: dsa-math-geometry
order: 1
must: false
xp: 10
summary: Digit manipulation, fast exponentiation, string arithmetic and modeling points with hash maps for common interview problems.
readingMinutes: 12
exercises: []
---

## TL;DR

- Most "math" interview problems are not advanced math; they test careful **digit handling**, **edge cases** and a few reusable tricks.
- Digits: use `n % 10` to read the last digit and `Math.floor(n / 10)` to drop it. Build numbers with `result * 10 + digit`.
- **Fast exponentiation** (Pow(x, n)): square the base and halve the exponent, O(log n) instead of O(n).
- **Grade-school arithmetic on strings** (Multiply Strings, Plus One): work from the right with a carry; never convert huge numbers to `Number`.
- **Cycle detection** (Happy Number): a repeated value means a loop; use a Set or Floyd's fast/slow pointers.
- **Points and geometry** (Detect Squares): store point counts in a hash map and check the other corners.

## Digit manipulation

Palindrome Number: reverse the number and compare, or reverse only **half** to avoid overflow and string conversion.

```js
function reverseDigits(n) {
  let rev = 0;
  while (n > 0) {
    rev = rev * 10 + (n % 10);
    n = Math.floor(n / 10);
  }
  return rev;
}
```

Happy Number repeatedly replaces `n` by the sum of the squares of its digits; the answer is whether it reaches 1. Numbers either hit 1 or enter a cycle, so track seen values.

```js
function isHappy(n) {
  const seen = new Set();
  while (n !== 1 && !seen.has(n)) {
    seen.add(n);
    let sum = 0;
    for (let x = n; x > 0; x = Math.floor(x / 10)) sum += (x % 10) ** 2;
    n = sum;
  }
  return n === 1;
}
```

Roman to Integer: a symbol smaller than the one on its right is subtracted (`IV` = 4), otherwise added. One pass with a value map.

Fizz Buzz: check divisibility by 15 (or both 3 and 5) **first**, then 3, then 5.

## Fast exponentiation

`x^n = (x^(n/2))^2` when `n` is even, and `x * x^(n-1)` when odd. Each step halves `n`, so about log2(n) steps.

```mermaid
graph TD
    A["pow(2, 10)"] --> B["pow(4, 5)"]
    B --> C["4 * pow(4, 4)"]
    C --> D["pow(16, 2)"]
    D --> E["pow(256, 1)"]
    E --> F["256 * pow(256, 0) = 256"]
```

*Figure: recursive halving of the exponent for 2^10, which reaches exponent 0 after about log2(10) steps.*

```js
function myPow(x, n) {
  if (n < 0) { x = 1 / x; n = -n; }   // careful: n = -2^31 negated is fine in JS (doubles)
  let result = 1;
  while (n > 0) {
    if (n % 2 === 1) result *= x;     // odd bit: take one factor
    x *= x;
    n = Math.floor(n / 2);
  }
  return result;
}
```

Trace for `2^10`: n=10 (even) x=4; n=5 (odd) result=4, x=16; n=2 x=256; n=1 result=4*256=1024. 

## String arithmetic

Plus One: walk from the last digit; if it is below 9, increment and return; otherwise set to 0 and continue. If you fall off the front, prepend 1 (`[9,9]` becomes `[1,0,0]`).

Multiply Strings: the product of an `m`-digit and an `n`-digit number has at most `m + n` digits. Digit `i` of `a` times digit `j` of `b` contributes to positions `i + j` and `i + j + 1`.

```js
function multiply(a, b) {
  if (a === "0" || b === "0") return "0";
  const res = new Array(a.length + b.length).fill(0);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const sum = (a.charCodeAt(i) - 48) * (b.charCodeAt(j) - 48) + res[i + j + 1];
      res[i + j + 1] = sum % 10;
      res[i + j] += Math.floor(sum / 10);   // carry
    }
  }
  while (res[0] === 0) res.shift();
  return res.join("");
}
```

## Points on a plane: Detect Squares

Store `count[x,y]` in a Map. To count squares with a query point `(qx, qy)`: for every stored point `(x, y)` that is diagonal to the query (`|x - qx| === |y - qy|` and not zero), the other two corners are `(x, qy)` and `(qx, y)`. The number of squares from that diagonal is `count(x,y) * count(x,qy) * count(qx,y)`. Handling duplicates by multiplying counts is the point of the hash map.

## Complexity

- Digit loops: O(d), where `d` is the number of digits (O(log n)).
- Fast exponentiation: O(log n) time, O(1) space iteratively.
- Multiply Strings: O(m * n) time, O(m + n) space.
- Happy Number: the sequence of digit-square sums stays small, so O(log n) steps with a Set; Floyd gives O(1) space.
- Detect Squares: add is O(1); count is O(p) over p stored distinct points.

## Recognizing the pattern

- Numbers too big for built-in types, or a rule to apply digit by digit: simulate on the digits/strings.
- A power with a large exponent: repeated squaring.
- "Does the process ever repeat": cycle detection.
- "Count shapes among points": hash map of points; fix a diagonal.
- Look-alikes: if the problem is really about bits (power of two, counting set bits), see [Bitwise Operators](/chapters/bitwise-operators-and-xor).

## Common pitfalls

- Integer division: `/` in JavaScript gives a float; use `Math.floor` (or `Math.trunc` for negatives).
- Number precision: values above `2^53 - 1` lose precision (use `BigInt` or digit arrays when needed).
- Negative numbers are not palindromes; handle numbers ending in 0 for the half-reversal trick.
- Negative exponents and `n = 0` in `pow`.
- Leading zeros in multiplication results, and the "0" special case.
- Fizz Buzz ordering of the checks.

## Interview talking points

- State the brute force and the trick: "repeated multiplication is O(n); squaring halves the exponent, so O(log n)."
- Mention overflow and precision up front; interviewers like the awareness.
- For string arithmetic, explain the carry and the result-length bound `m + n`.
- For Happy Number, name both solutions: a Set (simple) and fast/slow pointers (O(1) space).
- Ask clarifying questions about negatives, zero and limits.

## Further reading

- [Matrix Manipulation](/chapters/matrix-manipulation)
- [Bitwise Operators & XOR Tricks](/chapters/bitwise-operators-and-xor)
- MDN: `Number.MAX_SAFE_INTEGER`, `BigInt`.
