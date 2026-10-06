"""Runtime configuration.

Every setting is read from the environment with the ``YGG_`` prefix (``YGG_DATABASE_URL``), or
from a ``.env`` file in the working directory. Defaults target the development services in
``deploy/compose.dev.yml``; the S3 credentials have no default and come from the environment,
or from ``deploy/dev.env`` when the API runs from a repository checkout. An empty variable counts
as unset, so the production compose file can pass optional settings through as they are.
"""

from functools import lru_cache
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Later files win. A missing file is skipped, so outside a checkout only the environment and
# `.env` apply.
_ENV_FILES = ("deploy/dev.env", ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="YGG_",
        env_file=_ENV_FILES,
        env_ignore_empty=True,
        extra="ignore",
        frozen=True,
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
        900, ge=1, le=604800, description="Lifetime of presigned upload URLs."
    )
    download_url_ttl_seconds: int = Field(
        300, ge=1, le=604800, description="Lifetime of presigned asset download URLs."
    )
    upload_multipart_threshold_bytes: int = Field(
        64 * 2**20,
        ge=1,
        description="Assets of at least this many bytes upload in parts (64 MiB by default); "
        "smaller ones with one PUT.",
    )
    upload_part_size_bytes: int = Field(
        16 * 2**20,
        ge=5 * 2**20,
        le=5 * 2**30,
        description="Size of every multipart part but the last (16 MiB by default; S3 allows "
        "5 MiB to 5 GiB). With S3's 10,000 parts it also caps the size of one asset.",
    )
    pending_asset_ttl_seconds: int = Field(
        86400,
        ge=120,
        description="Seconds after its last upload URLs were issued that a pending asset counts "
        "as abandoned: the purge sweep deletes it, its object and the quota it held (one day by "
        "default; it must exceed the lifetime of upload URLs by a minute).",
    )

    # --- Retention ------------------------------------------------------------------------
    tombstone_retention_days: int | None = Field(
        None,
        ge=2,
        description="Days deleted patients, studies, series, assets and annotations are kept "
        "as tombstones (encrypted metadata included) before their rows are deleted for good. "
        "Clients that last synced longer ago list everything again (410 `sync-expired`). "
        "Unset: tombstones are kept for good.",
    )
    project_request_retention_days: int | None = Field(
        None,
        ge=1,
        description="Days approved and declined project requests (the requester's name, "
        "institution and email) are kept after the decision. Unset: kept for good.",
    )

    # --- Processors -----------------------------------------------------------------------
    processor_lease_seconds: int = Field(
        120,
        ge=4,
        le=3600,
        description="How long a job's lease lasts without a heartbeat; processors are asked to "
        "send one every quarter of it.",
    )
    processor_download_url_ttl_seconds: int = Field(
        3600,
        ge=60,
        le=604800,
        description="Lifetime of the presigned GET URLs a lease lists; the contract has no way "
        "to renew them, so they outlast a typical job.",
    )

    # --- HTTP -----------------------------------------------------------------------------
    web_origins: list[str] = Field(
        ["http://localhost:5173"],
        description="Origins the web app is served from. The bucket CORS rules allow them.",
    )
    max_request_bytes: int = Field(
        16 * 2**20,
        ge=2**20,
        description="Largest request body the API reads (16 MiB by default); larger ones get "
        "413. Bulk bytes go to object storage through presigned URLs, never through the API.",
    )
    api_cors_origins: list[str] = Field(
        [],
        description="Cross-origin callers the API answers with CORS headers. Development "
        "only: the web app reaches the API on its own origin (the Vite proxy in development).",
    )

    # --- Authentication -------------------------------------------------------------------
    auth_pepper: SecretStr = Field(
        description="Server secret (at least 32 characters) keying the OTP code hashes and the "
        "encryption of codes waiting in the email queue. Changing it invalidates pending codes.",
        min_length=32,
    )
    otp_ttl_seconds: int = Field(600, ge=60, description="Lifetime of an email code.")
    otp_max_attempts: int = Field(
        5, ge=1, description="Wrong guesses that burn an email code (each live code counts them)."
    )
    otp_failures_per_day: int = Field(
        10,
        ge=1,
        description="Failed code checks one address may have per UTC day, across all its codes, "
        "before each further failure delays the next check (1 minute, doubling up to "
        "otp_failure_max_delay_seconds). Passkey sign-in is unaffected.",
    )
    otp_failure_max_delay_seconds: int = Field(
        3600,
        ge=60,
        description="Longest delay a failed code check past the daily budget imposes.",
    )
    rate_limit_window_seconds: int = Field(
        3600, ge=1, description="Fixed window over which the rate limits below are counted."
    )
    otp_requests_per_email: int = Field(
        5,
        ge=1,
        description="Email codes one address may request per window from one client network "
        "(an IPv4 address or an IPv6 /64).",
    )
    otp_requests_per_email_total: int = Field(
        20,
        ge=1,
        description="Email codes one address may request per window from all networks together.",
    )
    auth_requests_per_ip: int = Field(
        30,
        ge=1,
        description="Unauthenticated sign-in requests (codes requested, codes checked, passkey "
        "challenges) one client may make per window, counted per kind. A client is its IPv4 "
        "address or its IPv6 /64.",
    )
    project_requests: bool = Field(
        True,
        description="Whether the public project request form is open. Turn it off on "
        "installations that take no requests: superadmins then create projects themselves.",
    )
    project_requests_per_ip: int = Field(
        10,
        ge=1,
        description="Project requests one client (IPv4 address or IPv6 /64) may submit per window.",
    )
    project_requests_per_email: int = Field(
        3, ge=1, description="Project requests one verified address may submit per window."
    )
    access_token_ttl_seconds: int = Field(600, ge=30, description="Lifetime of an access token.")
    session_idle_ttl_seconds: int = Field(
        1209600,
        ge=600,
        description="A session not refreshed for this long ends (14 days by default).",
    )
    refresh_grace_seconds: int = Field(
        30,
        ge=0,
        description="How long a just-rotated refresh token still works, for concurrent "
        "refreshes. Presenting it later revokes the session.",
    )
    webauthn_rp_id: str = Field(
        "localhost",
        description="WebAuthn relying-party ID: the registrable domain of the web app. "
        "Allowed origins are web_origins.",
    )
    webauthn_rp_name: str = Field("Yggdrasil", description="Relying-party name passkeys show.")

    # --- Email (SMTP) ---------------------------------------------------------------------
    smtp_host: str = Field("127.0.0.1", description="SMTP server.")
    smtp_port: int = Field(1025, ge=1, le=65535, description="SMTP port.")
    smtp_security: Literal["none", "starttls", "tls"] = Field(
        "none", description="Transport security: plain (development only), STARTTLS or TLS."
    )
    smtp_username: str | None = Field(None, description="SMTP user, if the server needs one.")
    smtp_password: SecretStr | None = Field(None, description="SMTP password.")
    smtp_from: str = Field(
        "Yggdrasil <no-reply@localhost>", description="From header of outgoing email."
    )

    # --- Monitoring -----------------------------------------------------------------------
    metrics_token: SecretStr | None = Field(
        None,
        min_length=32,
        description="Bearer token Prometheus sends to scrape /metrics. Unset, /metrics answers "
        "404; serve it only on an internal network either way.",
    )

    # --- Logging --------------------------------------------------------------------------
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = Field(
        "INFO", description="Minimum level of the JSON logs written to stderr."
    )

    @property
    def presign_endpoint_url(self) -> str:
        return self.s3_public_endpoint_url or self.s3_endpoint_url

    @model_validator(mode="after")
    def _pending_assets_outlive_their_urls(self) -> Self:
        """An abandoned upload is swept only once every URL issued for it has expired."""
        if self.pending_asset_ttl_seconds < self.s3_presign_expiry_seconds + 60:
            raise ValueError(
                f"YGG_PENDING_ASSET_TTL_SECONDS ({self.pending_asset_ttl_seconds}) must exceed "
                f"YGG_S3_PRESIGN_EXPIRY_SECONDS ({self.s3_presign_expiry_seconds}) by at least "
                "60 seconds."
            )
        return self

    @model_validator(mode="after")
    def _storage_host_outside_the_rp_id(self) -> Self:
        """Refuse an S3 host that is the WebAuthn RP ID or a subdomain of it (WP-38, H1).

        Browsers open presigned URLs on that host. If it sat under the RP ID, any page served
        from it (one stored-XSS bug in the storage stack) could ask for the users' passkeys with
        the app's RP ID, PRF output included, and set cookies for the app's domain.
        """
        host = _host(self.presign_endpoint_url)
        rp_id = self.webauthn_rp_id.lower().rstrip(".")
        if host == rp_id or host.endswith(f".{rp_id}"):
            raise ValueError(
                f"The S3 host browsers reach ({host}) must not be the WebAuthn RP ID ({rp_id}) "
                "or a subdomain of it: serve storage from a separate domain, e.g. "
                "https://ygg-data.example.net for an app at ygg.example.org "
                "(YGG_S3_PUBLIC_ENDPOINT_URL, or YGG_S3_URL in deploy/.env)."
            )
        return self


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").rstrip(".")


@lru_cache
def get_settings() -> Settings:
    return Settings()
