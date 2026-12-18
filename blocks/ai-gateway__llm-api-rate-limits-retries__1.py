import asyncio, random, time
import httpx

RETRYABLE_STATUS = {408, 409, 429, 500, 502, 503, 504, 529}

async def post_with_retry(client: httpx.AsyncClient, url, *, json, headers,
                          max_attempts=5, deadline_s=60.0):
    start = time.monotonic()
    for attempt in range(max_attempts):
        try:
            r = await client.post(url, json=json, headers=headers, timeout=30)
            if r.status_code not in RETRYABLE_STATUS:
                r.raise_for_status()          # 4xx like 400/401 raise immediately
                return r.json()
            retry_after = float(r.headers.get("retry-after", 0) or 0)
        except (httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError):
            retry_after = 0.0
        delay = max(retry_after, random.uniform(0, min(30, 0.5 * 2 ** attempt)))
        if attempt == max_attempts - 1 or time.monotonic() - start + delay > deadline_s:
            break
        await asyncio.sleep(delay)
    raise RuntimeError("LLM call failed after retries")
