def hyde_search(llm, embed, search, question: str, k: int = 20):
    fake = llm(f"Write a short passage that answers this question as documentation would:\n{question}")
    return search(embed([fake])[0], k)
