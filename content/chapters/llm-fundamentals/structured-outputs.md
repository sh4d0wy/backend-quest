---
title: Structured Outputs & JSON Schema
slug: structured-outputs
category: llm-fundamentals
order: 6
must: true
xp: 20
summary: Constrain model output to a JSON Schema (or Pydantic model) so downstream code can parse it reliably instead of scraping free text.
readingMinutes: 18
exercises: []
---

## TL;DR

- Asking for "JSON" in a prompt works most of the time, which is exactly the problem: the failures hit production.
- **Structured outputs** constrain decoding to a **JSON Schema**, so the response is valid JSON that matches the schema. On Claude: `output_config={"format": {"type": "json_schema", "schema": {...}}}`, or `client.messages.parse(..., output_format=PydanticModel)` which returns a validated object.
- Schema-valid is not **semantically** valid. A field can be well-typed and wrong. Still validate business rules and keep evals.
- Constrain with `enum`, `required`, and `additionalProperties: false`. Keep schemas small and flat; every field costs tokens and attention.
- Older or other models without native schema enforcement: use tool calling with `strict`, JSON mode, or validate-and-retry with Pydantic.

## Why it matters

```mermaid
flowchart LR
  A[Free text prompt] --> B[Model]
  B --> C{Parse JSON}
  C -->|ok| D[Use]
  C -->|fail| E[Retry or crash]
  A2[Schema-constrained call] --> B2[Model]
  B2 --> D2[Always parseable, matches schema]
```

*Figure: prompting for JSON needs a failure path; schema-constrained decoding removes the parse failure class.*

Typical uses: extraction (invoices, resumes), classification with confidence, routing decisions, plans for agents, and judge scores in evals.

## Option 1: Pydantic with `messages.parse` (recommended)

```python
from typing import Literal
import anthropic
from pydantic import BaseModel, Field

class Ticket(BaseModel):
    category: Literal["billing", "bug", "feature_request", "other"]
    priority: int = Field(ge=1, le=5, description="1 = urgent")
    summary: str
    needs_human: bool

client = anthropic.Anthropic()

resp = client.messages.parse(
    model="claude-sonnet-5-5",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Extract from: 'Charged twice, please fix ASAP!!'"}],
    output_format=Ticket,
)
ticket: Ticket = resp.parsed_output     # a validated Ticket instance
print(ticket.category, ticket.priority)
```

## Option 2: raw JSON Schema

```python
import json
import anthropic

client = anthropic.Anthropic()

schema = {
    "type": "object",
    "properties": {
        "name": {"type": "string"},
        "email": {"type": "string"},
        "plan": {"type": "string", "enum": ["free", "pro", "enterprise"]},
    },
    "required": ["name", "email", "plan"],
    "additionalProperties": False,
}

resp = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=1024,
    messages=[{"role": "user", "content": "John Smith (john@example.com) wants the Enterprise plan."}],
    output_config={"format": {"type": "json_schema", "schema": schema}},
)
data = json.loads(next(b.text for b in resp.content if b.type == "text"))
```

Notes: check `stop_reason` first (`max_tokens` can still cut the JSON, `refusal` returns no schema-valid body), and know the documented limits of the feature (some schema keywords are unsupported, and it is incompatible with citations on documents). Read the current structured-outputs docs before relying on exotic JSON Schema features such as recursion, `oneOf` or numeric bounds.

## Schema design rules

| Do | Why |
|----|-----|
| `enum` for closed sets | Removes spelling variants |
| `required` + `additionalProperties: false` | No missing or surprise fields |
| Put a `reasoning` string field **before** the answer field if you want brief reasoning | Fields are generated in order, so reasoning can precede the verdict |
| Descriptions on fields | They act as per-field instructions |
| Nullable/optional for "unknown" | Prevents the model inventing values |
| Flat, small schemas | Fewer tokens, fewer errors |

```mermaid
flowchart TD
  A[Need structured data] --> B{Model supports schema-constrained output?}
  B -->|Yes| C[Use it with Pydantic / JSON Schema]
  B -->|No| D{Tool calling with strict schema?}
  D -->|Yes| E[Define a tool, read tool_use.input]
  D -->|No| F[Prompt + JSON mode + Pydantic validate + retry with error message]
```

*Figure: prefer enforcement by the decoder; fall back to tool schemas, then to validate-and-retry.*

## Validate-and-retry fallback

```python
from pydantic import ValidationError

def extract(text: str, tries: int = 3) -> Ticket:
    feedback = ""
    for _ in range(tries):
        raw = call_model(text + feedback)           # your LLM call returning a str
        try:
            return Ticket.model_validate_json(raw)
        except ValidationError as e:
            feedback = f"\nYour previous JSON was invalid: {e.errors()[:3]}. Return only corrected JSON."
    raise ValueError("model could not produce valid output")
```

## Real-world examples

- **Invoice pipeline**: schema with `vendor`, `total_cents` (integer, not float), `currency` enum, `line_items[]`. Schema-valid JSON went from about 97% to 100%; accuracy checks (line totals sum to the total) still caught about 2% wrong values.
- **Agent planner** returns `{"steps":[{"tool":..., "args":...}]}` validated before any tool runs, so a malformed plan never reaches execution.
- **LLM-as-judge** returns `{"score": 1-5, "reason": str}` to aggregate scores automatically ([LLM-as-judge](/chapters/llm-as-judge)).

## Trade-offs

- **Schema enforcement vs flexibility**: strict schemas block creative or unexpected content; leave an `other`/`notes` field for the rest.
- **Latency**: first request with a new schema may be slower while it is processed and cached by the provider.
- **Schema size**: large schemas eat context and can reduce accuracy.
- **Constrained decoding** can slightly change the model's natural answers; always eval.

## Common pitfalls

- Trusting types and skipping business validation (negative amounts, future dates, IDs that do not exist).
- Using `float` for money; use integer cents.
- Forgetting `max_tokens` is large enough for the whole JSON.
- Not handling `refusal` and `max_tokens` stop reasons.
- Using a deprecated parameter name; the current Claude API uses `output_config.format`, not `output_format` in `create()`.
- Sending huge schemas with deep nesting "just in case".

## Interview questions

### Q: How do you guarantee an LLM returns valid JSON?
Use schema-constrained decoding (structured outputs) so invalid tokens cannot be produced, or tool calling with strict schemas. Without those, parse with a validator and retry with the error fed back. Either way, validate semantics separately.

### Q: Does schema-valid mean correct?
No. Types and enums can be right while values are wrong. Add business-rule checks, cross-field consistency checks, and evals against ground truth.

### Q: Structured outputs vs function calling?
Structured outputs shape the model's final answer. Tool calling lets the model request an action with arguments. They use similar schemas; use structured outputs when you only want data back, tools when something must be executed ([tool calling](/chapters/tool-calling)).

### Q: Why would you put a reasoning field first in a schema?
Tokens are generated in order. If the verdict comes first, any reasoning after it only rationalizes. Putting a short `reasoning` before `verdict` lets the answer depend on it.

### Q: Pydantic vs raw JSON Schema?
Pydantic gives types, validation, IDE support, and generates the JSON Schema for you; raw schema is fine for small static cases or non-Python services.

## Further reading

- Anthropic docs: structured outputs; OpenAI docs: structured outputs.
- JSON Schema specification (json-schema.org).
- Pydantic docs: `model_json_schema`, `model_validate_json`.
- Libraries: Instructor, Outlines (constrained decoding for open models).

## Hands-on practice

Extract structured data and measure real failure rates.

### Setup

- Python 3.12+, `pip install anthropic pydantic`, credentials configured.
- 20 short messy texts (emails or receipts) with hand-written expected values.

### Steps

1. Define a Pydantic model for the fields you need, with enums and a nullable field.
2. Implement extraction with `messages.parse`; log `stop_reason` and `usage`.
3. Implement a second version using plain prompting and `json.loads`, and count parse failures over the 20 cases (repeat 3 times).
4. Add one business-rule validator (for example, line items sum to total) and count violations.
5. Compare field-level accuracy against your expected values.

### Done when

- [ ] Schema-constrained version has 0 parse failures across all runs.
- [ ] You report field-level accuracy, not just validity.
- [ ] A business-rule check catches at least one valid-but-wrong output, or you show none occurred over your set.
- [ ] `refusal` and `max_tokens` are handled explicitly in your code.
