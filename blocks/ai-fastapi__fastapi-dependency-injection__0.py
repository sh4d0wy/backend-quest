from typing import Annotated
from fastapi import FastAPI, Depends, Query

app = FastAPI()

def pagination(skip: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(le=100)] = 20):
    return {"skip": skip, "limit": limit}

Page = Annotated[dict, Depends(pagination)]       # reusable alias

@app.get("/items")
async def items(page: Page):
    return page
