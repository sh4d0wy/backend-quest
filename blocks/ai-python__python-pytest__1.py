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
