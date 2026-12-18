# app/routers/chat.py
from fastapi import APIRouter
router = APIRouter(prefix="/chat", tags=["chat"])

@router.post("/")
async def chat(): ...

# app/main.py
from fastapi import FastAPI
from app.routers import chat
app = FastAPI()
app.include_router(chat.router, prefix="/v1")
