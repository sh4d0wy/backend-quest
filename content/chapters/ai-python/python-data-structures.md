---
title: Python Data Structures - Lists, Tuples, Dicts & Sets
slug: python-data-structures
category: ai-python
order: 2
must: true
xp: 20
summary: "Store and organize many values with lists, tuples, dictionaries and sets, slice and loop over them, and build them concisely with comprehensions."
readingMinutes: 25
exercises: []
---

## TL;DR

- A **list** is an ordered, changeable sequence: `[1, 2, 3]`. A **tuple** is ordered but fixed: `(1, 2)`. A **dict** maps keys to values: `{"role": "user"}`. A **set** is an unordered bag of unique items: `{1, 2}`.
- **Mutable** types (list, dict, set) can be changed after creation; **immutable** types (str, int, tuple) cannot.
- **Slicing** (`items[1:3]`) and **comprehensions** (`[x * 2 for x in items]`) are the two idioms that make Python code short.
- LLM APIs speak in lists of dicts. A chat request is literally `[{"role": "user", "content": "Hi"}]`, so mastering these is mastering the API.

## Choosing the right container

```mermaid
flowchart TD
  A[I need to store several values] --> B{Look things up by a name or key?}
  B -- yes --> C[dict]
  B -- no --> D{Need uniqueness or fast membership test?}
  D -- yes --> E[set]
  D -- no --> F{Will it change after creation?}
  F -- yes --> G[list]
  F -- no --> H[tuple]
```
*Figure: a quick way to pick a container.*

## Lists

A **list** keeps items in order, allows duplicates, and can change.

```python
tools = ["search", "calculator", "email"]
print(tools[0], tools[-1], len(tools))   # search email 3

tools.append("calendar")      # add to the end
tools.insert(1, "browser")    # add at a position
tools.remove("email")         # remove by value
last = tools.pop()            # remove and return the last item
print(tools, last)

print("search" in tools)      # True
tools.sort()                  # sort in place
print(tools)
print(sorted([3, 1, 2], reverse=True))   # new sorted list: [3, 2, 1]
```

Methods like `append` change the list itself and return `None`; do not write `tools = tools.append(x)`.

### Slicing

`seq[start:stop:step]` takes items from `start` up to but **not including** `stop`. Any part may be left out. Works on lists, tuples and strings.

```python
nums = [10, 20, 30, 40, 50]
print(nums[1:4])    # [20, 30, 40]
print(nums[:2])     # [10, 20]
print(nums[-2:])    # [40, 50]  the last two
print(nums[::2])    # [10, 30, 50]  every second item
print(nums[::-1])   # [50, 40, 30, 20, 10]  reversed copy
```

A common LLM use: keep only the last few messages so the conversation fits the model's context window: `messages[-10:]`.

## Tuples

A **tuple** is like a list that cannot be changed. Use it for small fixed groups, such as a pair of coordinates, and for returning several values from a function.

```python
point = (3, 4)
x, y = point            # unpacking: assign each item to a name
print(x, y)
single = (5,)           # note the comma: a one-item tuple
print(type(single))
# point[0] = 9          # would raise TypeError: tuples are immutable
```

Because they are immutable, tuples can be dictionary keys and set members; lists cannot.

## Dictionaries

A **dict** stores **key: value** pairs and finds a value by its key almost instantly. Keys must be immutable (usually strings). Since Python 3.7 a dict remembers insertion order.

```python
message = {"role": "user", "content": "What is RAG?"}
print(message["role"])             # user
message["name"] = "ada"            # add or overwrite
print(message.get("missing"))      # None: .get never raises
print(message.get("missing", "?")) # ?  a default if absent
print("content" in message)        # True: tests keys

for key, value in message.items():
    print(key, "->", value)

print(list(message.keys()))        # ['role', 'content', 'name']
del message["name"]
```

`message["missing"]` raises `KeyError`; prefer `.get` when a key may be absent.

### Nested data and JSON

Dicts can hold lists and other dicts. This is exactly the shape of **JSON** (the text format APIs exchange), so an API response maps directly to Python data:

```python
response = {
    "id": "resp_1",
    "model": "gpt-mini",
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "Hello!"}}
    ],
    "usage": {"prompt_tokens": 9, "completion_tokens": 3},
}

answer = response["choices"][0]["message"]["content"]
total = response["usage"]["prompt_tokens"] + response["usage"]["completion_tokens"]
print(answer, total)    # Hello! 12
```

Read nested access from left to right: dict key, then list position, then dict key, and so on.

## Sets

A **set** holds unique items, unordered. Its main powers are removing duplicates and very fast "is this in here?" checks.

```python
seen = {"cat", "dog", "cat"}
print(seen)                       # {'cat', 'dog'} (order may vary)
seen.add("bird")
print("dog" in seen)              # True

a = {1, 2, 3}
b = {3, 4}
print(a | b, a & b, a - b)        # union, intersection, difference
print(list(set([3, 1, 3, 2])))    # de-duplicate a list (order lost)
print(len({}), type({}))          # {} is an empty DICT; use set() for an empty set
```

## Mutability and copies

Assigning a list to another name does not copy it. Both names point at the same list:

```python
a = [1, 2, 3]
b = a            # same list, two names
b.append(4)
print(a)         # [1, 2, 3, 4]  a changed too!

c = a.copy()     # or a[:] or list(a): a new, separate list
c.append(5)
print(a, c)
```

`.copy()` is shallow: nested lists/dicts inside are still shared. Use `copy.deepcopy(x)` for a full independent copy.

## Iterating

```python
names = ["ada", "linus", "grace"]
for i, name in enumerate(names):           # index and item together
    print(i, name)

scores = [90, 80, 70]
for name, score in zip(names, scores):     # walk two lists in parallel
    print(name, score)

print(sum(scores), max(scores), min(scores), sum(scores) / len(scores))
```

## Comprehensions

A **comprehension** builds a list (or dict, or set) from another collection in one expression.

```python
nums = [1, 2, 3, 4, 5, 6]
squares = [n * n for n in nums]                  # [1, 4, 9, 16, 25, 36]
evens = [n for n in nums if n % 2 == 0]          # filter: [2, 4, 6]
lengths = {w: len(w) for w in ["a", "bb", "ccc"]}  # dict comprehension
unique_lens = {len(w) for w in ["a", "bb", "cc"]}  # set comprehension
print(squares, evens, lengths, unique_lens)
```

It reads as "give me `n * n` for each `n` in `nums` if condition". Stop at one loop and one condition; if it is hard to read, use a normal `for`.

## Real-world examples

Building and trimming a chat history, the central data structure of every LLM app:

```python
messages = [{"role": "system", "content": "You are concise."}]

def add(role, content):
    messages.append({"role": role, "content": content})

add("user", "Hi")
add("assistant", "Hello! How can I help?")
add("user", "Explain tokens in one line.")

user_turns = [m["content"] for m in messages if m["role"] == "user"]
print(user_turns)
recent = messages[-2:]                 # keep the last two messages
print([m["role"] for m in recent])     # ['assistant', 'user']
```

Counting words with a dict:

```python
text = "the cat saw the dog and the cat ran"
counts = {}
for word in text.split():
    counts[word] = counts.get(word, 0) + 1
print(counts)    # {'the': 3, 'cat': 2, 'saw': 1, 'dog': 1, 'and': 1, 'ran': 1}
```

## Trade-offs

| Type | Ordered | Mutable | Duplicates | Lookup by | Typical use |
|------|---------|---------|------------|-----------|-------------|
| list | yes | yes | yes | position | sequence of messages, results |
| tuple | yes | no | yes | position | fixed records, multiple returns |
| dict | yes (insertion) | yes | unique keys | key | JSON-like records, counters, caches |
| set | no | yes | no | membership | de-duplication, "have I seen this?" |

- `x in list` scans every item; `x in set` or `x in dict` is near-instant. Use a set for large membership checks.
- Comprehensions are concise but cannot hold complex logic; clarity beats cleverness.

## Common pitfalls

- Expecting `b = a` to copy a list.
- `KeyError` from `d["x"]` when `x` may be missing: use `.get`.
- Assigning the result of `list.sort()` or `append()` (they return `None`).
- Modifying a list while looping over it.
- Using `{}` and expecting an empty set.
- Index out of range: `items[len(items)]` raises `IndexError`; the last index is `len(items) - 1`.
- Mutable default values (covered in the next chapter).

## Interview questions

### Q: List vs tuple?
Both are ordered sequences. Lists are mutable; tuples are immutable, hashable (if their contents are) and slightly lighter. Use tuples for fixed records.

### Q: How does a dict find a value fast?
It hashes the key to compute where the value is stored, giving average O(1) lookup. That is why keys must be hashable (immutable).

### Q: How do you remove duplicates from a list while keeping order?
`list(dict.fromkeys(items))`: dict keys are unique and keep insertion order.

### Q: Shallow vs deep copy?
A shallow copy duplicates only the outer container; nested objects stay shared. A deep copy duplicates everything recursively.

### Q: What does `nums[::-1]` do?
Returns a reversed copy using slice step -1.

## Further reading

- Python tutorial: "Data Structures" (docs.python.org/3/tutorial/datastructures.html).
- Related chapters: [Python Basics](/chapters/python-basics-syntax), [Functions, Modules, Files & Errors](/chapters/python-functions-modules-errors), [Typing, Dataclasses & Pydantic](/chapters/python-typing-pydantic).

## Hands-on practice

Manipulate a chat history and an API response by hand.

### Setup

```bash
mkdir py-data && cd py-data && touch chat.py
```

### Steps

1. Build a `messages` list with a system message and four alternating user/assistant messages (each a dict).
2. Print only the assistant replies using a list comprehension.
3. Keep the last 3 messages with a slice and print their roles.
4. Make a dict shaped like an API response (with `choices` list and `usage` dict) and print the answer text and the total tokens.
5. Count how many times each role appears using a dict and `.get`.
6. Prove the copy pitfall: assign `backup = messages`, append, and show both changed; then fix it with `.copy()`.

### Done when

- [ ] Every printed result matches what you predicted before running.
- [ ] You can say why `messages.sort()` printed `None` if you printed it.
- [ ] You can name the container you would use to test "have I processed this id?" and why.

### Stretch

- Turn the response dict into text with `json.dumps(response, indent=2)` after adding `import json`.
