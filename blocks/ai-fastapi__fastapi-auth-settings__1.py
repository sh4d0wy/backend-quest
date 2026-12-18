import hmac, hashlib
from typing import Annotated
from fastapi import Depends, HTTPException, Security, status
from fastapi.security import APIKeyHeader

api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

async def require_key(key: Annotated[str | None, Security(api_key_header)],
                      db: Annotated[Db, Depends(get_db)]) -> Tenant:
    if not key:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "missing API key")
    digest = hashlib.sha256(key.encode()).hexdigest()    # store only hashes of keys
    tenant = await db.tenant_by_key_hash(digest)
    if tenant is None or not hmac.compare_digest(digest, tenant.key_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid API key")
    return tenant
