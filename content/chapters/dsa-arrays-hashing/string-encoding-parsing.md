---
title: String Encoding & Parsing
slug: string-encoding-parsing
category: dsa-arrays-hashing
order: 4
must: false
xp: 10
summary: Convert strings to and from structured data with delimiters, length prefixes and careful scanning.
readingMinutes: 11
exercises: []
---

## TL;DR

- **Parsing** turns a string into structure (words, numbers, a list); **encoding** turns structure into one string that can be decoded back *unambiguously*.
- The core danger is **ambiguity**: if you join strings with a delimiter like `","`, data that itself contains a comma breaks decoding.
- The robust fix is a **length prefix**: write `<length>#<content>` for each item. The decoder reads the length, then takes exactly that many characters, so content can contain any character.
- For parsing, scan with an index, skip separators, and handle trailing/leading spaces and empty tokens.
- Often a built-in (`trim`, `split`, `parseInt`) is enough; know its edge-case behavior.

## Intuition

Packing boxes: if you only separate items with a divider and an item can contain the divider, the receiver cannot tell where items end. Writing the size on each box (length prefix) removes all guessing, because the receiver counts characters instead of searching for a symbol.

## Parsing: scan with an index

Typical task: find the length of the last word in `"  fly me   to the moon  "`. Scan from the **end**: skip trailing spaces, then count characters until the next space or the start.

```js
function lengthOfLastWord(s) {
  let i = s.length - 1;
  while (i >= 0 && s[i] === " ") i--;      // skip trailing spaces
  let len = 0;
  while (i >= 0 && s[i] !== " ") { len++; i--; }
  return len;
}
```

That is `O(n)` time and `O(1)` space; the shortcut `s.trim().split(" ").pop().length` is shorter but allocates `O(n)`.

Parsing template: one index, a loop, and small state.

```js
function tokenize(s) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === " ") { i++; continue; }   // skip separators
    let j = i;
    while (j < s.length && s[j] !== " ") j++;
    tokens.push(s.slice(i, j));            // token is s[i..j-1]
    i = j;
  }
  return tokens;
}
```

## Encoding and decoding a list of strings

Design `encode(strs) -> string` and `decode(string) -> strs`, where `strs` may contain any characters, including your delimiter and empty strings.

### Why a plain delimiter fails

`["a,b", "c"]` joined by `","` gives `"a,b,c"`, which decodes as three items. Escaping works but is fiddly. Length prefix is simpler.

### Length prefix

Encode each string as `length + "#" + string`:

`["lint", "co#de", ""]` becomes `4#lint5#co#de0#`.

Decode:

1. Read digits from position `i` until you hit `#`. That number is the length `L`.
2. The next `L` characters (after the `#`) are the item. Do not look for `#` inside them.
3. Move `i` past the item and repeat.

```mermaid
graph TD
    A["i = 0"] --> B["find next '#' at j"]
    B --> C["L = number s[i..j-1]"]
    C --> D["item = s.slice(j+1, j+1+L)"]
    D --> E["i = j + 1 + L"]
    E --> F{"i < s.length?"}
    F -- yes --> B
    F -- no --> G["done"]
```

*Figure: Length-prefix decoding. The decoder trusts the length, so a '#' or digit inside an item never confuses it.*

```js
function encode(strs) {
  return strs.map((s) => `${s.length}#${s}`).join("");
}

function decode(str) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    const j = str.indexOf("#", i);          // first '#' after i is always the delimiter
    const len = Number(str.slice(i, j));
    out.push(str.slice(j + 1, j + 1 + len));
    i = j + 1 + len;
  }
  return out;
}
```

Why is the first `#` always the delimiter? Because the length digits come first and contain no `#`; the scan starts at the beginning of a record every time.

### Other everyday parsing tools

- `parseInt(s, 10)` and `Number(s)`: they differ on `""` (`Number("")` is `0`, `parseInt("")` is `NaN`) and trailing junk (`parseInt("12abc")` is `12`).
- `s.split(",")` on `""` gives `[""]`, not `[]`.
- `s.split(/\s+/)` collapses runs of whitespace, but a leading space gives an empty first token. Use `trim()` first.
- Build output with an array and `join` rather than `+=` in a loop.

## Complexity

- Scanning: `O(n)` time, one pass, `O(1)` extra space for the scan itself.
- `encode`/`decode` of total length `N`: `O(N)` time (each character is copied once) and `O(N)` space for the output.
- Reading the length digits is `O(digits)`, at most `O(log L)` per item, which does not change the linear total in practice.

## Recognizing the pattern

Signals:

- "Design an encoding/serialization scheme", "must work for any characters".
- "Last word", "reverse words", "compress", "count and say": index scanning with state.
- Input has awkward whitespace or empty parts.

Look-alikes:

- JSON/CSV in real systems: use a real library; interview versions test whether you can reason about ambiguity.
- Heavy pattern matching (regex-like, substring search) is a different family; see later string DP topics.

## Common pitfalls

- **Assuming the delimiter never appears** in the data.
- **Multi-digit lengths**: reading only one digit breaks at length 10.
- **Empty strings** and an empty list: `encode([])` is `""` and `decode("")` must return `[]`.
- **Off-by-one on slicing**: `slice(j + 1, j + 1 + len)` (end exclusive), and the next start is `j + 1 + len`.
- **Leading/trailing/multiple spaces** in parsing tasks.
- **Unicode**: `length` counts UTF-16 code units; for round-trips inside one program this is consistent, but across languages agree on bytes.
- **Number parsing**: `"007"`, `"-0"`, leading `+`, overflow.

## Interview talking points

- Start by naming the failure of the naive approach: "A delimiter can appear inside the data, so decoding is ambiguous."
- Present the fix: "Prefix each string with its length and a separator; the decoder reads exactly that many characters."
- Mention the escaping alternative and why you prefer lengths (single pass, no escape bookkeeping).
- Run the tricky inputs aloud: empty string, empty list, string containing `#` and digits.
- State complexity: one pass in each direction, `O(N)` time and space.
- For parsing, say which built-ins you would use in real code and which edge cases they miss.

## Further reading

- [Arrays & Strings Essentials](/chapters/arrays-and-strings): strings are immutable, build with arrays.
- [Two Pointers: Opposite Ends](/chapters/two-pointers-opposite-ends): scanning from both ends.
- Real-world analogs: HTTP chunked encoding and Redis RESP both use length prefixes.
