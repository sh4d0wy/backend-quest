async def proxy(client, payload):
    parts = []
    async for chunk in stream_chat(client, payload):
        delta = chunk["delta"]
        parts.append(delta)
        yield delta                       # forward to your own client immediately
    full = "".join(parts)                 # log or cache the full answer afterwards
