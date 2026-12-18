from fastapi import FastAPI, BackgroundTasks

app = FastAPI()

def log_usage(tenant: str, tokens: int) -> None:
    ...   # write to DB / metrics

@app.post("/ask")
async def ask(q: str, bg: BackgroundTasks):
    answer, tokens = await answer_question(q)
    bg.add_task(log_usage, "acme", tokens)       # runs after the response is delivered
    return {"answer": answer}
