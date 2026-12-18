from contextlib import asynccontextmanager
import httpx
from fastapi import FastAPI, Request

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient(timeout=30)    # startup
    yield
    await app.state.http.aclose()                     # shutdown

app = FastAPI(lifespan=lifespan)

@app.get("/ping-upstream")
async def ping(request: Request):
    r = await request.app.state.http.get("https://example.com")
    return {"status": r.status_code}
