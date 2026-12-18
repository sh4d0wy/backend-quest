---
title: Input/Output Guardrails, Validation & Moderation
slug: input-output-guardrails
category: ai-guardrails
order: 2
must: true
xp: 20
summary: Checks that run before and after the model call (policy, format, safety, PII, topic) to block or repair bad inputs and outputs, built as fast deterministic rules plus learned classifiers.
readingMinutes: 14
exercises: []
---

## TL;DR

- **Guardrails** are programmatic checks around an LLM call. **Input guardrails** screen the request (abuse, injection attempts, off-topic, PII, size). **Output guardrails** screen the response (schema, toxicity, policy, PII, groundedness, forbidden content).
- Cheap deterministic checks first (length, regex, allow-lists, JSON schema), then **classifiers** (moderation APIs, small safety models), and LLM-based checks last because they cost latency and money.
- On failure choose an action: **block**, **repair/retry** (re-ask with the validation error), **fall back** to a safe canned answer, **redact**, or **escalate** to a human.
- Guardrails reduce risk but are **probabilistic and bypassable**; they complement, never replace, permission controls ([Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks)).
- Budget **latency**: run independent checks in parallel and stream carefully, since output checks need text to exist before they can run.

## Where guardrails sit

```mermaid
flowchart LR
    U["User input"] --> IG["Input guardrails"]
    IG -->|"block"| R1["Refusal / safe message"]
    IG -->|"pass"| LLM["LLM call (+ tools)"]
    LLM --> OG["Output guardrails"]
    OG -->|"fail: repair"| LLM
    OG -->|"fail: block"| R2["Fallback message"]
    OG -->|"pass"| OUT["Response to user"]
```

*Figure: input checks gate the call; output checks gate the response and can trigger a repair loop.*

## Kinds of checks

| Layer | Examples | Method |
|-------|----------|--------|
| Input | Max length, language, banned topics, abusive content, PII, injection patterns | Rules, regex, moderation classifier, small model |
| Output format | Valid JSON, matches schema, allowed enum values | Pydantic / JSON Schema validation |
| Output content | Toxicity, self-harm, hate, sexual content, policy violations | Moderation API, safety classifier |
| Output business rules | No legal/medical advice, no price promises, brand tone | Rules, classifier, LLM judge |
| Grounding | Claims supported by retrieved context, citations present | Judge/NLI model ([Hallucination Mitigation](/chapters/hallucination-mitigation)) |
| Privacy | Remove emails, card numbers, secrets | PII detection ([PII & Data Privacy](/chapters/pii-data-privacy)) |
| Actions | Tool calls allowed for this user and args valid | Code, not prompts ([Tool & Permission Sandboxing](/chapters/agent-sandboxing-permissions)) |

## Validation and repair loop

Format validation is the most valuable and cheapest guardrail. Parse, validate against a schema, and on failure feed the error back once or twice:

```python
from pydantic import BaseModel, Field, ValidationError

class Ticket(BaseModel):
    category: str = Field(pattern="^(billing|bug|account|other)$")
    urgency: int = Field(ge=1, le=5)
    summary: str = Field(max_length=200)

def classify_ticket(call_llm, text: str, max_attempts: int = 3) -> Ticket:
    prompt = f"Return JSON with keys category, urgency, summary for this ticket:\n{text}"
    for _ in range(max_attempts):
        raw = call_llm(prompt)
        try:
            return Ticket.model_validate_json(raw)
        except ValidationError as e:
            prompt += f"\n\nYour previous reply was invalid: {e.errors(include_url=False)}\nReturn only valid JSON."
    raise ValueError("model failed to produce valid output; use fallback path")
```

Prefer the provider's native structured outputs or tool-forced JSON when available ([Structured Outputs](/chapters/structured-outputs)); keep Pydantic validation as the final check since semantic rules (ranges, enums, cross-field constraints) still need enforcement.

## Moderation APIs

OpenAI's moderation endpoint is free to use for classifying text (and images) into harm categories and returns per-category flags and scores:

```python
from openai import OpenAI

client = OpenAI()

def is_safe(text: str) -> tuple[bool, dict]:
    r = client.moderations.create(model="omni-moderation-latest", input=text)
    result = r.results[0]
    return (not result.flagged), result.category_scores.model_dump()
```

Notes: `flagged` uses the provider's default thresholds; for your own policy use `category_scores` with thresholds you choose, and recalibrate when the provider updates the model. Other options include Llama Guard and similar open safety models you can self-host, cloud-provider content filters (Azure AI Content Safety, Bedrock Guardrails, Google safety filters), and framework toolkits such as NVIDIA NeMo Guardrails and Guardrails AI for declarative policies. Check each tool's current docs for configuration; features differ.

## Composing checks with a latency budget

```python
import asyncio

async def run_input_guards(text: str, guards) -> list[str]:
    """Run independent guards concurrently; return the names that failed."""
    results = await asyncio.gather(*(g(text) for g in guards), return_exceptions=True)
    failed = []
    for g, r in zip(guards, results):
        if isinstance(r, Exception):
            failed.append(g.__name__)        # fail closed for safety-critical guards
        elif r is False:
            failed.append(g.__name__)
    return failed
```

Design decisions:

- **Fail closed or open?** If the moderation service times out, block (safety-critical) or allow with logging (low risk, high availability). Decide per guard, explicitly.
- **Streaming**: output guards need text. Options: buffer a sentence or paragraph and check before releasing; check at the end and retract (poor UX); or apply cheap token-level filters during stream and a full check at the end for logging. Many products accept a small buffer delay for safety.
- **Short-circuit**: run cheap guards first and skip expensive ones when one has already blocked.
- **Observability**: log which guard fired, with the decision, but be careful logging the sensitive content itself.

## Policy and refusals

Good guardrail UX matters: refuse **specifically and politely** ("I can't help with medical dosing, but here is how to reach a pharmacist"), offer an alternative, and avoid leaking guard internals that help attackers tune bypasses. Measure **over-refusal** (benign requests blocked) alongside **under-refusal**, using eval sets for both ([Red Teaming](/chapters/red-teaming), [Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets)).

## Real-world examples

- A bank assistant runs: length and language check, PII redaction, topic classifier ("is this about banking?"), then the model, then schema validation, a "no financial advice phrasing" rule check, and a groundedness check against retrieved policy text; any failure returns a templated message and logs for review.
- A kids' education app applies a strict moderation threshold on both the user prompt and the model output, with a human-reviewed allow-list of exceptions.

## Trade-offs

- More guards mean lower risk and higher latency, cost and false positives. Tune per use case; a creative-writing tool and a banking bot need different thresholds.
- LLM-based guards are flexible but can themselves be injected or inconsistent; classifiers are fast but narrow.
- Blocking is safe but frustrating; repair loops improve success but add latency and cost.

## Common pitfalls

- Only checking input and not output (or the reverse).
- Treating `flagged: false` as proof of safety.
- Guards that fail open silently when the service is down.
- Checking the user message only and ignoring retrieved documents and tool results, which are also inputs.
- Unbounded repair loops.
- Blocking based on keyword lists alone (easy to bypass and many false positives).
- No metrics on block rate and false positives.

## Interview questions

### Q: What are input and output guardrails and why both?
Input guards stop bad or malicious requests before spending tokens; output guards catch what the model produced despite a good input (hallucination, toxic content, PII leakage, invalid format). Either alone leaves gaps.

### Q: How do you enforce structured output reliably?
Use provider structured outputs or constrained decoding when available, validate with a schema library (Pydantic), retry with the validation error a bounded number of times, and have a fallback path.

### Q: How do guardrails interact with streaming?
Output checks need content, so buffer small chunks before display, or check after the fact and accept the risk for low-severity categories. High-severity categories justify buffering.

### Q: Fail open or fail closed?
Per risk: safety and compliance checks fail closed; low-risk quality checks may fail open with alerts. Make the choice explicit and test it.

### Q: Are guardrails enough to secure an agent?
No. They are probabilistic. Real protection comes from permissions, scoped credentials, sandboxing and human approval for sensitive actions.

## Further reading

- OpenAI moderation guide; Azure AI Content Safety, Amazon Bedrock Guardrails and Llama Guard documentation.
- NVIDIA NeMo Guardrails and Guardrails AI documentation.
- Related chapters: [Structured Outputs & JSON Schema](/chapters/structured-outputs), [Prompt Injection & Jailbreaks](/chapters/prompt-injection-jailbreaks), [PII & Data Privacy](/chapters/pii-data-privacy), [Hallucination Mitigation](/chapters/hallucination-mitigation).

## Hands-on practice

Wrap an LLM call with input guards, an output schema check with repair, and a moderation step; measure false positives.

### Setup

Python 3.12+, `pip install pydantic openai` (moderation endpoint needs an OpenAI key; otherwise implement the classifier step as a stub with a keyword list and note its weakness).

### Steps

1. Write input guards: max 2000 characters, reject empty, and a regex for obvious secrets (`sk-` style keys).
2. Add the moderation guard and print category scores for 5 benign and 5 clearly abusive messages (use mild examples).
3. Implement `classify_ticket` with the repair loop and test it with a fake `call_llm` that returns invalid JSON twice and then valid JSON.
4. Add an output business-rule guard that blocks responses containing guarantees such as "guaranteed refund".
5. Run all guards concurrently with `asyncio.gather` and add a timeout; test fail-closed behavior by making one guard hang.
6. Create 30 benign and 10 adversarial messages and report block rates (false positives and false negatives).

### Done when

- [ ] Invalid model output is repaired within the attempt limit, or falls back cleanly.
- [ ] A hung guard follows the documented fail-closed or fail-open choice.
- [ ] You have measured false-positive and false-negative rates on your small set.
- [ ] Every block records which guard fired.

### Stretch

- Implement buffered streaming that checks each sentence before releasing it.
