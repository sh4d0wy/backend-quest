import hashlib
from dataclasses import dataclass

@dataclass
class DocState:
    doc_id: str
    content_hash: str
    chunk_ids: list[str]

def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()

def ingest(doc_id: str, text: str, acl: list[str], store, state: dict[str, DocState],
           chunker, embed, version: str = "chunker-v3+emb-v1") -> None:
    h = sha(version + text)                      # version change forces re-index
    if doc_id in state and state[doc_id].content_hash == h:
        return                                   # unchanged: no embedding cost
    chunks = chunker(text)
    vectors = embed(chunks)                      # batch these calls in real code
    ids = [f"{doc_id}:{i}" for i in range(len(chunks))]
    store.upsert(ids=ids, vectors=vectors, payloads=[
        {"doc_id": doc_id, "text": c, "acl": acl, "version": version} for c in chunks
    ])
    stale = set(state.get(doc_id, DocState(doc_id, "", [])).chunk_ids) - set(ids)
    if stale:
        store.delete(ids=list(stale))            # doc got shorter: remove orphan chunks
    state[doc_id] = DocState(doc_id, h, ids)

def remove(doc_id: str, store, state: dict[str, DocState]) -> None:
    if doc_id in state:
        store.delete(ids=state.pop(doc_id).chunk_ids)
