# test_server.py  (uv add --dev pytest anyio)
import pytest
from mcp import Client
from server import mcp

@pytest.mark.anyio
async def test_add_and_search() -> None:
    async with Client(mcp) as client:
        added = await client.call_tool("add_note", {"text": "Pay rent"})
        assert added.structured_content == {"result": 3}
        found = await client.call_tool("search_notes", {"query": "rent"})
        assert "Pay rent" in str(found.content)
