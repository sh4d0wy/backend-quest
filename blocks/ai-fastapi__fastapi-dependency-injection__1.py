from collections.abc import AsyncIterator

async def get_session() -> AsyncIterator[Session]:
    async with SessionLocal() as session:
        yield session            # injected into the handler
    # leaving the block closes the session after the response is sent
