from typing import Annotated
from fastapi import FastAPI, Query, Path, Header

app = FastAPI()

@app.get("/documents/{doc_id}")
async def get_doc(
    doc_id: Annotated[int, Path(ge=1)],                        # path parameter
    limit: Annotated[int, Query(le=100)] = 10,                 # query: /documents/3?limit=20
    x_request_id: Annotated[str | None, Header()] = None,      # header X-Request-Id
):
    return {"id": doc_id, "limit": limit, "request_id": x_request_id}
