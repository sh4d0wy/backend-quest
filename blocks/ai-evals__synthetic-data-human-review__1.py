from collections import Counter

def cohens_kappa(a: list[str], b: list[str]) -> float:
    n = len(a)
    po = sum(x == y for x, y in zip(a, b)) / n                     # observed agreement
    ca, cb = Counter(a), Counter(b)
    pe = sum((ca[k] / n) * (cb[k] / n) for k in set(a) | set(b))   # chance agreement
    return (po - pe) / (1 - pe) if pe < 1 else 1.0
