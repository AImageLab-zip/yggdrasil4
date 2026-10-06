"""Provisioning the API's key and bucket through Garage's admin API (WP-45, ``ygg_api.garage``).

The development Garage has no admin API, so these run against a Garage you start yourself, and
are skipped otherwise; the smoke suite (``deploy/smoke.sh``) runs the same code on every start of
the production stack, twice. For example:

    docker run -d --name garage-admin-test -p 127.0.0.1:13903:3903 \\
      -v "$PWD/deploy/garage/garage.prod.toml:/etc/garage.toml:ro" \\
      --tmpfs /var/lib/garage/meta --tmpfs /var/lib/garage/data \\
      -e GARAGE_RPC_SECRET="$(openssl rand -hex 32)" -e GARAGE_ADMIN_TOKEN=test-token \\
      dxflrs/garage:v2.4.1 /garage server --single-node
    # with `api_bind_addr = "[::]:3903"` in [admin] (a copy of the file), then:
    YGG_TEST_GARAGE_ADMIN_URL=http://127.0.0.1:13903 YGG_TEST_GARAGE_ADMIN_TOKEN=test-token \\
      uv run pytest apps/api/tests/test_garage.py
"""

import os
import secrets
from collections.abc import Iterator

import pytest

from ygg_api.garage import GarageAdmin, GarageError

URL = os.environ.get("YGG_TEST_GARAGE_ADMIN_URL")
TOKEN = os.environ.get("YGG_TEST_GARAGE_ADMIN_TOKEN", "")

pytestmark = pytest.mark.skipif(not URL, reason="set YGG_TEST_GARAGE_ADMIN_URL")


@pytest.fixture
def admin() -> GarageAdmin:
    assert URL is not None
    return GarageAdmin(URL, TOKEN)


@pytest.fixture
def names(admin: GarageAdmin) -> Iterator[tuple[str, str, str]]:
    """A fresh key ID, secret and bucket name; the key and bucket are deleted afterwards."""
    key_id, bucket = f"GK{secrets.token_hex(12)}", f"ygg-test-{secrets.token_hex(4)}"
    yield key_id, secrets.token_hex(32), bucket
    status, info = admin.call("GetBucketInfo", query={"globalAlias": bucket})
    if status == 200:
        admin.call("DeleteBucket", query={"id": info["id"]}, body={})
    admin.call("DeleteKey", query={"id": key_id}, body={})


def test_provision_creates_the_key_and_bucket_and_is_idempotent(
    admin: GarageAdmin, names: tuple[str, str, str]
) -> None:
    key_id, secret, bucket = names
    admin.provision(access_key_id=key_id, secret_access_key=secret, bucket=bucket)
    admin.provision(access_key_id=key_id, secret_access_key=secret, bucket=bucket)

    status, info = admin.call("GetBucketInfo", query={"globalAlias": bucket})
    assert status == 200
    [grant] = [k for k in info["keys"] if k["accessKeyId"] == key_id]
    assert grant["permissions"] == {"read": True, "write": True, "owner": True}


def test_provision_refuses_a_key_with_another_secret(
    admin: GarageAdmin, names: tuple[str, str, str]
) -> None:
    key_id, secret, bucket = names
    admin.provision(access_key_id=key_id, secret_access_key=secret, bucket=bucket)
    with pytest.raises(GarageError, match="with another secret"):
        admin.provision(access_key_id=key_id, secret_access_key="0" * 64, bucket=bucket)


def test_a_wrong_token_is_an_error(names: tuple[str, str, str]) -> None:
    assert URL is not None
    key_id, secret, bucket = names
    with pytest.raises(GarageError, match="GetKeyInfo answered 403"):
        GarageAdmin(URL, "wrong").provision(
            access_key_id=key_id, secret_access_key=secret, bucket=bucket
        )
