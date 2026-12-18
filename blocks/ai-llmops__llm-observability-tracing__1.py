from langfuse import get_client, observe, propagate_attributes

langfuse = get_client()

@observe()                                   # creates a span, nests automatically
def retrieve(query: str) -> list[str]:
    return vector_search(query, k=5)

@observe(as_type="generation")               # marks an LLM call
def answer(query: str, docs: list[str]) -> str:
    return call_llm(query, docs)

@observe()
def handle(query: str, user_id: str, session_id: str) -> str:
    with propagate_attributes(user_id=user_id, session_id=session_id,
                              tags=["docs-chat"], version="prompt-v7"):
        return answer(query, retrieve(query))

# Short-lived scripts and workers: flush before exit.
langfuse.flush()
