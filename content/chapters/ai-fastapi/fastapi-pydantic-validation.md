---
title: Pydantic Models & Validation in FastAPI
slug: fastapi-pydantic-validation
category: ai-fastapi
order: 2
must: true
xp: 20
summary: "Define request and response schemas with Pydantic so FastAPI validates input, filters output and documents the API."
readingMinutes: 20
exercises: []
---

## TL;DR

- A Pydantic model as a function parameter is the **JSON request body**; as `response_model` (or return annotation) it is the **response contract**.
- Validation failures return **422** automatically with machine-readable `loc`/`msg`/`type`.
- Use separate models for create, update and output (`NoteCreate`, `NoteUpdate`, `NoteOut`) so clients cannot set server-owned fields and responses never leak secrets.
- The same models generate OpenAPI and JSON Schema, which you can reuse for LLM structured outputs and tool schemas.

## Request bodies

```python
from typing import Annotated, Literal
from fastapi import FastAPI, Body
from pydantic import BaseModel, Field, ConfigDict

app = FastAPI()

class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1, max_length=20_000)

class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")        # unknown keys -> 422
    model: Literal["fast", "smart"] = "fast"         # alias to your own routing, not raw provider names
    messages: list[Message] = Field(min_length=1, max_length=100)
    temperature: float = Field(0.2, ge=0, le=2)
    max_tokens: int = Field(512, ge=1, le=4096)
    stream: bool = False

class ChatResponse(BaseModel):
    answer: str
    input_tokens: int
    output_tokens: int

@app.post("/chat", response_model=ChatResponse)
async def chat(req: ChatRequest):
    ...
```

Limits such as `max_length`, `max_tokens` and message counts are not just correctness; they are **cost and abuse controls** at the edge.

## What a 422 looks like

```json
{
  "detail": [
    { "type": "greater_than_equal", "loc": ["body", "max_tokens"], "msg": "Input should be greater than or equal to 1", "input": 0 }
  ]
}
```

`loc` tells you where (`body`, `query`, `path`, `header`) and which field. Customise the shape with an exception handler for `RequestValidationError` if your API has a uniform error envelope.

## Separate input and output models

```python
class UserCreate(BaseModel):
    email: str
    password: str

class UserOut(BaseModel):
    id: int
    email: str                  # no password field: it cannot be returned

@app.post("/users", response_model=UserOut, status_code=201)
async def create_user(u: UserCreate) -> UserOut:
    row = await save_user(u)    # row may contain password_hash; the response_model drops it
    return row
```

Returning the DB row is safe because the response model filters to declared fields. For ORM objects set `model_config = ConfigDict(from_attributes=True)`.

## Validators and computed rules

```python
from pydantic import field_validator, model_validator

class IngestRequest(BaseModel):
    url: str | None = None
    text: str | None = None

    @model_validator(mode="after")
    def exactly_one(self):
        if (self.url is None) == (self.text is None):
            raise ValueError("provide exactly one of url or text")
        return self
```

Use `Field` for simple constraints, `field_validator` for one field, `model_validator` for cross-field rules. Keep validators pure and fast: no network calls.

## Partial updates and unions

```python
class NoteUpdate(BaseModel):
    title: str | None = None
    body: str | None = None

@app.patch("/notes/{id}")
async def patch(id: int, upd: NoteUpdate):
    changes = upd.model_dump(exclude_unset=True)    # only fields the client actually sent
    ...
```

`exclude_unset` distinguishes "not sent" from "sent null". For polymorphic payloads use a discriminated union: `Annotated[A | B, Field(discriminator="type")]`.

```mermaid
flowchart LR
  A[HTTP JSON] --> B[Pydantic validate]
  B -->|fail| C[422 with loc/msg]
  B -->|ok| D[typed object in handler]
  D --> E[service logic]
  E --> F[response_model filter]
  F --> G[JSON out]
```
*Figure: validation at the front door and filtering at the exit.*

## Reusing models for LLM tools

```python
class SearchArgs(BaseModel):
    query: str = Field(description="Natural language search query")
    top_k: int = Field(5, ge=1, le=20)

schema = SearchArgs.model_json_schema()   # goes into a tool definition; model output re-validated with SearchArgs.model_validate
```

One model validates HTTP input, documents OpenAPI and defines an LLM tool contract, so the three never drift apart.

## Real-world examples

- A chat endpoint rejects `max_tokens=1_000_000` with a 422 before any provider cost is incurred.
- An ingestion API accepts either a URL or raw text, enforced by a model validator.
- A partial `PATCH` for prompt templates applies only fields the client sent.

## Trade-offs

- **Strict vs lax**: lax coercion is friendly to clients (`"5"` becomes 5) but can hide client bugs.
- **Many small models vs one flexible model**: more files, much clearer contracts and safer output.
- **Validation depth**: heavy validators on large payloads cost CPU; validate structure, enforce size limits at the proxy.
- **Exposing provider enums** couples your API to vendors; expose your own aliases.

## Common pitfalls

- Using one model for create and read, accidentally allowing clients to set `id` or `is_admin` (mass assignment).
- Forgetting `extra="forbid"` where silent typos matter.
- Mutable defaults: Pydantic copies them safely, but `Field(default_factory=list)` is clearer.
- Not bounding list and string sizes: a 50 MB prompt is a denial-of-wallet attack.
- Mixing Pydantic v1 syntax (`@validator`, `.dict()`) into a v2 project.
- Validating the shape of an LLM response but not its semantics.

## Interview questions

### Q: How does FastAPI use Pydantic?
It builds a validator from handler signatures and models, parses body/query/path/header data into typed objects, returns a 422 on failure, serialises return values through the response model, and derives OpenAPI from the same models.

### Q: How do you prevent mass assignment?
Define dedicated input models that only contain client-settable fields; never bind request JSON directly to a persistence model.

### Q: How do you implement PATCH properly?
All fields optional, then `model_dump(exclude_unset=True)` to apply only provided fields, so explicit `null` and omitted can be distinguished.

### Q: Where would you enforce prompt-size limits?
At several layers: proxy body-size limit, model field `max_length`, and a token-count check before calling the provider.

## Further reading

- FastAPI docs: "Request Body", "Response Model", "Handling Errors".
- Pydantic docs: "Validators", "Serialization", "Unions".
- Related chapters: [Typing, Dataclasses & Pydantic](/chapters/python-typing-pydantic), [Structured Outputs & JSON Schema](/chapters/structured-outputs).

## Hands-on practice

Design the schemas for a prompt-template API and prove they reject abuse.

### Setup

```bash
uv init schema-lab && cd schema-lab && uv add "fastapi[standard]" && uv add --dev httpx pytest
```

### Steps

1. Create `PromptCreate` (name, template with `max_length=10_000`, variables list), `PromptUpdate` (all optional) and `PromptOut` (adds `id`, `created_at`, omits nothing secret) and an internal `owner_token` that must never be returned.
2. Implement `POST /prompts`, `GET /prompts/{id}`, `PATCH /prompts/{id}` using an in-memory dict.
3. Add a model validator that every `{variable}` in the template appears in `variables`.
4. Use `extra="forbid"` on create and update.
5. Write pytest tests with `fastapi.testclient.TestClient` for: oversized template, unknown field, `owner_token` absent from output, PATCH with explicit null versus omitted.
6. Print `PromptCreate.model_json_schema()` and compare with `/openapi.json`.

### Done when

- [ ] All five test scenarios pass.
- [ ] `owner_token` never appears in any response body.
- [ ] A template variable mismatch gives 422 with the validator's message.
- [ ] You can show `exclude_unset` behaviour with two PATCH requests.

### Stretch

- Return a custom error envelope `{error: {code, message, fields}}` via a `RequestValidationError` handler.
