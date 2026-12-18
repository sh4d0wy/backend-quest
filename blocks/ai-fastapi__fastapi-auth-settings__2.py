import jwt                                    # PyJWT: uv add pyjwt
from fastapi.security import OAuth2PasswordBearer

oauth2 = OAuth2PasswordBearer(tokenUrl="token")

async def current_user(token: Annotated[str, Depends(oauth2)],
                       s: Annotated[Settings, Depends(get_settings)]) -> User:
    try:
        claims = jwt.decode(token, s.jwt_public_key, algorithms=["RS256"], audience="my-api")
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid token",
                            headers={"WWW-Authenticate": "Bearer"})
    return User(id=claims["sub"], roles=claims.get("roles", []))
