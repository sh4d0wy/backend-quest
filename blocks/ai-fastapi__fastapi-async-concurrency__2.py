LLM_SLOTS = asyncio.Semaphore(20)          # per process

async def call_llm(prompt):
    async with LLM_SLOTS:
        return await client.post(...)
