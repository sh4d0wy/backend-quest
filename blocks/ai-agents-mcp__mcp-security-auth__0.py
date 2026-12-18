from pydantic import AnyHttpUrl
from mcp.server import MCPServer
from mcp.server.auth.provider import AccessToken, TokenVerifier   # matches the SDK docs; recheck after upgrades
from mcp.server.auth.settings import AuthSettings

class JwtVerifier(TokenVerifier):
    async def verify_token(self, token: str) -> AccessToken | None:
        claims = decode_and_verify_jwt(token)      # your code: signature, exp, iss, and aud == this server
        if claims is None:
            return None
        return AccessToken(token=token, client_id=claims["azp"],
                           scopes=claims["scope"].split(), expires_at=claims["exp"],
                           resource=claims["aud"])   # must equal resource_server_url when validate_token_resource=True

mcp = MCPServer(
    "Notes",
    token_verifier=JwtVerifier(),
    auth=AuthSettings(
        issuer_url=AnyHttpUrl("https://auth.example.com"),
        resource_server_url=AnyHttpUrl("https://mcp.example.com"),
        required_scopes=["notes:read"],
        validate_token_resource=True,
    ),
)
