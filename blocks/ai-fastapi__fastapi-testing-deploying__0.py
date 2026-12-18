# tests/test_chat.py
from fastapi.testclient import TestClient
from app.main import app
from app.deps import get_llm

class FakeLLM:
    async def complete(self, prompt: str) -> str:
        return "pong"

def test_chat_ok():
    app.dependency_overrides[get_llm] = lambda: FakeLLM()
    with TestClient(app) as client:          # `with` runs lifespan startup/shutdown
        r = client.post("/chat", json={"messages": [{"role": "user", "content": "ping"}]})
    app.dependency_overrides.clear()
    assert r.status_code == 200
    assert r.json()["answer"] == "pong"

def test_validation_error():
    with TestClient(app) as client:
        r = client.post("/chat", json={"messages": []})
    assert r.status_code == 422
