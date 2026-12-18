from fastapi.testclient import TestClient

class FakeLLM:
    async def complete(self, prompt: str) -> str:
        return "fake summary"

app.dependency_overrides[get_llm] = lambda: FakeLLM()
client = TestClient(app)
assert client.post("/summarize", params={"text": "x"}).json() == {"summary": "fake summary"}
app.dependency_overrides.clear()
