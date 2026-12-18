import asyncio

async def prepare(q: str):
    docs, intent = await asyncio.gather(retrieve(q), classify_intent(q))  # independent: run together
    return docs, intent
