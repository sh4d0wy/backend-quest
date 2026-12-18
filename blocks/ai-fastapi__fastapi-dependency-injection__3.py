from fastapi import Header, HTTPException, status

async def require_api_key(x_api_key: Annotated[str | None, Header()] = None) -> str:
    if x_api_key is None or not is_valid(x_api_key):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid API key")
    return x_api_key

# apply to a whole router so no route can forget it
from fastapi import APIRouter
router = APIRouter(dependencies=[Depends(require_api_key)])
