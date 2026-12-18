---
title: Python Basics - Running Code, Variables & Control Flow
slug: python-basics-syntax
category: ai-python
order: 1
must: true
xp: 20
summary: "Run your first Python, store values in variables, work with numbers, text and booleans, and make decisions and repeat work with if, for and while."
readingMinutes: 25
exercises: []
---

## TL;DR

- Python runs your code **line by line, top to bottom**. You can try it interactively (the **REPL**) or save it in a `.py` **script** and run `python3 script.py`.
- A **variable** is a name that points at a value: `price = 3`. Values have **types**: `int`, `float`, `str` (text), `bool` (True/False).
- Python uses **indentation** (4 spaces) instead of curly braces to group code. Indentation is part of the syntax.
- `if / elif / else` make decisions. `for` repeats over a collection or a `range`; `while` repeats until a condition turns false.
- Everything later in this course (FastAPI, LLM calls, agents) is built from just these pieces.

## Running Python: REPL vs script

You need Python 3.10 or newer installed. Check in a terminal (a text window where you type commands):

```bash
python3 --version
```

There are two ways to run code.

**The REPL** (Read-Eval-Print Loop) is an interactive prompt. You type a line, Python runs it and prints the result immediately. It is perfect for experiments.

```bash
$ python3
>>> 2 + 3
5
>>> print("hello")
hello
>>> exit()
```

**A script** is a text file ending in `.py`. Save this as `hello.py`:

```python
print("Hello, AI engineer!")
```

and run it with `python3 hello.py`. Scripts are how real programs are shipped: the file is the program.

```mermaid
flowchart LR
  A[hello.py<br/>your text file] --> B[python3 interpreter]
  B --> C[reads and runs<br/>one line at a time]
  C --> D[output in terminal]
```
*Figure: the interpreter reads your file and executes it from the first line to the last.*

`print(...)` is a **function** (a named, reusable action; you will write your own in the third chapter). Whatever you put in the parentheses is shown on screen.

A **comment** starts with `#`. Python ignores everything after it, so you can leave notes for humans:

```python
# This whole line is a note
print("visible")  # a note after code also works
```

## Variables and types

A **variable** is a name attached to a value. The `=` sign means "make this name point at that value" (it is *assignment*, not a math equation).

```python
model = "gpt-mini"      # str: text, wrapped in quotes
max_tokens = 256        # int: whole number
temperature = 0.7       # float: number with a decimal point
streaming = True        # bool: True or False (capital first letter)
nothing_yet = None      # None: the special "no value" value

print(model, max_tokens, temperature, streaming, nothing_yet)
print(type(model), type(max_tokens), type(temperature), type(streaming))
```

`type(x)` tells you what kind of value `x` is. Python figures the type out from the value, and a name can later be pointed at a different value:

```python
max_tokens = 256
max_tokens = max_tokens + 100   # read the right side first, then store the result
print(max_tokens)               # 356
```

Naming rules: letters, digits and underscores, cannot start with a digit, and are case-sensitive (`Total` and `total` differ). The Python convention is `snake_case` (lowercase words joined by underscores).

## Numbers and operators

An **operator** is a symbol that combines values.

```python
a = 17
b = 5
print(a + b)    # 22  addition
print(a - b)    # 12  subtraction
print(a * b)    # 85  multiplication
print(a / b)    # 3.4 division always gives a float
print(a // b)   # 3   floor division: throw away the remainder
print(a % b)    # 2   modulo: the remainder
print(a ** 2)   # 289 power

tokens = 100
tokens += 20    # shorthand for tokens = tokens + 20
print(tokens)   # 120
```

Floats are approximations stored in binary, so tiny surprises happen. Do not compare money or exact equality with floats:

```python
print(0.1 + 0.2)               # 0.30000000000000004
print(round(0.1 + 0.2, 2))     # 0.3
```

## Strings and f-strings

A **string** is text. Use single or double quotes; triple quotes allow several lines (handy for prompts).

```python
name = "Ada"
greeting = "Hello, " + name + "!"       # + joins strings
print(greeting)
print(len(greeting))                    # 11, the number of characters
print(greeting.upper())                 # methods are actions that belong to a value
print("  padded  ".strip())             # remove spaces at both ends
print("a,b,c".split(","))               # ['a', 'b', 'c']
print("Ada" in greeting)                # True: substring test

prompt = """You are a helpful assistant.
Answer in one sentence."""
print(prompt)
```

An **f-string** puts a variable or expression directly inside text. Start the string with `f` and wrap values in `{}`:

```python
model = "gpt-mini"
tokens = 1234
cost_per_1k = 0.002
print(f"Model {model} used {tokens} tokens")
print(f"Cost: ${tokens / 1000 * cost_per_1k:.4f}")   # :.4f means 4 decimal places
```

Indexing picks characters by position, starting at **0**; negative numbers count from the end:

```python
word = "python"
print(word[0])     # p
print(word[-1])    # n
print(word[0:3])   # pyt  (from index 0 up to but not including 3)
```

Strings are **immutable**: you cannot change a character in place, you build a new string instead.

## Booleans, comparisons and truthiness

A **boolean** is `True` or `False`. Comparison operators produce booleans:

```python
age = 20
print(age == 20)   # True   (== asks "are these equal?", = assigns)
print(age != 18)   # True
print(age > 18, age <= 20)   # True True
```

Combine with `and`, `or`, `not`:

```python
has_key = True
under_limit = False
print(has_key and under_limit)   # False
print(has_key or under_limit)    # True
print(not under_limit)           # True
```

Python also treats some values as "falsy" in conditions: `0`, `0.0`, `""` (empty string), `None`, and empty collections. Everything else is "truthy". So `if prompt:` means "if the prompt is not empty".

## Indentation and if / elif / else

Python marks a block of code with a colon `:` and **indentation** (four spaces, by convention). All lines indented equally belong together.

```python
temperature = 0.9

if temperature > 1.0:
    print("too random")
elif temperature >= 0.7:
    print("creative")
elif temperature > 0:
    print("focused")
else:
    print("deterministic")
```

Only the first matching branch runs. Wrong indentation is a real error (`IndentationError`), not just style. Do not mix tabs and spaces; configure your editor to insert 4 spaces.

```mermaid
flowchart TD
  A[temperature = 0.9] --> B{> 1.0?}
  B -- yes --> C[too random]
  B -- no --> D{>= 0.7?}
  D -- yes --> E[creative]
  D -- no --> F{> 0?}
  F -- yes --> G[focused]
  F -- no --> H[deterministic]
```
*Figure: checks run in order; the first true one wins.*

## Loops

A **loop** repeats code. `for` goes through the items of a sequence, one at a time:

```python
for word in ["tokens", "embeddings", "agents"]:
    print("Learning:", word)
```

`range(n)` produces the numbers `0` to `n-1`. `range(start, stop, step)` is the general form:

```python
for i in range(3):
    print(i)              # 0 1 2
for i in range(2, 10, 3):
    print(i)              # 2 5 8
```

`while` repeats as long as its condition is true. Make sure something inside changes the condition, or it never ends:

```python
attempts = 0
while attempts < 3:
    attempts += 1
    print("retry", attempts)
```

Two keywords control loops: `break` leaves the loop now, `continue` skips to the next round.

```python
for n in range(1, 10):
    if n % 2 == 0:
        continue          # skip even numbers
    if n > 7:
        break             # stop completely
    print(n)              # 1 3 5 7
```

## Reading input and printing

`input("question")` pauses, waits for the user to type a line, and returns it **as a string** (even if they type digits). Convert with `int(...)` or `float(...)`.

```python
name = input("Your name? ")
count = int(input("How many tokens? "))
print(f"Hi {name}, double is {count * 2}")
```

Run this as a script and answer the prompts. Note: if the user types `abc` for the number, `int("abc")` raises an error. The third chapter shows how to handle that.

## Real-world examples

A tiny cost estimator, the kind of script you will actually write when working with LLM APIs:

```python
prices = 0.002          # dollars per 1000 tokens
requests = [120, 450, 980, 40]

total = 0
for tokens in requests:
    total += tokens
cost = total / 1000 * prices
print(f"{len(requests)} requests, {total} tokens, ${cost:.5f}")
```

## Trade-offs

- **Dynamic typing** (no declared types) is quick to write and read but lets type mistakes appear only when the code runs. Later chapters add type hints and Pydantic to get safety back.
- **Indentation as syntax** removes brace noise but makes copy-paste across editors risky.
- **Interpreted** Python starts instantly and is easy to experiment with, but pure Python loops are slower than compiled languages. AI work offloads heavy math to libraries written in C/Rust.

## Common pitfalls

- Using `=` where you meant `==` in a condition.
- Forgetting the colon after `if`, `for`, `while` or `else`.
- Mixing tabs and spaces, or inconsistent indentation depth.
- `input()` returns text: `"5" + "5"` is `"55"`, not `10`.
- Off-by-one with `range`: `range(5)` is 0 to 4, never 5.
- Infinite `while` loops (press Ctrl+C to stop one).
- Floats for exact values (use whole cents or `decimal`).

## Interview questions

### Q: What is the difference between `=` and `==`?
`=` assigns a value to a name; `==` compares two values and returns a boolean.

### Q: What does Python use instead of braces for blocks?
Indentation after a colon. The indentation level defines which statements belong to the block.

### Q: What is `//` vs `/`?
`/` is true division and always returns a float. `//` is floor division, which discards the fractional part (and rounds toward negative infinity for negatives).

### Q: Are strings mutable?
No. Operations like `upper()` or slicing return new strings; the original never changes.

### Q: What counts as falsy?
`False`, `None`, `0`, `0.0`, empty string and empty collections. Everything else is truthy.

## Further reading

- The official Python tutorial: "An Informal Introduction to Python" and "More Control Flow Tools" (docs.python.org/3/tutorial).
- Related chapters: [Python Data Structures](/chapters/python-data-structures), [Functions, Modules, Files & Errors](/chapters/python-functions-modules-errors).

## Hands-on practice

Write a small script that reads a prompt and estimates its cost.

### Setup

```bash
mkdir py-basics && cd py-basics && touch cost.py
```

### Steps

1. Ask for a prompt with `input()`. Count its words using `split()` and `len()`.
2. Estimate tokens as `words * 1.3` (round it to a whole number).
3. Print the estimated cost with an f-string at $0.002 per 1000 tokens.
4. Use `if / elif / else` to print "short", "medium" or "long" (under 20, under 100, otherwise words).
5. Add a `for` loop that prints the first 5 words, one per line, numbered.
6. Add a `while` loop that keeps asking until the user types a non-empty prompt.

### Done when

- [ ] The script runs with `python3 cost.py` and handles an empty first answer.
- [ ] You can explain why `input()` output needs no conversion for the prompt but would for a number.
- [ ] You can say what `0.1 + 0.2` prints and why.

### Stretch

- Print the words in reverse order using `range` with a negative step.
