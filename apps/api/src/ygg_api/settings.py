"""Runtime configuration.

Every setting is read from the environment with the ``YGG_`` prefix (``YGG_DATABASE_URL``), or
from a ``.env`` file in the working directory. Defaults target the development services in
``deploy/compose.dev.yml``; the S3 credentials have no default and come from the environment,
or from ``deploy/dev.env`` when the API runs from a repository checkout.
"""

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

# Later files win. A missing file is skipped, so outside a checkout only the environment and
# `.env` apply.
_ENV_FILES = ("deploy/dev.env", ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="YGG_", env_file=_ENV_FILES, extra="ignore", frozen=True
    )

    # --- Database -------------------------------------------------------------------------
    database_url: str = Field(
        "postgresql://ygg:ygg@127.0.0.1:5432/ygg",
        description="libpq connection URI of the PostgreSQL database.",
    )
    database_pool_min_size: int = Field(1, ge=0, description="Connections kept open.")
    database_pool_max_size: int = Field(10, ge=1, description="Upper bound on connections.")

    # --- Object storage (any S3 API) ------------------------------------------------------
    s3_endpoint_url: str = Field(
        "http://127.0.0.1:3900",
        description="S3 endpoint the API itself uses (HEAD, DELETE, ListParts, bucket config).",
    )
    s3_public_endpoint_url: str | None = Field(
        None,
        description="S3 endpoint browsers reach; presigned URLs point here. "
        "Defaults to s3_endpoint_url.",
    )
    s3_region: str = Field("garage", description="Region used for request signing.")
    s3_bucket: str = Field("ygg-dev", description="Bucket holding all encrypted objects.")
    s3_access_key_id: str = Field(description="S3 access key ID.")
    s3_secret_access_key: SecretStr = Field(description="S3 secret access key.")
    s3_presign_expiry_seconds: int = Field(
        900, ge=1, le=604800, description="Lifetime of presigned URLs."
    )

    # --- HTTP -----------------------------------------------------------------------------
    web_origins: list[str] = Field(
        ["http://localhost:5173"],
        description="Origins the web app is served from. The bucket CORS rules allow them.",
    )
    api_cors_origins: list[str] = Field(
        [],
        description="Cross-origin callers the API answers with CORS headers. Development "
        "only: the web app reaches the API on its own origin (the Vite proxy in development).",
    )

    # --- Logging --------------------------------------------------------------------------
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = Field(
        "INFO", description="Minimum level of the JSON logs written to stderr."
    )

    @property
    def presign_endpoint_url(self) -> str:
        return self.s3_public_endpoint_url or self.s3_endpoint_url


@lru_cache
def get_settings() -> Settings:
    return Settings()
