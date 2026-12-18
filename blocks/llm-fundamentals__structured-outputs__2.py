from pydantic import ValidationError

def extract(text: str, tries: int = 3) -> Ticket:
    feedback = ""
    for _ in range(tries):
        raw = call_model(text + feedback)           # your LLM call returning a str
        try:
            return Ticket.model_validate_json(raw)
        except ValidationError as e:
            feedback = f"\nYour previous JSON was invalid: {e.errors()[:3]}. Return only corrected JSON."
    raise ValueError("model could not produce valid output")
