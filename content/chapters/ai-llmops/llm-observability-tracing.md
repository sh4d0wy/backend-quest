---
title: Observability & Tracing (Langfuse, OpenTelemetry)
slug: llm-observability-tracing
category: ai-llmops
order: 1
must: true
xp: 20
summary: Trace every LLM request, retrieval and tool call as spans with prompts, tokens, cost, latency and user feedback, using Langfuse or OpenTelemetry GenAI conventions.
readingMinutes: 22
exercises: []
---

## TL;DR

- LLM apps fail in ways logs and HTTP metrics cannot show: a 200 OK with a wrong, slow or expensive answer. You need **traces** that capture inputs, outputs, model, tokens, cost, latency and the steps in between (retrieval, tool calls).
- A **trace** is one end-to-end request; **spans** (Langfuse calls them observations) are nested steps: `generation` (LLM call), `retriever`, `tool`, plain `span`. Attach `user_id`, `session_id`, tags and a prompt version.
- Two routes: **Langfuse** (open-source LLM observability platform: traces, prompt management, datasets, evals, scores) and **OpenTelemetry** with the GenAI semantic conventions (vendor-neutral spans exported to any backend). They combine: Langfuse can ingest OTel.
- Record **token usage and cost** per span, and attach **scores** (user thumbs, LLM-judge, rule checks) to traces. That is what turns tracing into quality monitoring.
- Prompts and outputs contain user data: sample, redact and set retention deliberately.

## What to capture

```mermaid
flowchart TD
    R[Trace: POST /chat<br/>user, session, prompt_version] --> A[span: guardrail input check]
    R --> B[span: retriever<br/>query, top_k, doc ids, scores]
    R --> C[generation: chat model<br/>messages, params, output,<br/>input/output tokens, cost, TTFT]
    C --> D[tool: search_orders<br/>args, result, error]
    D --> E[generation: final answer]
    R --> F[score: user_feedback = 1]
    R --> G[score: faithfulness = 0.8 judge]
```
*Figure: one chat request as a trace with nested spans for retrieval, model calls and tools, and scores attached afterwards.*

| Signal | Why |
|--------|-----|
| Full prompt (system, messages, retrieved context) and response | Debug wrong answers; build eval datasets from production |
| Model name, version and parameters (temperature, max tokens) | Reproduce; compare models |
| Input/output tokens, cached tokens, cost | Spend by feature, tenant and prompt version |
| Latency, **time to first token**, tokens per second | UX ([Latency & Streaming UX](/chapters/latency-streaming-ux)) |
| Tool calls with arguments and errors | Agent debugging ([Agent Failure Modes & Cost Control](/chapters/agent-failure-modes-cost)) |
| Retrieval: query, chunk ids, similarity scores | RAG debugging ([RAG Failure Modes](/chapters/rag-failure-modes)) |
| Finish reason, errors, retries, fallbacks | Truncation and provider issues |
| User/session/tenant ids, release, prompt version | Slice metrics, attribute regressions |
| Scores and feedback | Quality over time |

## Langfuse

Langfuse is an open-source LLM engineering platform (cloud or self-hosted). The Python SDK (v3+, built on OpenTelemetry) reads credentials from environment variables:

```bash
export LANGFUSE_PUBLIC_KEY="pk-lf-..."
export LANGFUSE_SECRET_KEY="sk-lf-..."
export LANGFUSE_BASE_URL="https://cloud.langfuse.com"   # or your self-hosted URL
```

The simplest integration is the drop-in OpenAI wrapper, which records each call as a generation with usage:

```python
from langfuse.openai import openai   # instead of `import openai`

resp = openai.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "Summarise RAG in one line."}],
    name="summarise",                 # shown on the generation
    metadata={"feature": "docs-chat"},
)
```

For your own steps, use the `@observe` decorator and context managers, and propagate trace-level attributes:

```python
from langfuse import get_client, observe, propagate_attributes

langfuse = get_client()

@observe()                                   # creates a span, nests automatically
def retrieve(query: str) -> list[str]:
    return vector_search(query, k=5)

@observe(as_type="generation")               # marks an LLM call
def answer(query: str, docs: list[str]) -> str:
    return call_llm(query, docs)

@observe()
def handle(query: str, user_id: str, session_id: str) -> str:
    with propagate_attributes(user_id=user_id, session_id=session_id,
                              tags=["docs-chat"], version="prompt-v7"):
        return answer(query, retrieve(query))

# Short-lived scripts and workers: flush before exit.
langfuse.flush()
```

Notes verified against the current Langfuse Python docs: `get_client`, `observe`, `propagate_attributes` are imported from `langfuse`; `start_as_current_observation(as_type=..., name=...)` is the context-manager form; `flush()` sends buffered data and `shutdown()` flushes and stops background threads; `LANGFUSE_OBSERVE_DECORATOR_IO_CAPTURE_ENABLED` toggles automatic capture of function inputs and outputs (turn it off for sensitive functions). Data is sent asynchronously in batches, so tracing adds little request latency, but **serverless and CLI processes must flush**.

Langfuse also provides: **scores** attached to traces or observations (numeric, boolean, categorical; from users, code or LLM judges), **sessions** (group traces in a conversation), **prompt management** (versioned prompts fetched at runtime, linked to traces; see [Deployment, Scaling & Versioning](/chapters/llm-deployment-versioning)), **datasets** and experiments ([Eval Datasets & Metrics](/chapters/eval-fundamentals-golden-sets)).

## OpenTelemetry GenAI conventions

OpenTelemetry (OTel) standardises traces, metrics and logs across languages and backends. A set of **GenAI semantic conventions** define how to name and attribute LLM spans so tools interoperate. They are still marked **Development** (not stable), and the spec now lives in the separate `semantic-conventions-genai` repository, so pin versions and expect attribute renames.

Core ideas of the client span conventions:

- Span name: operation plus model, for example `chat gpt-4o-mini`; span kind `CLIENT`.
- `gen_ai.operation.name`: for example `chat`, `text_completion`, `embeddings`, `execute_tool`.
- `gen_ai.provider.name`: for example `openai`, `anthropic`, `aws.bedrock`.
- `gen_ai.request.model`, `gen_ai.response.model`, request parameters such as `gen_ai.request.temperature`, `gen_ai.request.max_tokens`.
- `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`.
- Metrics such as `gen_ai.client.token.usage` and `gen_ai.client.operation.duration`.
- **Message content** (prompts, completions) is opt-in because it is sensitive and large; capture it deliberately.

A manual span following the conventions, exporting over OTLP (`pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http`):

```python
from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

provider = TracerProvider(resource=Resource.create({"service.name": "docs-chat"}))
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))  # endpoint from OTEL_EXPORTER_OTLP_* env
trace.set_tracer_provider(provider)
tracer = trace.get_tracer("docs-chat")

def traced_chat(client, model: str, messages: list[dict]):
    with tracer.start_as_current_span(f"chat {model}", kind=trace.SpanKind.CLIENT) as span:
        span.set_attribute("gen_ai.operation.name", "chat")
        span.set_attribute("gen_ai.provider.name", "openai")
        span.set_attribute("gen_ai.request.model", model)
        resp = client.chat.completions.create(model=model, messages=messages)
        span.set_attribute("gen_ai.usage.input_tokens", resp.usage.prompt_tokens)
        span.set_attribute("gen_ai.usage.output_tokens", resp.usage.completion_tokens)
        return resp
```

Instrumentation libraries (OpenLLMetry/Traceloop, OpenInference, the OTel contrib packages) auto-instrument provider SDKs and frameworks, emitting these spans for you. Langfuse's v3 SDK is built on OTel and can also receive OTLP traces, so you can instrument once with OTel and send to Langfuse, Jaeger, Tempo or a vendor.

### Langfuse vs OTel

| Aspect | Langfuse SDK | Plain OTel + GenAI conventions |
|--------|-------------|--------------------------------|
| Focus | LLM-native UI: prompts, scores, datasets, cost | General telemetry, one pipeline for all services |
| Setup | `@observe`, drop-in wrappers | Instrumentation + collector + backend |
| Vendor lock-in | Open-source, self-hostable | Neutral by design |
| Maturity | Product features stable | GenAI conventions still in development |
| Best when | LLM team wants evals + prompt mgmt quickly | Org already runs OTel and wants one trace across services |

A common setup: OTel context propagation across services (so an LLM span nests under the HTTP request span), exported to the existing backend, with Langfuse for LLM-specific analysis.

## Cost and quality monitoring

- Compute cost from token usage times a price table (keep prices versioned; providers change them). Break down by feature, tenant, model and prompt version ([Cost Tracking, Budgets, Keys & Multi-Tenancy](/chapters/llm-cost-keys-tenancy)).
- Attach **online scores**: user thumbs, "regenerate" clicks, an LLM judge run on a sample, rule checks (valid JSON, contains citation). Dashboard averages per prompt version; alert on drops.
- Sample high-volume traffic (for example 100% of errors and low-score traces, 5% of the rest) to control storage.
- Turn bad traces into regression cases: "add to dataset" in the UI or a script ([Regression Evals & CI](/chapters/offline-online-evals-ci)).

## Privacy and retention

Prompts include PII, secrets and proprietary data. Redact before export (mask hook in the SDK or collector processor), disable content capture on sensitive routes, set retention limits, restrict UI access, and self-host if data cannot leave your network ([PII Detection & Redaction](/chapters/pii-data-privacy)).

## Real-world examples

- A support chatbot team found via traces that 12% of "bad answers" had empty retrieval results, a RAG indexing problem invisible in HTTP metrics.
- An agent that looped on a failing tool was spotted by a trace with 40 nested tool spans; the fix was a retry cap.
- Cost spikes traced to one tenant's feature calling a large model for classification; routed to a small model ([Provider Routing & Fallbacks](/chapters/provider-routing-fallbacks)).

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| Log full prompts | Debuggable, dataset source | Privacy risk, storage cost |
| Redact/sample | Safer, cheaper | Harder debugging |
| Self-host Langfuse | Data control | Operate Postgres/ClickHouse/Redis stack |
| Managed SaaS | Zero ops | Data leaves your network |
| OTel GenAI | Interoperable | Spec in flux, fewer LLM-specific features |
| Auto-instrumentation | Fast | Less control over what is captured |

## Common pitfalls

- Not flushing in short-lived processes, so traces never arrive.
- Logging system prompts with embedded secrets or PII.
- No prompt version on traces, so regressions cannot be attributed.
- Tracking cost only at the provider invoice level.
- Streaming responses not finalised: span ends before the stream completes, losing output and tokens.
- High-cardinality values (raw prompts) used as metric labels.
- Relying on average latency; use p95/p99 and TTFT.

## Interview questions

### Q: Why is normal APM not enough for an LLM app?
Failures are semantic and economic, not HTTP errors: wrong or ungrounded answers, runaway tokens, slow first token, tool loops. You need prompt/response capture, token and cost accounting, step-level spans for retrieval and tools, and quality scores.

### Q: What is a trace versus a span versus a score?
A trace is one request end to end. Spans are nested operations in it (LLM generation, retrieval, tool). A score is a quality value (numeric, boolean, categorical) attached to a trace or span by a user, rule or judge.

### Q: How do OpenTelemetry GenAI conventions help?
They standardise span names and attributes (`gen_ai.operation.name`, `gen_ai.request.model`, token usage) so any OTel backend can analyse LLM calls and one trace can cross services. They are still in Development status, so pin versions.

### Q: How do you handle sensitive prompts?
Redact at the SDK or collector, make content capture opt-in per route, sample, restrict access, limit retention, or self-host.

### Q: How do you detect a quality regression after a prompt change?
Version prompts, tag traces, compare scores and cost between versions, run offline evals pre-release, and roll back by flag.

## Further reading

- Langfuse documentation: Python SDK instrumentation, scores, prompt management, self-hosting.
- OpenTelemetry docs and the `semantic-conventions-genai` repository.
- OpenLLMetry (Traceloop) and OpenInference instrumentation projects.
- Related chapters: [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing), [Eval Datasets & Metrics](/chapters/eval-fundamentals-golden-sets), [Rate Limits, Retries & Backoff](/chapters/llm-api-rate-limits-retries), [Tokenization & Cost](/chapters/tokenization-cost).

## Hands-on practice

Trace a small RAG-style function end to end and answer "why was this slow or expensive?" from the UI.

### Setup

Python 3.12+, `uv add langfuse openai`, a Langfuse Cloud free project or a self-hosted instance (`git clone` the Langfuse repo and `docker compose up`), keys exported as above, and an LLM API key.

### Steps

1. Wrap the OpenAI client with `from langfuse.openai import openai` and make 3 calls; find them in the UI with token counts and cost.
2. Write `retrieve` (a stub returning fixed chunks with sleep), `answer` and `handle` with `@observe`; confirm the nested tree.
3. Add `propagate_attributes` with a user, session, tag and prompt version; filter the UI by each.
4. Attach a score (`1` or `0`) to a trace from a script after the fact.
5. Add the manual OTel span from this chapter, export it to a local collector or Jaeger (`docker run jaegertracing/all-in-one`) and compare attribute names with Langfuse's view.
6. Mask email addresses before they are recorded.

### Done when

- [ ] A single trace shows retrieval and generation as nested spans with durations.
- [ ] You can name the most expensive trace of the day and why.
- [ ] Traces filter by user, session and prompt version.
- [ ] A score is visible on a trace and averages by version.
- [ ] A test input containing an email shows `[REDACTED]` (or your mask) in the UI.
- [ ] A short script run shows all spans after `flush()` and some missing without it.

### Stretch

- Stream a response and make sure the span records output and time to first token.
- Add a 5% sampling rule and always-keep for error traces.
