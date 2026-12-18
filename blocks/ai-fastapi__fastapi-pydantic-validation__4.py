class SearchArgs(BaseModel):
    query: str = Field(description="Natural language search query")
    top_k: int = Field(5, ge=1, le=20)

schema = SearchArgs.model_json_schema()   # goes into a tool definition; model output re-validated with SearchArgs.model_validate
