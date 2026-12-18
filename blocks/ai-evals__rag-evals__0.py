def recall_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    return len(set(retrieved[:k]) & relevant) / len(relevant) if relevant else 0.0

def precision_at_k(retrieved: list[str], relevant: set[str], k: int) -> float:
    top = retrieved[:k]
    return sum(x in relevant for x in top) / len(top) if top else 0.0

def reciprocal_rank(retrieved: list[str], relevant: set[str]) -> float:
    for i, doc_id in enumerate(retrieved, start=1):
        if doc_id in relevant:
            return 1.0 / i
    return 0.0

# cases: [{"retrieved": [...ids...], "relevant": {...ids...}}]
def evaluate_retrieval(cases, k=5):
    n = len(cases)
    return {
        f"recall@{k}": sum(recall_at_k(c["retrieved"], c["relevant"], k) for c in cases) / n,
        f"precision@{k}": sum(precision_at_k(c["retrieved"], c["relevant"], k) for c in cases) / n,
        "mrr": sum(reciprocal_rank(c["retrieved"], c["relevant"]) for c in cases) / n,
    }
