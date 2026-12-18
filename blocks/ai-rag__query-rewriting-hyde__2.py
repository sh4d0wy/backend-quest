from pydantic import BaseModel, Field
from typing import Literal

class Plan(BaseModel):
    query: str = Field(description="standalone search query")
    index: Literal["docs", "tickets", "code"]
    platform: Literal["ios", "android", "web"] | None = None
