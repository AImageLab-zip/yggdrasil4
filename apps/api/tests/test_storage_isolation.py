"""The S3 host serves inert downloads only (WP-38, review finding H1), against the compose Garage.

An uploader must not be able to store a page that the S3 host then serves as one: presigned PUTs
sign ``Content-Type: application/octet-stream`` and presigned GETs override the type and the
disposition, whatever the object was stored with.
"""

import hashlib

import httpx2
import pytest

from ygg_api.storage import OBJECT_CONTENT_TYPE, Storage, checksum_header, put_headers

PAGE = b"<!doctype html><title>x</title><script>document.title = 'ran'</script>"
PAGE_SHA256 = hashlib.sha256(PAGE).digest()


async def test_a_put_with_another_content_type_is_refused(storage: Storage, s3_prefix: str) -> None:
    key = f"{s3_prefix}page"
    async with httpx2.AsyncClient() as http:
        for content_type in ("text/html", "image/svg+xml", None):
            headers = {"x-amz-checksum-sha256": checksum_header(PAGE_SHA256)}
            if content_type:
                headers["Content-Type"] = content_type
            url = storage.presign_put(key, len(PAGE), PAGE_SHA256)
            put = await http.put(url, content=PAGE, headers=headers)
            # Garage: 403 for a header whose value breaks the signature, 400 for a missing one.
            assert put.status_code in {400, 403}, (content_type, put.status_code, put.text)
    assert await storage.head(key) is None


async def test_a_multipart_upload_is_stored_as_an_octet_stream(
    storage: Storage, s3_prefix: str
) -> None:
    """Parts cannot choose the object's type: it is fixed when the upload is created."""
    key = f"{s3_prefix}parts"
    upload_id = await storage.create_multipart_upload(key)
    url = storage.presign_upload_part(key, upload_id, 1, len(PAGE))
    async with httpx2.AsyncClient() as http:
        stored = await http.put(url, content=PAGE, headers={"Content-Type": "text/html"})
        assert stored.status_code == 200, stored.text
        parts = await storage.list_parts(key, upload_id)
        await storage.complete_multipart_upload(
            key, upload_id, [{"PartNumber": p["PartNumber"], "ETag": p["ETag"]} for p in parts]
        )
        head = await storage.head(key)
        assert head is not None
        assert head["ContentType"] == OBJECT_CONTENT_TYPE
        got = await http.get(storage.presign_get(key))
    assert got.headers["content-type"] == "application/octet-stream"
    assert got.headers["content-disposition"] == "attachment"


@pytest.mark.parametrize("stored_type", ["text/html", "application/octet-stream"])
async def test_a_presigned_get_is_an_octet_stream_attachment(
    storage: Storage, s3_prefix: str, stored_type: str
) -> None:
    key = f"{s3_prefix}object"
    # Whatever type an object was stored with (here through the internal client, as an older
    # upload or another tool might have), downloads are inert.
    storage.client.put_object(Bucket=storage.bucket, Key=key, Body=PAGE, ContentType=stored_type)
    async with httpx2.AsyncClient() as http:
        got = await http.get(storage.presign_get(key))
    assert got.status_code == 200, got.text
    assert got.content == PAGE
    assert got.headers["content-type"] == "application/octet-stream"
    assert got.headers["content-disposition"] == "attachment"


async def test_a_put_signed_for_octet_stream_round_trips(storage: Storage, s3_prefix: str) -> None:
    key = f"{s3_prefix}object"
    async with httpx2.AsyncClient() as http:
        put = await http.put(
            storage.presign_put(key, len(PAGE), PAGE_SHA256),
            content=PAGE,
            headers=put_headers(PAGE_SHA256),
        )
        assert put.status_code == 200, put.text
        got = await http.get(storage.presign_get(key))
    assert got.content == PAGE
    assert got.headers["content-type"] == "application/octet-stream"
