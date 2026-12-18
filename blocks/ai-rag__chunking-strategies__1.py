def with_context(doc_title: str, headings: list[str], text: str) -> str:
    return f"{doc_title} > {' > '.join(headings)}\n{text}"
