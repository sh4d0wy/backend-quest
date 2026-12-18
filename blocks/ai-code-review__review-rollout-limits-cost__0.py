import asyncio

async def review_large(files, review_chunk, *, max_tokens=12_000, concurrency=4, max_files=40):
    ranked = sorted(files, key=lambda f: f.risk, reverse=True)[:max_files]
    skipped = [f.path for f in files if f not in ranked]
    chunks, cur, used = [], [], 0
    for f in ranked:
        if cur and used + f.tokens > max_tokens:
            chunks.append(cur); cur, used = [], 0
        cur.append(f); used += f.tokens
    if cur:
        chunks.append(cur)
    sem = asyncio.Semaphore(concurrency)

    async def run(c):
        async with sem:
            return await review_chunk(c)

    results = await asyncio.gather(*(run(c) for c in chunks))
    return [x for r in results for x in r], skipped
