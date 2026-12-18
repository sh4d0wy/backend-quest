async def fan_out(prompts: list[str]) -> list[str]:
    async with asyncio.TaskGroup() as tg:
        tasks = [tg.create_task(fake_llm(p)) for p in prompts]
    return [t.result() for t in tasks]
