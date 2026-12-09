---
title: Bitwise Operators & XOR Tricks
slug: bitwise-operators-and-xor
category: dsa-bit-manipulation
order: 1
must: false
xp: 10
summary: Work directly on binary digits with AND, OR, XOR and shifts, where XOR cancels duplicates and enables single-number tricks.
readingMinutes: 10
exercises: []
---

## TL;DR

- Bitwise operators work on the binary digits of integers: `&` AND, `|` OR, `^` XOR, `~` NOT, `<<` left shift, `>>` arithmetic right shift, `>>>` unsigned right shift.
- **JavaScript bitwise operators convert operands to 32-bit signed integers.** Results are in the range `-2^31 .. 2^31 - 1`. Use `>>> 0` to view a result as an unsigned 32-bit number.
- **XOR facts**: `a ^ a = 0`, `a ^ 0 = a`, and XOR is commutative and associative. So XOR-ing a list cancels every pair and leaves the unpaired value.
- `n & (n - 1)` clears the lowest set bit; a positive power of two has exactly one set bit.
- Bit tricks are mostly about O(1) extra space and clever arithmetic; they are rarely required but show up as interview "aha" problems.

## The operators in one table

| Expression | Meaning | Example |
|------------|---------|---------|
| `a & b` | 1 only where both bits are 1 | `6 & 3 = 2` (110 & 011 = 010) |
| `a \| b` | 1 where either bit is 1 | `6 \| 3 = 7` |
| `a ^ b` | 1 where bits differ | `6 ^ 3 = 5` (110 ^ 011 = 101) |
| `~a` | flip all 32 bits | `~5 = -6` |
| `a << k` | shift left, same as `a * 2^k` (until overflow) | `3 << 2 = 12` |
| `a >> k` | shift right keeping the sign | `-8 >> 1 = -4` |
| `a >>> k` | shift right filling zeros (unsigned) | `-1 >>> 0 = 4294967295` |

Because of the 32-bit conversion, `1 << 31` is `-2147483648`, not `2147483648`, and `1 << 32` wraps to `1`. Numbers beyond 32 bits (like `2**40`) are silently truncated, so for larger values use `BigInt` (`1n << 40n`).

## XOR cancels duplicates

```mermaid
graph LR
    A["[4, 1, 2, 1, 2]"] --> B["4 ^ 1 ^ 2 ^ 1 ^ 2"]
    B --> C["Reorder: 4 ^ (1^1) ^ (2^2)"]
    C --> D["4 ^ 0 ^ 0 = 4"]
```

*Figure: because XOR is commutative and a number XOR itself is 0, paired values cancel and the single one remains.*

Single Number: every value appears twice except one. XOR everything. O(n) time, O(1) space (versus O(n) for a hash set).

Missing Number: numbers `0..n` with one missing. XOR all indices `0..n` with all array values; matched pairs cancel and the missing number remains. (The sum formula `n(n+1)/2 - sum` also works.)

## Power of Two

A positive power of two is `1000...0` in binary, so `n - 1` is `0111...1`, and `n & (n - 1) === 0`. Remember `n > 0` (zero and negatives are not powers of two).

## Sum of Two Integers (add without `+`)

Addition in binary splits into two parts: `a ^ b` is the sum **without carry**, and `(a & b) << 1` is the carry. Repeat until the carry is 0.

Worked: `a = 5 (101)`, `b = 3 (011)`.

| step | a ^ b | (a & b) << 1 | next a, b |
|------|-------|--------------|-----------|
| 1 | 110 (6) | 010 (2) | 6, 2 |
| 2 | 100 (4) | 100 (4) | 4, 4 |
| 3 | 000 (0) | 1000 (8) | 0, 8 |
| 4 | 1000 (8) | 0 | 8, 0 |

Done: 8. In JavaScript the 32-bit wrap-around handles negative numbers (two's complement) naturally.

## Template

```js
function singleNumber(nums) {
  let x = 0;
  for (const n of nums) x ^= n;
  return x;
}

function missingNumber(nums) {
  let x = nums.length;                  // include the index n
  for (let i = 0; i < nums.length; i++) x ^= i ^ nums[i];
  return x;
}

const isPowerOfTwo = (n) => n > 0 && (n & (n - 1)) === 0;

function getSum(a, b) {
  while (b !== 0) {
    const carry = (a & b) << 1;
    a = a ^ b;
    b = carry;
  }
  return a;                             // already a signed 32-bit result
}
```

## Complexity

- Single Number, Missing Number: O(n) time, O(1) space.
- Power of Two: O(1).
- Sum of Two Integers: O(1) in practice, at most 32 iterations because each carry shifts left and falls off the 32-bit width.

## Recognizing the pattern

- "Every element appears twice except one", "find the missing/odd one out", with an O(1) space requirement: XOR.
- "Without using +/-": bit-level addition.
- Questions about powers of two, parity or flags: look at the binary form.
- Look-alikes: if the constraint allows O(n) space, a hash set is simpler and fine (see [Hash Sets & Maps](/chapters/hash-maps-and-sets)). Use XOR when asked for constant space, or when it is clearly shorter. XOR does not work when elements appear three times (needs per-bit counting).

## Common pitfalls

- Operator precedence: `==` binds tighter than `&`, so `n & 1 === 0` is `n & (1 === 0)`. **Always parenthesize**: `(n & 1) === 0`.
- Assuming 64-bit or unsigned behavior: `~0` is `-1`; use `>>> 0` for unsigned display.
- Power of Two: forgetting `n > 0`.
- Using `>>` on negative numbers when you wanted zero-filling `>>>`.
- Using bit ops on values above `2^31`.

## Interview talking points

- Present the hash-set solution first, then upgrade: "XOR gives the same answer in O(1) space because duplicates cancel."
- Explain the XOR identities out loud (`a^a=0`, `a^0=a`, order does not matter).
- For adding without `+`: "XOR is addition without carry; AND shifted left is the carry."
- Mention JavaScript's 32-bit semantics so the interviewer sees you know the platform.
- Keep clarity: do not use a bit trick if it hides intent without a space or time benefit.

## Further reading

- [Bit Counting & Masks](/chapters/bit-counting-and-masks)
- [Math & Number Tricks](/chapters/math-number-tricks)
- MDN: "Bitwise operators".
