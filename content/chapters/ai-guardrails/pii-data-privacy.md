---
title: PII & Data Privacy
slug: pii-data-privacy
category: ai-guardrails
order: 3
must: false
xp: 10
summary: Detect and minimize personal data before it reaches models, logs and vector stores, and handle retention, consent, residency and deletion across the whole LLM pipeline.
readingMinutes: 13
exercises: []
---

## TL;DR

- Personal data (PII) flows into LLM systems through **prompts, retrieved documents, tool results, logs, traces, caches, vector indexes, eval datasets and fine-tuning data**. Each is a place it can leak or persist.
- Core principles: **data minimization** (send only what is needed), **redact or pseudonymize before the call**, **control retention and access**, honor **deletion** requests, and know where data is processed (**residency**, sub-processors).
- Detect with **regex plus NER** (for example Microsoft Presidio) and validators (Luhn check for cards); no detector is perfect, so combine with minimization and policy.
- **Pseudonymize reversibly** when the model needs context ("[PERSON_1]") and restore after the response, keeping the mapping outside the model.
- Legal frameworks (GDPR, CCPA, HIPAA, PCI DSS) impose obligations; this chapter is engineering guidance, not legal advice.

## Where PII lives in an LLM system

```mermaid
flowchart LR
    U["User input"] --> P["Prompt"]
    D["RAG documents"] --> P
    T["Tool results (CRM, DB)"] --> P
    P --> M["Model provider"]
    M --> O["Response"]
    P --> L["Logs / traces"]
    O --> L
    P --> C["Caches"]
    D --> V["Vector index"]
    L --> E["Eval datasets / fine-tuning data"]
```

*Figure: personal data can persist in logs, caches, vector indexes and training or eval sets, not only in the model call.*

## Detect and redact

Microsoft Presidio is a widely used open-source toolkit: `AnalyzerEngine` finds entities and `AnonymizerEngine` masks them. It needs an NLP model (spaCy) installed; check its docs for current setup.

```python
from presidio_analyzer import AnalyzerEngine
from presidio_anonymizer import AnonymizerEngine

analyzer = AnalyzerEngine()
anonymizer = AnonymizerEngine()

text = "Hi, I'm Priya Shah, email priya@example.com, card 4111 1111 1111 1111."
findings = analyzer.analyze(text=text, language="en")
masked = anonymizer.anonymize(text=text, analyzer_results=findings)
print(masked.text)    # entities replaced with placeholders such as <PERSON>, <EMAIL_ADDRESS>
```

A dependency-free fallback for structured identifiers (regex plus validation):

```python
import re

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
CARD = re.compile(r"\b\d(?:[ -]?\d){12,18}\b")

def luhn_ok(number: str) -> bool:
    digits = [int(c) for c in number if c.isdigit()][::-1]
    total = sum(d if i % 2 == 0 else (d * 2 - 9 if d * 2 > 9 else d * 2) for i, d in enumerate(digits))
    return len(digits) >= 13 and total % 10 == 0

def redact(text: str) -> str:
    text = EMAIL.sub("[EMAIL]", text)
    return CARD.sub(lambda m: "[CARD]" if luhn_ok(m.group()) else m.group(), text)
```

Regex is good for structured IDs (emails, cards, phone formats, national IDs); names, addresses and free-text health details need NER or an LLM-based detector, which have both misses and false positives. Measure recall on your own data.

## Reversible pseudonymization

When the answer must refer to the person, replace entities with stable tokens, call the model, then restore:

```python
class Pseudonymizer:
    def __init__(self): self.fwd, self.rev = {}, {}
    def mask(self, entity: str, kind: str) -> str:
        if entity not in self.fwd:
            token = f"[{kind}_{len(self.fwd) + 1}]"
            self.fwd[entity], self.rev[token] = token, entity
        return self.fwd[entity]
    def restore(self, text: str) -> str:
        for token, entity in self.rev.items():
            text = text.replace(token, entity)
        return text
```

Keep the mapping server-side per request or session, never in the prompt, and delete it when done.

## Controls across the pipeline

| Stage | Controls |
|-------|----------|
| Collection | Minimize fields; get consent; classify data sensitivity |
| Before the model | Redact or pseudonymize; allow-list which fields tools may return to the model; choose provider terms (zero data retention, no training on your data, a DPA) |
| Prompts and logs | Log metadata always, content selectively; redact before logging; short retention; restricted access; encrypt at rest |
| RAG / vector DB | Per-user or per-tenant access control at retrieval time (filter by ACL metadata); do not embed raw sensitive fields unnecessarily; support deletion by source id |
| Caches | Scope by tenant/user; no sharing of personalized answers ([Semantic Caching](/chapters/semantic-caching)) |
| Evals and fine-tuning | Scrub and anonymize production data first; limit who sees it |
| Output | Output PII scan to prevent leaking other users' data or memorized data |
| Lifecycle | Deletion and export workflows (right to erasure) that reach logs, caches, indexes and backups with defined timelines |

Two LLM-specific risks: **leakage across users** (shared cache, shared conversation memory, retrieval without access filtering) and **training-data memorization**, relevant if you fine-tune on user data. Embeddings are not anonymous: text can often be partially reconstructed from them, so protect vector stores like the source data.

## Residency and providers

- Know where the provider processes and stores data; many offer regional endpoints and retention controls. Route by tenant region at the gateway ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)).
- For regulated data (health, financial) use providers that sign the required agreements (such as a BAA for HIPAA workloads), or self-host an open-weights model ([Open-Source Models & Self-Hosting](/chapters/self-hosting-open-models)).
- Third-party tools in the pipeline (eval platforms, tracing SaaS, judge models) are also processors of the data. Include them in your inventory.

## Real-world examples

- A support copilot masks customer names, emails and order numbers before calling the model, restores them in the draft reply shown to the agent, and stores only redacted transcripts for evals.
- A company discovered full prompts, including customer addresses, in a third-party tracing tool with 1-year retention; it added a redaction step in the logging layer and reduced retention to 14 days.
- A RAG assistant over internal HR documents filters chunks by the caller's access groups at query time, since embedding everything into one index would let any employee retrieve salary data.

## Trade-offs

- Redaction protects privacy but removes context the model may need (reducing quality); pseudonymization preserves structure.
- Aggressive detection yields false positives that garble answers; lenient detection leaks. Tune using recall-focused measurement on real samples.
- Self-hosting maximizes control but costs infrastructure and usually some model quality.
- Logging everything aids debugging and evals but expands breach scope.

## Common pitfalls

- Redacting the prompt but not the logs, traces, caches or analytics events.
- Retrieval without per-user authorization checks.
- Assuming "the provider does not train on API data" equals no retention or compliance.
- Putting PII in vector metadata that is not covered by deletion flows.
- Using production data in eval and fine-tuning sets without anonymization.
- Trusting a single detector; no recall measurement.

## Interview questions

### Q: How do you keep PII away from an LLM provider?
Minimize what is sent, detect with regex and NER and redact or pseudonymize before the call, restore after, restrict tool results to needed fields, and choose provider terms with no retention or training. For the most sensitive data self-host or use regional/private deployments.

### Q: How do you handle a GDPR deletion request in a RAG system?
Track source ids on every chunk, vector and cache entry, delete by id from the index, caches, logs and eval sets within a defined timeline, and document backup expiry. Design deletion into ingestion from the start.

### Q: How do you prevent one user seeing another's data in a RAG assistant?
Enforce authorization at retrieval time with ACL metadata filters tied to the verified user, scope caches and memory per user/tenant, and test with cross-user cases.

### Q: Are embeddings anonymous?
No. They can leak information and partially reconstruct inputs, so treat the vector store as sensitive data.

## Further reading

- Microsoft Presidio documentation.
- OWASP Top 10 for LLM Applications: Sensitive Information Disclosure.
- Provider data-usage and retention policies; GDPR and HIPAA guidance from the relevant regulators.
- Related chapters: [Input/Output Guardrails](/chapters/input-output-guardrails), [Semantic Caching](/chapters/semantic-caching), [RAG Architecture](/chapters/rag-architecture), [Observability & Tracing](/chapters/llm-observability-tracing).

## Hands-on practice

Build a redact, call, restore pipeline and audit where the PII still leaks.

### Setup

Python 3.12+, the standard library only for the regex version; optionally `pip install presidio-analyzer presidio-anonymizer` plus a spaCy English model.

### Steps

1. Write 10 sample messages with names, emails, phone numbers and card numbers (fake data, including a number that fails the Luhn check).
2. Implement `redact` and report which items it misses (names, for example).
3. Add Presidio (or an LLM-based detector) and compare recall on your 10 messages.
4. Implement the `Pseudonymizer`, call a fake `call_llm` that echoes the masked text, and verify `restore` rebuilds the original reply.
5. Write a logging wrapper that redacts before writing; grep the log file for any raw email.
6. List every place the original text could persist in your toy app (cache dict, log file, mapping) and add a deletion function that clears them by user id.

### Done when

- [ ] No raw email or valid card number appears in the log file.
- [ ] You report recall of each detector on your samples, including misses.
- [ ] Restore works and the mapping is discarded after the request.
- [ ] A deletion function removes a user's data from every store you created.

### Stretch

- Add an output scan that blocks responses containing a PII pattern not present in the user's own input.
