from typing import Annotated, Literal
from fastapi import FastAPI, Body
from pydantic import BaseModel, Field, ConfigDict

app = FastAPI()

class Message(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1, max_length=20_000)

class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")        # unknown keys -> 422
    model: Literal["fast", "smart"] = "fast"         # alias to your own routing, not raw provider names
    messages: list[Message] = Field(min_length=1, max_length=100)
    temperature: float = Field(0.2, ge=0, le=2)
    max_tokens: int = Field(512, ge=1, le=4096)
    stream: bool = False

class ChatResponse(BaseModel):
    answer: str
    input_tokens: int
    output_tokens: int

@app.post("/chat", response_model=ChatResponse)
async def chat(req: ChatRequest):
    ...
