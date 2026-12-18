from pydantic import BaseModel, Field, ValidationError

class Ticket(BaseModel):
    category: str = Field(pattern="^(billing|bug|account|other)$")
    urgency: int = Field(ge=1, le=5)
    summary: str = Field(max_length=200)

def classify_ticket(call_llm, text: str, max_attempts: int = 3) -> Ticket:
    prompt = f"Return JSON with keys category, urgency, summary for this ticket:\n{text}"
    for _ in range(max_attempts):
        raw = call_llm(prompt)
        try:
            return Ticket.model_validate_json(raw)
        except ValidationError as e:
            prompt += f"\n\nYour previous reply was invalid: {e.errors(include_url=False)}\nReturn only valid JSON."
    raise ValueError("model failed to produce valid output; use fallback path")
