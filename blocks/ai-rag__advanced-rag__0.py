def multi_hop(llm, retrieve, question: str, max_steps: int = 4) -> str:
    notes: list[str] = []
    query = question
    for _ in range(max_steps):
        docs = retrieve(query, k=4)
        notes.append("\n".join(d["text"] for d in docs))
        decision = llm(
            f"Question: {question}\nNotes so far:\n" + "\n---\n".join(notes) +
            "\nIf the notes suffice, reply 'ANSWER: <answer>'. "
            "Otherwise reply 'SEARCH: <next query>'."
        ).strip()
        if decision.startswith("ANSWER:"):
            return decision.removeprefix("ANSWER:").strip()
        query = decision.removeprefix("SEARCH:").strip()
    return "I could not find enough evidence within the step budget."
