async def token_stream():
    for tok in ["Hel", "lo", "!"]:
        await asyncio.sleep(0.1)
        yield tok                          # async generator

async def consume():
    async for tok in token_stream():
        print(tok, end="", flush=True)
