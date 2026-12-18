import asyncio
from pydantic import BaseModel
from typing import Literal

class Verdict(BaseModel):
    verdict: Literal["real", "not_real", "unsure"]
    reason: str
    evidence: list[str]        # file:line quotes that support the verdict

async def verify(client, finding, context: str) -> Verdict:
    prompt = f"""A reviewer claims this issue exists. Try to REFUTE it using the code.
Claim: {finding.message} at {finding.path}:{finding.line}
Code context:
{context}
If the claim is contradicted by the code (for example, the value is validated by a
caller), answer not_real and quote the evidence. Answer real only if you can describe
the exact input that triggers the failure."""
    return await client.parse(prompt, Verdict)   # your structured-output wrapper

async def filter_findings(client, findings, ctx_for):
    verdicts = await asyncio.gather(*(verify(client, f, ctx_for(f)) for f in findings))
    return [f for f, v in zip(findings, verdicts) if v.verdict == "real"]
