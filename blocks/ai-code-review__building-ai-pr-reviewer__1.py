import time, jwt, httpx   # PyJWT (with cryptography installed)

def app_jwt(app_id: str, private_key_pem: str) -> str:
    now = int(time.time())
    return jwt.encode({"iat": now - 60, "exp": now + 9 * 60, "iss": app_id},
                      private_key_pem, algorithm="RS256")

async def installation_token(client: httpx.AsyncClient, installation_id: int) -> str:
    r = await client.post(
        f"https://api.github.com/app/installations/{installation_id}/access_tokens",
        headers={"Authorization": f"Bearer {app_jwt(APP_ID, PRIVATE_KEY)}",
                 "Accept": "application/vnd.github+json"})
    r.raise_for_status()
    return r.json()["token"]
