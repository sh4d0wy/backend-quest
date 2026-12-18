from fastapi import HTTPException, status
from pydantic import BaseModel

class Doc(BaseModel):
    id: int
    title: str

DOCS = {1: Doc(id=1, title="intro")}

@app.get("/docs-api/{doc_id}", response_model=Doc)
async def read_doc(doc_id: int):
    if doc_id not in DOCS:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="doc not found")
    return DOCS[doc_id]

@app.post("/docs-api", status_code=201)
async def create_doc(doc: Doc) -> Doc:
    DOCS[doc.id] = doc
    return doc
