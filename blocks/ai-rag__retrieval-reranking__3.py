def recall_at_k(results: list[list[str]], gold: list[set[str]], k: int) -> float:
    hits = sum(1 for r, g in zip(results, gold) if g & set(r[:k]))
    return hits / len(gold)

def mrr(results: list[list[str]], gold: list[set[str]]) -> float:
    total = 0.0
    for r, g in zip(results, gold):
        for rank, doc_id in enumerate(r, start=1):
            if doc_id in g:
                total += 1 / rank
                break
    return total / len(gold)
