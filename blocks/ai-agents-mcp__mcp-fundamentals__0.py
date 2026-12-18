import anyio
from mcp import Client

async def main() -> None:
    async with Client("http://localhost:8000/mcp") as client:       # Streamable HTTP URL
        print(client.server_capabilities.model_dump(exclude_none=True))
        result = await client.call_tool("add", {"a": 1, "b": 2})
        print(result.structured_content)                             # {'result': 3}

anyio.run(main)
