from pydantic import BaseModel, Field, field_validator, ValidationError

class Review(BaseModel):
    file: str
    line: int = Field(ge=1)
    severity: Literal["info", "warning", "error"]
    message: str = Field(min_length=5, max_length=500)

    @field_validator("file")
    @classmethod
    def no_traversal(cls, v: str) -> str:
        if ".." in v:
            raise ValueError("path traversal")
        return v

raw = '{"file": "a.py", "line": "12", "severity": "error", "message": "SQL built by string concat"}'
r = Review.model_validate_json(raw)     # parses AND validates; "12" is coerced to 12 (lax mode)
print(r.model_dump())                   # dict
print(r.model_dump_json())              # JSON string
print(Review.model_json_schema())       # JSON Schema: this is what you send to an LLM for structured output

try:
    Review.model_validate({"file": "a.py", "line": 0, "severity": "boom", "message": "x"})
except ValidationError as e:
    print(e.errors())                   # list of {loc, msg, type, ...}
