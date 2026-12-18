---
title: Typing, Dataclasses & Pydantic
slug: python-typing-pydantic
category: ai-python
order: 5
must: true
xp: 20
summary: "Use type hints, dataclasses and Pydantic models to describe data shapes and validate untrusted input, including LLM output."
readingMinutes: 25
exercises: []
---

## TL;DR

- **Type hints** are not enforced at runtime; they document intent and let tools (mypy, pyright, your editor) catch bugs.
- **Dataclasses** give you plain data containers with generated `__init__`/`__repr__`/`__eq__`; no validation.
- **Pydantic** models *validate and coerce* data at runtime. They are the backbone of FastAPI, of structured LLM outputs, and of tool-call argument schemas.
- Rule of thumb: dataclass for trusted internal data, Pydantic at every boundary (HTTP, files, LLM responses, config).

## Type hints (Python 3.12+ syntax)

```python
from collections.abc import Sequence, Callable
from typing import Literal, TypedDict, Protocol

def top_k(scores: dict[str, float], k: int = 3) -> list[str]:
    return sorted(scores, key=scores.get, reverse=True)[:k]

Role = Literal["system", "user", "assistant"]          # a closed set of strings
type Messages = list[dict[str, str]]                   # 3.12 `type` alias statement

def first[T](items: Sequence[T]) -> T | None:           # 3.12 generic syntax, `X | None`
    return items[0] if items else None

class Embedder(Protocol):                              # structural typing: any class with this method fits
    def embed(self, texts: list[str]) -> list[list[float]]: ...
```

Useful tools: `Optional[X]` is `X | None`; `TypedDict` types dictionaries (good for JSON-shaped data without runtime checks); `Protocol` types behaviour so you can swap an OpenAI embedder for a local one in tests. Run `pyright` or `mypy` in CI.

## Dataclasses

```python
from dataclasses import dataclass, field

@dataclass(frozen=True, slots=True)
class Chunk:
    id: str
    text: str
    metadata: dict[str, str] = field(default_factory=dict)  # never use a bare {} default
```

`frozen=True` makes instances immutable and hashable; `slots=True` saves memory when you create millions of chunks. A dataclass will happily accept `Chunk(id=5, text=None)`; nothing checks.

## Pydantic v2

```python
from pydantic import BaseModel, Field, field_validator, ValidationError

class Review(BaseModel):
    file: str
    line: int = Field(ge=1)
    severity: Literal["info", "warning", "error"]
    message: str = Field(min_length=5, max_length=500)

    @field_validator("file")
    @classmethod
    def no_traversal(cls, v: str) -> str:
        if ".." in v:
            raise ValueError("path traversal")
        return v

raw = '{"file": "a.py", "line": "12", "severity": "error", "message": "SQL built by string concat"}'
r = Review.model_validate_json(raw)     # parses AND validates; "12" is coerced to 12 (lax mode)
print(r.model_dump())                   # dict
print(r.model_dump_json())              # JSON string
print(Review.model_json_schema())       # JSON Schema: this is what you send to an LLM for structured output

try:
    Review.model_validate({"file": "a.py", "line": 0, "severity": "boom", "message": "x"})
except ValidationError as e:
    print(e.errors())                   # list of {loc, msg, type, ...}
```

```mermaid
flowchart LR
  A[LLM text output] --> B["model_validate_json()"]
  B -->|ok| C[typed Review object]
  B -->|ValidationError| D[retry with error message]
  D --> A
```
*Figure: validate LLM output at the boundary and feed validation errors back for a retry.*

Things to know:

- **Lax vs strict**: by default `"12"` becomes `12`. Use `model_config = ConfigDict(strict=True)` or `Field(strict=True)` when coercion would hide bugs.
- **Nested models, `list[Model]`, unions, discriminated unions** (`Field(discriminator="type")`) cover tool-call payloads and event streams.
- **`model_config = ConfigDict(extra="forbid")`** rejects unknown keys; valuable when validating LLM JSON.
- **`pydantic-settings`** loads typed config from environment variables (see [Auth, Settings & Config](/chapters/fastapi-auth-settings)).
- **`TypeAdapter(list[Review])`** validates types that are not models.

## Real-world examples

- Structured outputs: you generate `Review.model_json_schema()`, pass it to the LLM provider, and parse the reply with `model_validate_json` (see [Structured Outputs & JSON Schema](/chapters/structured-outputs)).
- Tool calling: a function's Pydantic argument model becomes the tool's JSON schema; the model's arguments are validated before your code executes.
- RAG ingestion: a `Document` model normalises metadata from many sources and rejects rows with missing fields rather than silently indexing garbage.

## Trade-offs

| Choice | Pros | Cons |
|--------|------|------|
| dataclass | stdlib, very light, fast | no validation or parsing |
| Pydantic | validation, JSON schema, serialisation | dependency, small overhead, coercion surprises |
| TypedDict | zero runtime cost, matches raw JSON | no validation at all |
| attrs / msgspec | very fast | smaller ecosystem than Pydantic in FastAPI/LLM tools |

## Common pitfalls

- Believing a type hint protects you at runtime. It does not; data from the network must go through a validator.
- Mutable defaults (`tags: list = []`) in dataclasses raise an error; in plain classes they share state. Use `default_factory`.
- Pydantic v1 vs v2 API confusion: v2 uses `model_validate`, `model_dump`, `field_validator`; old `parse_obj`, `.dict()`, `@validator` are deprecated. Check which major version a library expects.
- Over-lax coercion: `bool("false")` style surprises; use strict fields for flags.
- Validating the shape but not the semantics: an LLM can return a valid `line: 9999` for a 40-line file. Add business validators.

## Interview questions

### Q: Do Python type hints enforce types?
No. The interpreter ignores them (they are stored in `__annotations__`). Static checkers use them. Libraries like Pydantic read them at runtime to validate.

### Q: Dataclass vs Pydantic model?
A dataclass only generates boilerplate. Pydantic parses and validates, coerces types, produces JSON Schema and serialises. Use Pydantic at trust boundaries, dataclasses for internal, already-validated data.

### Q: How do you handle an LLM that returns malformed JSON?
Request structured output with the model's JSON schema, parse with `model_validate_json`, and on `ValidationError` retry once or twice, including the error text in the follow-up prompt; after the budget, fail safely.

### Q: What is a Protocol and why use it in AI code?
Structural typing: any object with the right methods satisfies it. It lets you swap providers (real LLM client vs a fake in tests) without inheritance.

## Further reading

- Pydantic docs: "Models", "Validators", "JSON Schema" (docs.pydantic.dev).
- Python docs: `typing`, `dataclasses`; PEP 695 (new generic syntax).
- Related chapters: [Pydantic Models & Validation in FastAPI](/chapters/fastapi-pydantic-validation), [Structured Outputs & JSON Schema](/chapters/structured-outputs).

## Hands-on practice

Build a validator for LLM-style JSON and watch it reject bad data.

### Setup

```bash
uv init typing-lab && cd typing-lab && uv add pydantic && uv add --dev pyright
```

### Steps

1. Define `Review` as above with a `Literal` severity and a `line >= 1` constraint.
2. Write `parse(raw: str) -> Review | None` that returns `None` on `ValidationError` and prints `e.errors()`.
3. Feed it five payloads: valid, string line `"12"`, line `0`, unknown severity, extra key `foo` (first with default config, then with `extra="forbid"`).
4. Switch the model to `strict=True` and observe which payloads now fail.
5. Add a `Protocol` named `LLM` with `complete(prompt: str) -> str`, write a `FakeLLM`, and a `review_with_retry(llm, prompt, max_tries=3)` that feeds validation errors back.
6. Run `uv run pyright` and fix any type errors.

### Done when

- [ ] Valid input yields a `Review`; the four bad inputs yield readable errors.
- [ ] You can state which input changed behaviour under strict mode.
- [ ] `review_with_retry` succeeds on the 2nd try with a scripted `FakeLLM`.
- [ ] `pyright` reports zero errors.

### Stretch

- Add a discriminated union for two tool-call types and validate a list of them with `TypeAdapter`.
