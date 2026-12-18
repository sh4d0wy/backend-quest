from dataclasses import dataclass, field

@dataclass
class Memory:
    facts: list[tuple[str, list[float]]] = field(default_factory=list)   # (text, embedding)

    def remember(self, text: str, embed) -> None:
        self.facts.append((text, embed([text])[0]))

    def recall(self, query: str, embed, k: int = 3) -> list[str]:
        q = embed([query])[0]
        scored = sorted(self.facts, key=lambda f: -sum(a * b for a, b in zip(q, f[1])))
        return [t for t, _ in scored[:k]]

def compact(messages: list[dict], summarize, keep_last: int = 6) -> list[dict]:
    """Replace old turns with one summary message; keep the recent turns verbatim."""
    if len(messages) <= keep_last + 1:
        return messages
    old, recent = messages[:-keep_last], messages[-keep_last:]
    summary = summarize(old)
    return [{"role": "user", "content": f"Summary of earlier conversation:\n{summary}"}] + recent
