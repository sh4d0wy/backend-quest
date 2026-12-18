import asyncio

RETRYABLE = {429, 500, 502, 503, 504, 529}

class ProviderError(Exception):
    def __init__(self, status: int): self.status = status

async def call_with_fallback(chain, prompt, per_call_timeout=20):
    last = None
    for provider in chain:                       # ordered by preference
        try:
            return await asyncio.wait_for(provider(prompt), per_call_timeout)
        except asyncio.TimeoutError as e:
            last = e                             # slow counts as failed
        except ProviderError as e:
            if e.status not in RETRYABLE:
                raise                            # our own bad request: do not hide it
            last = e
    raise RuntimeError("all providers failed") from last
