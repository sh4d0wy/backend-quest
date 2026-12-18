# pip install rank-bm25 sentence-transformers numpy
import re
import numpy as np
from rank_bm25 import BM25Okapi
from sentence_transformers import SentenceTransformer

docs = [
    {"id": 0, "tenant": "acme", "text": "Refund policy: money back within 30 days."},
    {"id": 1, "tenant": "acme", "text": "Error E1042 means the payment gateway timed out."},
    {"id": 2, "tenant": "globex", "text": "Shipping takes 3 to 5 business days."},
]
tok = lambda s: re.findall(r"\w+", s.lower())
bm25 = BM25Okapi([tok(d["text"]) for d in docs])
model = SentenceTransformer("all-MiniLM-L6-v2")
D = model.encode([d["text"] for d in docs], normalize_embeddings=True)

def rrf(rank_lists: list[list[int]], k: int = 60) -> list[int]:
    scores: dict[int, float] = {}
    for ranks in rank_lists:
        for pos, doc_id in enumerate(ranks):          # pos 0 = best
            scores[doc_id] = scores.get(doc_id, 0.0) + 1.0 / (k + pos + 1)
    return sorted(scores, key=scores.get, reverse=True)

def hybrid(query: str, tenant: str, k: int = 3) -> list[dict]:
    allowed = [d["id"] for d in docs if d["tenant"] == tenant]         # PRE-filter
    sparse = bm25.get_scores(tok(query))
    dense = D @ model.encode([query], normalize_embeddings=True)[0]
    by_bm25 = sorted(allowed, key=lambda i: -sparse[i])
    by_dense = sorted(allowed, key=lambda i: -dense[i])
    return [docs[i] for i in rrf([by_bm25, by_dense])[:k]]

print(hybrid("E1042 error", "acme"))
