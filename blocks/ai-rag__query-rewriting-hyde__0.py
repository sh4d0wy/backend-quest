CONDENSE = """Rewrite the user's last message as a standalone search query.
Resolve pronouns and references using the conversation. Output only the query.

Conversation:
{history}

Last message: {message}"""

def condense(llm, history: list[tuple[str, str]], message: str) -> str:
    if not history:
        return message
    hist = "\n".join(f"{role}: {text}" for role, text in history[-6:])
    return llm(CONDENSE.format(history=hist, message=message)).strip()
