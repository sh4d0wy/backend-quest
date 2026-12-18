import time
@app.middleware("http")
async def add_timing(request, call_next):
    t = time.perf_counter()
    response = await call_next(request)
    response.headers["X-Process-Time"] = f"{time.perf_counter() - t:.4f}"
    return response
