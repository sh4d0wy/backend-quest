class NoteUpdate(BaseModel):
    title: str | None = None
    body: str | None = None

@app.patch("/notes/{id}")
async def patch(id: int, upd: NoteUpdate):
    changes = upd.model_dump(exclude_unset=True)    # only fields the client actually sent
    ...
