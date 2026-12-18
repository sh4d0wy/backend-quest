def rrf(rankings: list[list[str]], k: int = 60) -> list[str]:
    """rankings: one ordered list of doc ids per retriever, best first."""
    score: dict[str, float] = {}
    for ranking in rankings:
        for rank, doc_id in enumerate(ranking, start=1):
            score[doc_id] = score.get(doc_id, 0.0) + 1.0 / (k + rank)
    return sorted(score, key=score.get, reverse=True)

assert rrf([["a", "b", "c"], ["b", "a", "d"]])[:2] == ["a", "b"]
