from functools import lru_cache
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="APP_", extra="ignore")

    openai_api_key: SecretStr          # APP_OPENAI_API_KEY
    database_url: str
    jwt_public_key: str                # PEM public key used to verify RS256 tokens
    default_model: str = "fast"
    max_tokens_cap: int = 2048
    debug: bool = False

@lru_cache
def get_settings() -> Settings:
    return Settings()                  # raises ValidationError at startup if something is missing
