from typing import Literal
import anthropic
from pydantic import BaseModel, Field

class Ticket(BaseModel):
    category: Literal["billing", "bug", "feature_request", "other"]
    priority: int = Field(ge=1, le=5, description="1 = urgent")
    summary: str
    needs_human: bool

client = anthropic.Anthropic()

resp = client.messages.parse(
    model="claude-sonnet-5-5",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Extract from: 'Charged twice, please fix ASAP!!'"}],
    output_format=Ticket,
)
ticket: Ticket = resp.parsed_output     # a validated Ticket instance
print(ticket.category, ticket.priority)
