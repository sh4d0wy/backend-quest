import asyncio

def cpu_or_blocking(x):                    # e.g. a sync SDK call, PDF parsing
    ...

async def handler(x):
    return await asyncio.to_thread(cpu_or_blocking, x)   # runs in a thread pool
