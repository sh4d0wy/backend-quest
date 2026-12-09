---
title: Bit Counting & Masks
slug: bit-counting-and-masks
category: dsa-bit-manipulation
order: 2
must: false
xp: 10
summary: Count set bits, build masks and reverse bit patterns using shifts and tricks like n & (n - 1) that clear the lowest set bit.
readingMinutes: 9
exercises: []
---

## TL;DR

- **Counting set bits** (Number of 1 Bits, Hamming weight): loop with `n & (n - 1)`, which removes the lowest 1 each time, so the loop runs once per set bit.
- **Hamming Distance** between `x` and `y` = number of set bits in `x ^ y` (XOR marks the positions that differ).
- **Counting Bits** for every number `0..n`: `bits[i] = bits[i >> 1] + (i & 1)`, a tiny DP reusing earlier answers in O(n).
- **Reverse Bits**: read the lowest bit, shift it into the result from the other side, 32 times. Finish with `>>> 0` for an unsigned result.
- **Masks**: `1 << k` selects bit `k`; `x & mask` tests, `x | mask` sets, `x & ~mask` clears, `x ^ mask` toggles.
- JavaScript bitwise operators use 32-bit signed ints; use `>>>` for unsigned shifts (see [Bitwise Operators & XOR Tricks](/chapters/bitwise-operators-and-xor)).

## Masks: test, set, clear, toggle

| Goal | Expression |
|------|------------|
| Test bit k | `(x >> k) & 1` or `(x & (1 << k)) !== 0` |
| Set bit k | `x \| (1 << k)` |
| Clear bit k | `x & ~(1 << k)` |
| Toggle bit k | `x ^ (1 << k)` |
| Lowest set bit | `x & -x` |
| Clear lowest set bit | `x & (x - 1)` |

## Why `n & (n - 1)` clears the lowest 1

Subtracting 1 flips the lowest set bit to 0 and every zero below it to 1. ANDing with the original therefore wipes out exactly that bit.

```mermaid
graph LR
    A["n = 101100"] --> B["n - 1 = 101011"]
    B --> C["n & (n - 1) = 101000"]
    C --> D["Count 1 step, repeat until 0"]
```

*Figure: one step of Brian Kernighan's trick removes the lowest set bit of 101100.*

So the number of loop iterations equals the number of 1 bits: at most 32, usually far fewer than checking all 32 positions.

## Counting Bits (0 to n)

Calling the single-number routine for every `i` is O(n log n). Instead, notice that `i` is `i >> 1` plus possibly a final bit:

`bits[i] = bits[i >> 1] + (i & 1)`.

| i | binary | i >> 1 | bits[i >> 1] | i & 1 | bits[i] |
|---|--------|--------|--------------|-------|---------|
| 0 | 000 | 0 | 0 | 0 | 0 |
| 1 | 001 | 0 | 0 | 1 | 1 |
| 2 | 010 | 1 | 1 | 0 | 1 |
| 3 | 011 | 1 | 1 | 1 | 2 |
| 4 | 100 | 2 | 1 | 0 | 1 |
| 5 | 101 | 2 | 1 | 1 | 2 |

## Reverse Bits and Reverse Integer

Reverse Bits (32-bit): take the last bit of `n`, push it onto `result`, and shift `n` right.

Reverse Integer is a different thing: it reverses **decimal digits** (`123` becomes `321`), using `% 10` and `* 10` as in [Math & Number Tricks](/chapters/math-number-tricks), with an overflow check against the 32-bit range. It sits here only because both are "reverse" problems; no bit tricks are required.

## Template

```js
function hammingWeight(n) {
  let count = 0;
  while (n !== 0) {
    n &= n - 1;           // drop the lowest set bit
    count++;
  }
  return count;           // for an input read as unsigned, convert first: n >>> 0 then loop while (n)
}

const hammingDistance = (x, y) => hammingWeight(x ^ y);

function countBits(n) {
  const bits = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) bits[i] = bits[i >> 1] + (i & 1);
  return bits;
}

function reverseBits(n) {
  let result = 0;
  for (let i = 0; i < 32; i++) {
    result = (result << 1) | (n & 1);   // append lowest bit of n
    n >>>= 1;                            // unsigned shift
  }
  return result >>> 0;                   // show as unsigned
}

function reverseInteger(x) {
  const sign = Math.sign(x);
  x = Math.abs(x);
  let rev = 0;
  while (x > 0) { rev = rev * 10 + (x % 10); x = Math.floor(x / 10); }
  rev *= sign;
  return rev < -(2 ** 31) || rev > 2 ** 31 - 1 ? 0 : rev;
}
```

Edge note: if the input is a negative JS number (high bit set), `n &= n - 1` still works because 32-bit two's complement subtraction behaves consistently, and the loop ends in at most 32 iterations.

## Complexity

- `hammingWeight`: O(k) where `k` is the number of set bits (at most 32, so O(1) for 32-bit input).
- `countBits`: O(n) time, O(n) space for the output.
- `reverseBits`: O(32) = O(1).
- `reverseInteger`: O(number of digits).

## Recognizing the pattern

- "Number of 1 bits", "how many bits differ", "bit counts for every number up to n".
- "Reverse the bits of a 32-bit integer".
- Flags or subsets packed into an integer (a bitmask), where you toggle or test individual positions.
- Look-alikes: "reverse integer" is digit manipulation, not bits. Questions about parity or XOR cancellation are in [Bitwise Operators & XOR Tricks](/chapters/bitwise-operators-and-xor).

## Common pitfalls

- Operator precedence: write `(x >> k) & 1`, and `(n & 1) === 0`, with parentheses.
- Sign problems: `>>` keeps the sign bit, `>>>` does not; loops with `n >> 1` on negatives never reach 0.
- Returning a negative number from `reverseBits` because the result's top bit is set; use `>>> 0`.
- Shifts by 32 or more wrap around (the shift count is taken modulo 32).
- Overflow check in Reverse Integer: check the final value; do not rely on `Number` arithmetic overflowing like in other languages.

## Interview talking points

- Start with the loop over 32 positions, then improve: "`n & (n - 1)` clears the lowest set bit, so I only iterate once per 1 bit."
- Explain Hamming distance as "XOR, then count ones."
- For Counting Bits, say you reuse the answer for `i >> 1`; that is a DP in O(n) instead of O(n log n).
- Mention JavaScript's 32-bit signed semantics and `>>> 0` proactively.
- If time allows, name the lookup-table or built-in alternatives (not required for entry-level interviews).

## Further reading

- [Bitwise Operators & XOR Tricks](/chapters/bitwise-operators-and-xor)
- *Hacker's Delight* by Henry S. Warren (the classic bit-trick reference); NeetCode "Bit Manipulation" playlist.
