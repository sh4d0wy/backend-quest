MODELS = {"easy": "claude-haiku-5-5", "normal": "claude-sonnet-5-5", "hard": "claude-opus-5-5"}

def pick_model(task: str, input_tokens: int, needs_reasoning: bool) -> str:
    if needs_reasoning:
        return MODELS["hard"]
    if task in {"classify", "extract", "route"} and input_tokens < 20_000:
        return MODELS["easy"]
    return MODELS["normal"]
