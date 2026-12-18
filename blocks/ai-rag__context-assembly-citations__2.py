from pydantic import BaseModel

class Claim(BaseModel):
    text: str
    source_ids: list[str]          # e.g. ["S1", "S3"]
    quote: str | None = None       # short verbatim span supporting the claim

class Answer(BaseModel):
    claims: list[Claim]
    answerable: bool

def verify(answer: Answer, sources: dict[str, dict]) -> list[str]:
    problems = []
    for claim in answer.claims:
        if not claim.source_ids:
            problems.append(f"uncited claim: {claim.text[:50]}")
        for sid in claim.source_ids:
            if sid not in sources:
                problems.append(f"unknown source {sid}")
            elif claim.quote and claim.quote.lower() not in sources[sid]["text"].lower():
                problems.append(f"quote not found in {sid}")
    return problems
