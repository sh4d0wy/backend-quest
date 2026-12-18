from typing import Literal
from pydantic import BaseModel, Field

class Finding(BaseModel):
    path: str
    line: int = Field(ge=1)                      # new-file line number
    severity: Literal["critical", "major", "minor", "nit"]
    category: Literal["bug", "security", "perf", "test", "style", "design"]
    message: str = Field(max_length=600)
    suggestion: str | None = None                 # replacement code, if confident
    confidence: float = Field(ge=0, le=1)

class Review(BaseModel):
    summary: str
    findings: list[Finding]
