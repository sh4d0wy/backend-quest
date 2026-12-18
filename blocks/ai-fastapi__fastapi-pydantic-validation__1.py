class UserCreate(BaseModel):
    email: str
    password: str

class UserOut(BaseModel):
    id: int
    email: str                  # no password field: it cannot be returned

@app.post("/users", response_model=UserOut, status_code=201)
async def create_user(u: UserCreate) -> UserOut:
    row = await save_user(u)    # row may contain password_hash; the response_model drops it
    return row
