SYSTEM = """You answer questions using ONLY the numbered sources below.
Rules:
- Cite sources like [1] after each claim.
- If the sources do not contain the answer, reply exactly: "I don't have enough information to answer that."
- Do not use outside knowledge. Do not guess."""

def build_prompt(question: str, sources: list[str]) -> list[dict]:
    numbered = "\n\n".join(f"[{i+1}] {s}" for i, s in enumerate(sources))
    return [{"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"Sources:\n{numbered}\n\nQuestion: {question}"}]
