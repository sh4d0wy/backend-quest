from typing import Literal
from pydantic import BaseModel

class Triage(BaseModel):
    verdict: Literal["true_positive", "false_positive", "needs_human"]
    reason: str
    fix: str | None = None

async def triage(client, alert, code_context: str) -> Triage:
    return await client.parse(f"""You triage a security scanner alert.
Alert: {alert.rule} at {alert.path}:{alert.line}: {alert.message}
Code:
{code_context}
Decide if attacker-controlled input can reach this sink, or if the value is a test
fixture/placeholder. Quote the lines that justify the verdict. If unsure, needs_human.""",
        Triage)
