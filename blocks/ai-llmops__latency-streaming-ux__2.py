import time

async def timed_stream(stream):
    t0 = time.perf_counter(); ttft = None; n = 0
    async for chunk in stream:
        if ttft is None:
            ttft = time.perf_counter() - t0
        n += 1
        yield chunk
    total = time.perf_counter() - t0
    log.info("llm_latency", ttft=ttft, total=total, chunks=n)   # also export as histograms
