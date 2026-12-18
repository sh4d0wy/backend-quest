import httpx

timeout = httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0)
limits = httpx.Limits(max_connections=100, max_keepalive_connections=20)

async with httpx.AsyncClient(base_url="https://api.example.com", timeout=timeout, limits=limits,
                             headers={"Authorization": "Bearer ..."}) as client:
    r = await client.post("/v1/chat", json={"model": "m", "messages": [{"role": "user", "content": "hi"}]})
    r.raise_for_status()           # raises httpx.HTTPStatusError on 4xx/5xx
    data = r.json()
