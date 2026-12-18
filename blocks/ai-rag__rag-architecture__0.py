from dataclasses import dataclass

@dataclass
class Chunk:
    id: str
    text: str
    source: str

def embed(texts: list[str]) -> list[list[float]]:
    """Call your embedding provider; returns one vector per text."""
    raise NotImplementedError

def search(query_vec: list[float], k: int) -> list[Chunk]:
    """Nearest-neighbour lookup in your vector store."""
    raise NotImplementedError

def llm(system: str, user: str) -> str:
    """Call your chat model."""
    raise NotImplementedError

SYSTEM = (
    "Answer using ONLY the context. Cite sources as [id]. "
    "If the context does not contain the answer, say you don't know."
)

def answer(question: str, k: int = 5) -> str:
    qvec = embed([question])[0]
    chunks = search(qvec, k)
    context = "\n\n".join(f"[{c.id}] ({c.source})\n{c.text}" for c in chunks)
    return llm(SYSTEM, f"Context:\n{context}\n\nQuestion: {question}")
