from typing import Annotated
from pydantic import Field

@mcp.tool(
    title="Search the catalog",
    # annotations=ToolAnnotations(read_only_hint=True, open_world_hint=False),  # import from the SDK's types module
)
def search_catalog(query: str, limit: Annotated[int, Field(ge=1, le=50)] = 5) -> list[str]:
    """Search books by title or author."""
    return []
