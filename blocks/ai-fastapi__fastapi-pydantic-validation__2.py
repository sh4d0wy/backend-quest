from pydantic import field_validator, model_validator

class IngestRequest(BaseModel):
    url: str | None = None
    text: str | None = None

    @model_validator(mode="after")
    def exactly_one(self):
        if (self.url is None) == (self.text is None):
            raise ValueError("provide exactly one of url or text")
        return self
