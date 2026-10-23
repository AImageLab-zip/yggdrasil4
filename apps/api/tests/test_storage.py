"""Storage against the compose RustFS: presigned transfers, CORS and internal operations."""

import hashlib
import os

import httpx2
import pytest

from ygg_api.settings import Settings
from ygg_api.storage import Storage, put_headers

ORIGIN = "http://localhost:5173"


@pytest.fixture(scope="session", autouse=True)
async def _bucket_configured(storage: Storage, settings: Settings) -> None:
    assert ORIGIN in settings.web_origins
    await storage.bootstrap(settings.web_origins, settings.export_build_timeout_hours)


async def test_presigned_put_then_ranged_get_from_a_web_origin(
    storage: Storage, s3_prefix: str
) -> None:
    key = f"{s3_prefix}object"
    content = os.urandom(1000)

    async with httpx2.AsyncClient() as http:
        sha256 = hashlib.sha256(content).digest()
        put = await http.put(
            storage.presign_put(key, len(content), sha256),
            content=content,
            headers=put_headers(sha256),
        )
        assert put.status_code == 200, put.text

        # Browsers send the bound checksum as a header, so CORS must allow it.
        upload = await http.options(
            storage.presign_put(key, len(content), sha256),
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "content-type,x-amz-checksum-sha256",
            },
        )
        assert upload.status_code == 200, upload.text
        allowed = upload.headers["access-control-allow-headers"].lower()
        assert "x-amz-checksum-sha256" in allowed

        url = storage.presign_get(key)
        preflight = await http.options(
            url,
            headers={
                "Origin": ORIGIN,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "range",
            },
        )
        assert preflight.status_code == 200, preflight.text
        assert preflight.headers["access-control-allow-origin"] == ORIGIN
        assert "GET" in preflight.headers["access-control-allow-methods"]
        assert "range" in preflight.headers["access-control-allow-headers"].lower()

        ranged = await http.get(url, headers={"Origin": ORIGIN, "Range": "bytes=100-199"})
        assert ranged.status_code == 206
        assert ranged.content == content[100:200]
        assert ranged.headers["content-range"] == "bytes 100-199/1000"
        assert ranged.headers["access-control-allow-origin"] == ORIGIN
        exposed = ranged.headers["access-control-expose-headers"].lower()
        assert {"content-range", "content-length", "etag"} <= {
            h.strip() for h in exposed.split(",")
        }

        whole = await http.get(url)
        assert whole.status_code == 200
        assert whole.content == content


async def test_preflight_from_an_unknown_origin_is_refused(
    storage: Storage, s3_prefix: str
) -> None:
    async with httpx2.AsyncClient() as http:
        preflight = await http.options(
            storage.presign_get(f"{s3_prefix}object"),
            headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
        )
    # Garage still adds `Access-Control-Allow-Origin: *` to the error (RustFS and SeaweedFS do
    # not), but browsers fail a preflight on any non-2xx status.
    assert preflight.status_code == 403


async def test_head_and_delete(storage: Storage, s3_prefix: str) -> None:
    key = f"{s3_prefix}object"
    assert await storage.head(key) is None

    storage.client.put_object(Bucket=storage.bucket, Key=key, Body=b"ciphertext")
    head = await storage.head(key)
    assert head is not None
    assert head["ContentLength"] == len(b"ciphertext")

    await storage.delete(key)
    assert await storage.head(key) is None
    await storage.delete(key)  # Deleting again is not an error.


async def test_list_parts_of_a_multipart_upload(storage: Storage, s3_prefix: str) -> None:
    key = f"{s3_prefix}multipart"
    upload = storage.client.create_multipart_upload(Bucket=storage.bucket, Key=key)
    upload_id = upload["UploadId"]
    try:
        assert await storage.list_parts(key, upload_id) == []
        for number in (1, 2):
            storage.client.upload_part(
                Bucket=storage.bucket,
                Key=key,
                UploadId=upload_id,
                PartNumber=number,
                Body=os.urandom(5 * 1024 * 1024),
            )
        parts = await storage.list_parts(key, upload_id)
        assert [p["PartNumber"] for p in parts] == [1, 2]
        assert all(p["Size"] == 5 * 1024 * 1024 for p in parts)
    finally:
        storage.client.abort_multipart_upload(Bucket=storage.bucket, Key=key, UploadId=upload_id)


async def test_bootstrap_sets_cors_and_the_lifecycle_rules(
    storage: Storage, settings: Settings
) -> None:
    cors = storage.client.get_bucket_cors(Bucket=storage.bucket)["CORSRules"]
    assert len(cors) == 1
    assert cors[0]["AllowedOrigins"] == settings.web_origins
    assert sorted(cors[0]["AllowedMethods"]) == ["GET", "HEAD", "PUT"]

    # Assets abort their uploads after a day; export archives (the exports/ prefix) after the
    # build timeout, and expire after the longest an export can live (RustFS, Garage and SeaweedFS
    # accept both).
    build_days = -(-settings.export_build_timeout_hours // 24)
    rules = storage.client.get_bucket_lifecycle_configuration(Bucket=storage.bucket)["Rules"]
    assert [
        (
            r["Filter"].get("Prefix"),
            r.get("AbortIncompleteMultipartUpload"),
            r.get("Expiration"),
        )
        for r in rules
    ] == [
        ("p/", {"DaysAfterInitiation": 1}, None),
        ("exports/", {"DaysAfterInitiation": build_days + 1}, None),
        ("exports/", None, {"Days": build_days + 31}),
    ]
