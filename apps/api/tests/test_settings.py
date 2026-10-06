"""Settings checks that keep a deployment's layout safe (WP-38)."""

from typing import Any

import pytest
from pydantic import ValidationError

from ygg_api.settings import Settings

REQUIRED: dict[str, Any] = {
    "s3_access_key_id": "GK0000",
    "s3_secret_access_key": "secret",
    "auth_pepper": "p" * 32,
}


def settings(s3: str, rp_id: str) -> Settings:
    return Settings(s3_public_endpoint_url=s3, webauthn_rp_id=rp_id, **REQUIRED)


@pytest.mark.parametrize(
    ("s3", "rp_id"),
    [
        ("https://s3.ygg.example.org", "ygg.example.org"),
        ("https://ygg.example.org:9000", "ygg.example.org"),
        ("https://S3.YGG.Example.org.", "ygg.example.org"),
        ("https://a.b.ygg.example.org/bucket", "Ygg.Example.Org"),
        ("http://localhost:3900", "localhost"),
    ],
)
def test_an_s3_host_under_the_rp_id_is_refused(s3: str, rp_id: str) -> None:
    with pytest.raises(ValidationError, match="must not be the WebAuthn RP ID"):
        settings(s3, rp_id)


@pytest.mark.parametrize(
    ("s3", "rp_id"),
    [
        ("https://ygg-data.example.net", "ygg.example.org"),
        ("https://s3.example.org", "ygg.example.org"),
        ("https://notygg.example.org", "ygg.example.org"),
        ("http://127.0.0.1:3900", "localhost"),
    ],
)
def test_an_s3_host_outside_the_rp_id_passes(s3: str, rp_id: str) -> None:
    assert settings(s3, rp_id).presign_endpoint_url == s3


def test_the_internal_endpoint_counts_when_no_public_one_is_set() -> None:
    with pytest.raises(ValidationError, match="must not be the WebAuthn RP ID"):
        Settings(
            s3_endpoint_url="https://s3.ygg.example.org",
            s3_public_endpoint_url=None,
            webauthn_rp_id="ygg.example.org",
            **REQUIRED,
        )
