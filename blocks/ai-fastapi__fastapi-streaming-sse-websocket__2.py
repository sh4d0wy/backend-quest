import json
from fastapi.responses import StreamingResponse

async def sse_gen(text: str):
    async for token in llm_tokens(text):
        yield f"data: {json.dumps({'delta': token})}\n\n"     # event ends with a blank line
    yield "data: [DONE]\n\n"

@app.post("/chat")
async def chat(prompt: Prompt):
    return StreamingResponse(sse_gen(prompt.text), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
