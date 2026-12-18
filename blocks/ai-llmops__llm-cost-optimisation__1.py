import hashlib, json
import redis.asyncio as redis

r = redis.Redis()

def key(model: str, messages: list[dict], params: dict, tenant: str) -> str:
    blob = json.dumps({"m": model, "msgs": messages, "p": params, "t": tenant}, sort_keys=True)
    return "llm:" + hashlib.sha256(blob.encode()).hexdigest()

async def cached_chat(call, model, messages, params, tenant, ttl=3600):
    if params.get("temperature", 1) > 0.2:      # only cache near-deterministic calls
        return await call(model, messages, params)
    k = key(model, messages, params, tenant)    # tenant in key: never share across tenants
    if (hit := await r.get(k)):
        return json.loads(hit)
    out = await call(model, messages, params)
    await r.set(k, json.dumps(out), ex=ttl)
    return out
