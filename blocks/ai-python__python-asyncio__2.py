sem = asyncio.Semaphore(8)                # at most 8 in-flight provider calls

async def guarded(prompt: str) -> str:
    async with sem:
        async with asyncio.timeout(30):   # 3.11+: raises TimeoutError, cancels the body
            return await fake_llm(prompt)
