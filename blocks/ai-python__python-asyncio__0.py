import asyncio, time

async def fake_llm(prompt: str) -> str:
    await asyncio.sleep(1)               # stands in for a network call
    return f"answer to {prompt}"

async def main():
    t = time.perf_counter()
    answers = await asyncio.gather(*(fake_llm(p) for p in ["a", "b", "c"]))
    print(answers, round(time.perf_counter() - t, 1))   # ~1.0s, not 3.0s

asyncio.run(main())
