@app.post("/ask")
async def ask(q: str):
    # retrieval and moderation are independent: run them concurrently
    docs, verdict = await asyncio.gather(retrieve(q), moderate(q))
    if verdict.flagged:
        return {"answer": "I can't help with that."}
    return {"answer": await generate(q, docs)}
