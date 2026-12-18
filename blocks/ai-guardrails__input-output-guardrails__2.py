import asyncio

async def run_input_guards(text: str, guards) -> list[str]:
    """Run independent guards concurrently; return the names that failed."""
    results = await asyncio.gather(*(g(text) for g in guards), return_exceptions=True)
    failed = []
    for g, r in zip(guards, results):
        if isinstance(r, Exception):
            failed.append(g.__name__)        # fail closed for safety-critical guards
        elif r is False:
            failed.append(g.__name__)
    return failed
