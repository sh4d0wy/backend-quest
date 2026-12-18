import asyncio

class TokenBucket:
    """Client-side TPM limiter: wait until enough token budget has refilled."""
    def __init__(self, tokens_per_minute: int):
        self.rate = tokens_per_minute / 60.0
        self.capacity = tokens_per_minute
        self.tokens = float(tokens_per_minute)
        self.updated = asyncio.get_running_loop().time()
        self.lock = asyncio.Lock()

    async def acquire(self, cost: int):
        cost = min(cost, self.capacity)
        while True:
            async with self.lock:
                now = asyncio.get_running_loop().time()
                self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
                self.updated = now
                if self.tokens >= cost:
                    self.tokens -= cost
                    return
                wait = (cost - self.tokens) / self.rate
            await asyncio.sleep(wait)
