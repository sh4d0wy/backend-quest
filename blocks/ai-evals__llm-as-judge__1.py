def pairwise(call_llm, question, a, b) -> str:
    def ask(x, y):  # returns "first" | "second" | "tie"
        p = (f"Question: {question}\n\nAnswer 1:\n{x}\n\nAnswer 2:\n{y}\n\n"
             "Which answer is more correct and helpful? Reply with exactly one word: first, second, or tie.")
        return call_llm(p, temperature=0).strip().lower()
    r1, r2 = ask(a, b), ask(b, a)
    if r1 == "first" and r2 == "second": return "A"
    if r1 == "second" and r2 == "first": return "B"
    return "tie"                          # inconsistent or tie: treat as no preference
