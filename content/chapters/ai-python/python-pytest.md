---
title: Testing with pytest
slug: python-pytest
category: ai-python
order: 8
must: false
xp: 10
summary: "Write fast, reliable tests with pytest fixtures, parametrization, mocks and async tests, including for non-deterministic LLM code."
readingMinutes: 20
exercises: []
---

## TL;DR

- pytest finds `test_*.py` files and `test_*` functions, uses plain `assert`, and gives rich failure output.
- **Fixtures** provide setup/teardown and dependency injection; **parametrize** runs one test over many inputs; **monkeypatch** swaps things safely.
- Never call a real LLM in unit tests: inject a fake client. Test the deterministic parts (parsing, prompts, routing, retries) exhaustively; judge model quality with [evals](/chapters/eval-fundamentals-golden-sets), not unit tests.
- Async code: use `pytest-asyncio` (or `anyio`'s pytest plugin).

## Basics

```python
# tests/test_chunking.py
import pytest
from app.chunking import split_text

def test_short_text_is_one_chunk():
    assert split_text("hello", size=100) == ["hello"]

@pytest.mark.parametrize("text,size,expected_n", [
    ("a" * 10, 5, 2),
    ("a" * 11, 5, 3),
    ("", 5, 0),
])
def test_chunk_counts(text, size, expected_n):
    assert len(split_text(text, size)) == expected_n

def test_rejects_bad_size():
    with pytest.raises(ValueError, match="size"):
        split_text("x", size=0)
```

Run with `uv run pytest -q`, `-k name` to filter, `-x` to stop at first failure, `-vv` for diffs, `--lf` for last failures.

## Fixtures

```python
import pytest

@pytest.fixture
def fake_llm():
    class Fake:
        def __init__(self): self.calls = []
        async def complete(self, prompt: str) -> str:
            self.calls.append(prompt)
            return '{"severity": "info", "message": "looks fine"}'
    return Fake()

@pytest.fixture(scope="session")
def db():
    conn = make_test_db()
    yield conn            # code after yield is teardown
    conn.close()
```

Scopes: `function` (default), `class`, `module`, `session`. Put shared fixtures in `conftest.py`; they are discovered automatically. Prefer small fixtures composed together over one giant one. `tmp_path` and `monkeypatch` are built in.

```python
def test_reads_api_key(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    assert load_settings().api_key == "test"
```

## Async tests

```toml
# pyproject.toml
[tool.pytest.ini_options]
asyncio_mode = "auto"
```

```python
async def test_review_parses_output(fake_llm):
    review = await run_review(fake_llm, diff="...")
    assert review.severity == "info"
    assert "diff" in fake_llm.calls[0]
```

With `asyncio_mode = "auto"` (pytest-asyncio), `async def` tests run on an event loop without a decorator; in the default strict mode mark them `@pytest.mark.asyncio`.

## Testing HTTP calls

```python
import httpx

def test_client_parses_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": "rate limited"}, headers={"retry-after": "1"})
    client = httpx.Client(transport=httpx.MockTransport(handler))
    ...
```

`MockTransport` needs no extra dependency. Test retry and backoff by returning 429, 429, then 200, and assert the call count (patch `asyncio.sleep` so tests stay fast).

## Mocking and its limits

`unittest.mock` (`patch`, `AsyncMock`) ships with Python. Prefer **fakes** (small hand-written stand-ins) over deep mocks: they survive refactors, mocks encode implementation details.

```mermaid
flowchart TD
  A[unit tests: parsing, prompts, routing, retries] --> B[fake LLM, in-memory DB, fast]
  C[integration tests: real DB or vector store in Docker] --> D[a few, slower]
  E[evals: real model on golden set] --> F[scheduled or CI gate, costs money]
```
*Figure: test pyramid for LLM apps; evals sit beside, not instead of, the pyramid.*

## Real-world examples

- A code-review bot has tests that feed canned diffs and canned model JSON to the parser, verifying line-number mapping and severity filtering, with zero API calls.
- A RAG service uses a session-scoped Postgres+pgvector container fixture and function-scoped transactions rolled back after each test.
- CI runs `pytest` on every PR (seconds) and a separate nightly eval job (minutes, paid).

## Trade-offs

- **Record/replay (VCR-style cassettes)**: realistic but stale and brittle when prompts change.
- **Mocks vs fakes**: mocks are quick to write, fakes are more robust.
- **Real model in tests**: closest to production, but slow, costly and flaky; reserve for evals with tolerance.
- **High coverage vs useful coverage**: a 95 percent figure that never asserts on model output behaviour is false comfort.

## Common pitfalls

- Tests that depend on order or shared mutable state; use fixtures that reset.
- Asserting exact LLM text. Assert structure, key facts, or use an eval metric.
- Slow tests from real `sleep` in retry logic; patch it.
- Patching the wrong import path (patch where the name is *used*, not where it is defined).
- Missing `await` in async tests, so assertions never run.
- Leaking real credentials into tests; set fake env vars with `monkeypatch`.

## Interview questions

### Q: How do you unit test code that calls an LLM?
Depend on an interface, inject a fake that returns scripted responses, and assert on what your code does with them: parsing, retries, error handling, prompt construction. Keep model-quality checks in a separate eval suite.

### Q: What is a fixture and how does it differ from setUp/tearDown?
A function that provides a resource by name via dependency injection, with scope control and teardown after `yield`. Tests declare what they need by parameter name; composition replaces inheritance.

### Q: parametrize vs a for-loop in a test?
Parametrize generates one reported test per case, so failures are isolated and named; a loop stops at the first failure and hides which input broke.

### Q: How do you test retries without waiting?
Inject or monkeypatch the sleep function, return failing responses first via a fake transport, then success, and assert call count and delays requested.

## Further reading

- pytest documentation: "How to use fixtures", "Parametrizing tests", "monkeypatch".
- pytest-asyncio docs (modes: strict vs auto).
- Related chapters: [Eval Fundamentals & Golden Sets](/chapters/eval-fundamentals-golden-sets), [Testing & Deploying FastAPI](/chapters/fastapi-testing-deploying).

## Hands-on practice

Test a small LLM-calling function end to end with no network.

### Setup

```bash
uv init pytest-lab && cd pytest-lab && uv add pydantic && uv add --dev pytest pytest-asyncio
```

Add `[tool.pytest.ini_options] asyncio_mode = "auto"` to `pyproject.toml`.

### Steps

1. Write `summarize(llm, text) -> Summary` (a Pydantic model) that calls `await llm.complete(prompt)`, parses JSON, and retries up to 2 times on invalid JSON.
2. Create a `FakeLLM` fixture with a scripted list of replies and a `calls` list.
3. Test: valid JSON first try; invalid then valid (2 calls); invalid three times raises your error.
4. Parametrize over five inputs including empty text and very long text (truncated prompt).
5. Use `monkeypatch` to replace `asyncio.sleep` with a recorder and assert backoff delays.
6. Run `uv run pytest -q` and then break the code on purpose to see a failure diff.

### Done when

- [ ] At least 8 tests pass with no network access (turn off Wi-Fi to prove it).
- [ ] The retry test asserts the number of LLM calls and the sleep delays.
- [ ] No test sleeps for real (suite under 1 second).
- [ ] You can explain why you asserted on structure rather than exact text.

### Stretch

- Add a `@pytest.mark.slow` real-model smoke test skipped unless an env var is set.
