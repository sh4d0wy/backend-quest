from dataclasses import dataclass

@dataclass
class Case:
    question: str
    gold_chunk_ids: set[str]
    must_contain: str          # phrase a correct answer includes

def diagnose(case: Case, retrieve, generate) -> str:
    cands = retrieve(case.question, k=50)
    ids = [c["id"] for c in cands]
    if not case.gold_chunk_ids & set(ids):
        return "RETRIEVAL: gold chunk not in top-50 (check ingestion, embeddings, filters)"
    if not case.gold_chunk_ids & set(ids[:5]):
        return "RANKING: gold in top-50 but not top-5 (rerank / fusion)"
    answer = generate(case.question, cands[:5])
    if case.must_contain.lower() not in answer.lower():
        return "GENERATION: gold chunk was provided but answer is wrong (prompt, context size, model)"
    return "OK"
