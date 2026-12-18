def verify_quote(answer_quote: str, sources: list[str]) -> bool:
    norm = lambda s: " ".join(s.lower().split())
    return any(norm(answer_quote) in norm(src) for src in sources)
