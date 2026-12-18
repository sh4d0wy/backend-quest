---
title: Python Functions, Modules, Files, Classes & Errors
slug: python-functions-modules-errors
category: ai-python
order: 3
must: true
xp: 20
summary: "Package logic into functions, import the standard library, read and write files, meet classes gently, and handle errors by reading tracebacks and using try/except."
readingMinutes: 30
exercises: []
---

## TL;DR

- A **function** (`def`) names a reusable piece of code. It takes **parameters**, may have defaults and keyword arguments, and gives back a value with `return`.
- A **module** is a Python file you can `import`. The **standard library** ships dozens (`json`, `pathlib`, `os`, `datetime`) so you rarely start from zero.
- Use `with open(...)` to read and write files; it closes the file for you even if something fails.
- A **class** bundles data (attributes) and actions (methods). You only need the basics to read the SDKs and frameworks in this course.
- Errors are normal. Read a **traceback** from the bottom up, and handle expected failures with `try / except`.

## Functions

```python
def greet(name):
    return "Hello, " + name

print(greet("Ada"))
```

`def` defines the function; `name` is a **parameter** (a placeholder); the value you pass in the call (`"Ada"`) is an **argument**. `return` hands a value back. A function with no `return` gives back `None`.

### Default values and keyword arguments

```python
def build_request(prompt, model="gpt-mini", temperature=0.7):
    return {"model": model, "temperature": temperature, "prompt": prompt}

print(build_request("Hi"))                                  # uses defaults
print(build_request("Hi", temperature=0))                   # keyword argument: name=value
print(build_request(model="big-model", prompt="Hello"))     # order is free with keywords
```

Keyword arguments make calls self-documenting, which is why LLM SDKs use them everywhere (`client.create(model=..., messages=...)`).

### `*args` and `**kwargs`

`*args` collects extra positional arguments into a tuple; `**kwargs` collects extra keyword arguments into a dict:

```python
def log(event, *args, **kwargs):
    print(event, args, kwargs)

log("call", 1, 2, user="ada", ok=True)    # call (1, 2) {'user': 'ada', 'ok': True}

options = {"model": "gpt-mini", "temperature": 0.2}
print(build_request("Hi", **options))     # ** also unpacks a dict into keywords
```

### Returning several values

```python
def stats(numbers):
    return min(numbers), max(numbers), sum(numbers) / len(numbers)

low, high, mean = stats([3, 9, 6])
print(low, high, mean)
```

### Type hints and docstrings (optional but wise)

```python
def cost(tokens: int, price_per_1k: float = 0.002) -> float:
    """Return the dollar cost of `tokens` tokens."""
    return tokens / 1000 * price_per_1k

print(cost(2500))
```

Hints after `:` and `->` are not enforced; they document intent and power tools (the typing chapter covers them).

### Scope

Names created inside a function are **local**: they vanish when it returns. A function can read names from outside but assigning creates a new local name.

```python
rate = 0.002          # global (module level)

def total_cost(tokens):
    subtotal = tokens * rate / 1000    # reads global rate, creates local subtotal
    return subtotal

print(total_cost(1000))
# print(subtotal)     # NameError: subtotal only existed inside the function
```

### Mutable default trap

Default values are created once, when `def` runs. A list as a default is then shared by every call:

```python
def bad_add(item, bucket=[]):
    bucket.append(item)
    return bucket

print(bad_add(1), bad_add(2))   # [1, 2] [1, 2]  surprise: same list

def good_add(item, bucket=None):
    if bucket is None:
        bucket = []
    bucket.append(item)
    return bucket

print(good_add(1), good_add(2))  # [1] [2]
```

## Modules and imports

A **module** is any `.py` file. `import` loads it so you can use its contents. A **package** is a folder of modules. The **standard library** comes with Python; **third-party** packages (like `httpx`) are installed with `uv add` or `pip` (see the environments chapter).

```python
import math
from datetime import datetime, timezone
import json as js          # give it a short alias

print(math.sqrt(16))
print(datetime.now(timezone.utc).year >= 2024)
print(js.dumps({"a": 1}))
```

`import x` then `x.name`; `from x import name` brings just that name. Prefer explicit imports; avoid `from x import *`.

Your own file works the same way. If `helpers.py` contains `def shout(s): return s.upper()`, then another file in the same folder can say `from helpers import shout`.

### Handy standard-library modules

```python
import json
import os
from pathlib import Path

# json: convert between text and Python dicts/lists
text = json.dumps({"role": "user", "content": "Hi"})
print(text)                       # a str
data = json.loads(text)           # back to a dict
print(data["role"])

# os: environment variables (where API keys live)
key = os.environ.get("MY_API_KEY", "not-set")
print(key)

# pathlib: file paths that work on every operating system
p = Path("notes") / "today.txt"   # the / operator joins path parts
print(p.name, p.suffix, p.parent)
```

Never hard-code API keys in source. Read them with `os.environ` so they stay out of your repository.

## Files

Use `with open(...)`: the **context manager** closes the file automatically when the block ends, even after an error.

```python
from pathlib import Path
import json
import tempfile

folder = Path(tempfile.mkdtemp())          # a throwaway folder for this demo
path = folder / "prompts.txt"

with open(path, "w", encoding="utf-8") as f:    # "w" write (replaces the file)
    f.write("first prompt\n")
    f.write("second prompt\n")

with open(path, "a", encoding="utf-8") as f:    # "a" append
    f.write("third prompt\n")

with open(path, "r", encoding="utf-8") as f:    # "r" read (the default)
    for line in f:
        print(line.strip())

print(path.read_text(encoding="utf-8").splitlines())   # pathlib shortcut

# JSON on disk
config_path = folder / "config.json"
config_path.write_text(json.dumps({"model": "gpt-mini"}), encoding="utf-8")
print(json.loads(config_path.read_text(encoding="utf-8")))
```

Always pass `encoding="utf-8"`; defaults differ between operating systems.

## Classes, gently

A **class** is a blueprint; an **object** (instance) is one thing built from it. Objects hold **attributes** (data) and **methods** (functions that belong to the object). `self` is the object the method is working on.

```python
class Conversation:
    def __init__(self, system_prompt):          # runs when you create an object
        self.messages = [{"role": "system", "content": system_prompt}]

    def add(self, role, content):
        self.messages.append({"role": role, "content": content})

    def last(self):
        return self.messages[-1]["content"]

chat = Conversation("You are concise.")         # create an object
chat.add("user", "Hi")
chat.add("assistant", "Hello!")
print(chat.last(), len(chat.messages))

other = Conversation("You are a pirate.")       # a separate object, separate data
print(len(other.messages))
```

You will mostly **use** classes others wrote (`client = SomeClient(api_key=...)` then `client.method(...)`). The dataclass and Pydantic chapter shows the modern, shorter way to write data-holding classes.

## Errors and tracebacks

When code fails, Python raises an **exception** and prints a **traceback**. Read it **from the bottom**: the last line says what went wrong; the lines above show the path of calls that led there, newest last.

```python
def parse_count(text):
    return int(text)

def run():
    return parse_count("abc")

run()
```

```text
Traceback (most recent call last):
  File "app.py", line 7, in <module>
    run()
  File "app.py", line 5, in run
    return parse_count("abc")
  File "app.py", line 2, in parse_count
    return int(text)
ValueError: invalid literal for int() with base 10: 'abc'
```

The bottom line names the type (`ValueError`) and message; the line just above it points at the exact code. Common types:

| Exception | Usual cause |
|-----------|-------------|
| `SyntaxError` / `IndentationError` | typo, missing colon, bad indentation (found before running) |
| `NameError` | using a name that does not exist (typo, or defined later) |
| `TypeError` | wrong kind of value, e.g. `"a" + 1` |
| `ValueError` | right type, unusable value, e.g. `int("abc")` |
| `KeyError` / `IndexError` | missing dict key / list position out of range |
| `FileNotFoundError` | path wrong or file absent |
| `ZeroDivisionError` | dividing by zero |

### try / except

```python
def parse_count(text):
    try:
        return int(text)
    except ValueError:
        return None          # handle the expected failure

print(parse_count("42"), parse_count("abc"))
```

```mermaid
flowchart TD
  A[try block runs] --> B{exception?}
  B -- no --> C[else block, if any]
  B -- yes --> D{matching except?}
  D -- yes --> E[except block handles it]
  D -- no --> F[error propagates up<br/>traceback printed]
  C --> G[finally always runs]
  E --> G
```
*Figure: control flow of try / except / else / finally.*

A fuller form, with a file and cleanup:

```python
import json

def load_config(raw):
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as err:     # catch a specific error, keep the message
        print("bad JSON:", err)
        return {}
    else:
        return data                          # runs only when no error happened
    finally:
        print("load_config finished")        # always runs

print(load_config('{"model": "gpt-mini"}'))
print(load_config("not json"))
```

You can raise your own errors to reject bad input early:

```python
def set_temperature(value):
    if not 0 <= value <= 2:
        raise ValueError(f"temperature must be 0..2, got {value}")
    return value

try:
    set_temperature(5)
except ValueError as err:
    print("rejected:", err)
```

## Real-world examples

A function that safely extracts an answer from an API-style response, the defensive pattern every LLM app needs:

```python
def extract_answer(response):
    try:
        return response["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        return None

good = {"choices": [{"message": {"content": "Hi!"}}]}
bad = {"error": "rate limited"}
print(extract_answer(good), extract_answer(bad))
```

And a retry helper, a pattern you will see again in the HTTP and gateway chapters:

```python
def retry(func, attempts=3):
    last_error = None
    for n in range(1, attempts + 1):
        try:
            return func(n)
        except RuntimeError as err:
            last_error = err
            print(f"attempt {n} failed: {err}")
    raise last_error

def flaky(n):
    if n < 3:
        raise RuntimeError("temporary glitch")
    return "ok"

print(retry(flaky))
```

## Trade-offs

- Small functions are easy to test and reuse; over-splitting scatters logic. Aim for one clear job per function.
- Catching specific exceptions hides nothing; a bare `except:` or `except Exception:` can swallow real bugs. Catch what you can actually handle.
- Classes organize state, but a plain function plus a dict is often enough. Reach for a class when data and behavior travel together.
- Returning `None` on failure is simple but easy to forget to check; raising makes the failure impossible to ignore.

## Common pitfalls

- Mutable default arguments (`def f(x, items=[])`).
- Forgetting `return` and getting `None`.
- Forgetting `self` as the first parameter of a method, or `self.` when reading attributes.
- Bare `except:` that also hides `KeyboardInterrupt` and typos.
- Opening files without `with`, or without `encoding`.
- Naming your own file `json.py` or `random.py`, which then shadows the standard module.
- Committing API keys instead of reading them from the environment.

## Interview questions

### Q: What is the difference between a parameter and an argument?
A parameter is the name in the function definition; an argument is the actual value passed in a call.

### Q: Why is `def f(x, items=[])` dangerous?
The default list is created once and shared across calls, so state leaks between calls. Use `None` and create the list inside.

### Q: What does `with open(...)` do?
It uses a context manager to close the file automatically on exit, including when an exception occurs.

### Q: How do you read a traceback?
From the bottom: exception type and message first, then the last frame (where it happened), then upwards to see the call chain.

### Q: `except Exception` vs a specific exception?
Specific handlers only catch what you expect and can recover from. Broad handlers hide bugs; use them only at boundaries (for example, logging at the top of a request) and re-raise or log.

### Q: What is `self`?
The instance the method was called on; Python passes it automatically as the first argument.

## Further reading

- Python tutorial: "More on Defining Functions", "Modules", "Input and Output", "Errors and Exceptions", "Classes" (docs.python.org/3/tutorial).
- Related chapters: [Python Basics](/chapters/python-basics-syntax), [Python Data Structures](/chapters/python-data-structures), [Python Environments & Packaging (uv, venv)](/chapters/python-environments-uv), [Typing, Dataclasses & Pydantic](/chapters/python-typing-pydantic).

## Hands-on practice

Build a tiny prompt-library tool that stores prompts in a JSON file.

### Setup

```bash
mkdir prompt-lib && cd prompt-lib && touch lib.py main.py
```

### Steps

1. In `lib.py` write `load(path)` that returns a list of prompt dicts, or `[]` if the file does not exist or contains invalid JSON (use `try/except`).
2. Write `save(path, prompts)` using `with open` and `json.dump(..., indent=2)`.
3. Write `add_prompt(prompts, text, tags=None)` that avoids the mutable default trap and returns the new list.
4. In `main.py`, `from lib import load, save, add_prompt`, add two prompts, save, then reload and print them.
5. Read the file path from `os.environ.get("PROMPT_FILE", "prompts.json")`.
6. Break it on purpose (corrupt the JSON file, call `add_prompt` with a number) and read each traceback from the bottom.

### Done when

- [ ] Running `python3 main.py` twice keeps earlier prompts instead of resetting.
- [ ] A corrupted file produces `[]` and a friendly message, not a traceback.
- [ ] You can point to the exact line in a traceback that you caused.

### Stretch

- Wrap the three functions in a `PromptLibrary` class with the path stored on `self`.
