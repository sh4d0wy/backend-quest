import time, asyncio, httpx
from fastapi import FastAPI

app = FastAPI()

@app.get("/bad")
async def bad():
    time.sleep(2)                 # blocks the loop: every other request waits 2 s
    return "done"

@app.get("/ok-async")
async def ok_async():
    await asyncio.sleep(2)        # yields; other requests proceed
    return "done"

@app.get("/ok-sync")
def ok_sync():
    time.sleep(2)                 # runs in a worker thread; loop stays free (limited by pool size)
    return "done"
