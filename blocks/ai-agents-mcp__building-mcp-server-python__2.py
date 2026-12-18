from mcp.server.mcpserver import Context

@mcp.tool()
async def reindex(path: str, ctx: Context) -> str:
    """Rebuild the search index for a directory."""
    files = ["a.md", "b.md", "c.md"]          # stand-in for a real directory walk
    for i, f in enumerate(files, start=1):
        await ctx.report_progress(i, len(files), f"indexing {f}")
    return f"indexed {len(files)} files (request {ctx.request_id})"
