# server.py
from mcp.server import MCPServer

mcp = MCPServer("Notes")

NOTES: dict[int, str] = {1: "Buy milk", 2: "Review PR 42"}

@mcp.tool()
def search_notes(query: str, limit: int = 5) -> list[str]:
    """Find notes whose text contains `query` (case-insensitive). Returns at most `limit` notes."""
    q = query.lower()
    return [t for t in NOTES.values() if q in t.lower()][:limit]

@mcp.tool()
def add_note(text: str) -> int:
    """Create a note and return its numeric id."""
    new_id = max(NOTES, default=0) + 1
    NOTES[new_id] = text
    return new_id

@mcp.resource("notes://{note_id}")
def get_note(note_id: int) -> str:
    """Full text of one note, addressed by id."""
    return NOTES[note_id]

@mcp.prompt()
def summarize_notes() -> str:
    """Ask the model to summarize all notes."""
    return "Summarize these notes in three bullets:\n" + "\n".join(NOTES.values())
