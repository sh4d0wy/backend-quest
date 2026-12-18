# Redis-style atomic spend counter, one key per tenant per budget period
async def charge(redis, tenant: str, period: str, usd: float, budget: float) -> bool:
    key = f"spend:{tenant}:{period}"
    total = float(await redis.incrbyfloat(key, usd))
    await redis.expire(key, 40 * 24 * 3600)
    return total <= budget          # False means the tenant just crossed the budget
