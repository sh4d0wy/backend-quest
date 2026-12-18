from fastapi import Request
import httpx

def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http            # created once in lifespan

class LLM:
    def __init__(self, http: httpx.AsyncClient):
        self.http = http
    async def complete(self, prompt: str) -> str: ...

def get_llm(http: Annotated[httpx.AsyncClient, Depends(get_http)]) -> LLM:
    return LLM(http)

@app.post("/summarize")
async def summarize(text: str, llm: Annotated[LLM, Depends(get_llm)]):
    return {"summary": await llm.complete(f"Summarize: {text}")}
