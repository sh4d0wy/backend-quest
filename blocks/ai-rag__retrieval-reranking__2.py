import numpy as np

def mmr(q: np.ndarray, docs: np.ndarray, k: int = 5, lam: float = 0.7) -> list[int]:
    """Vectors must be L2-normalised. lam=1 is pure relevance, lam=0 pure diversity."""
    sims_q = docs @ q
    chosen: list[int] = []
    candidates = list(range(len(docs)))
    while candidates and len(chosen) < k:
        def score(i: int) -> float:
            redundancy = max((docs[i] @ docs[j] for j in chosen), default=0.0)
            return lam * sims_q[i] - (1 - lam) * redundancy
        best = max(candidates, key=score)
        chosen.append(best)
        candidates.remove(best)
    return chosen
