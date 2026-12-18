import json, httpx

async def stream_chat(client: httpx.AsyncClient, payload: dict):
    async with client.stream("POST", "/v1/chat", json={**payload, "stream": True}) as r:
        r.raise_for_status()                      # check status before reading the body
        async for line in r.aiter_lines():
            if not line or line.startswith(":"):  # blank separator or keep-alive comment
                continue
            if line.startswith("data:"):
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    return
                yield json.loads(data)
