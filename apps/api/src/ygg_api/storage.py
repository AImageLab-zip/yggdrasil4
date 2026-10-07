"""Object storage over any S3 API.

The API never moves object bytes: browsers and processors transfer them with presigned URLs.
Two clients exist because they reach different endpoints:

- the **internal** client talks to storage from the server (HEAD, DELETE, ListParts and bucket
  configuration);
- the **presigner** signs URLs for the endpoint browsers reach. Signing is local computation.

boto3 is blocking, so every network call runs in a worker thread.
"""

import asyncio
import base64
import hashlib
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from fastapi import Depends, Request

from ygg_api.settings import Settings

if TYPE_CHECKING:  # boto3 type stubs are a development dependency
    from mypy_boto3_s3 import S3Client
    from mypy_boto3_s3.type_defs import (
        CompletedPartTypeDef,
        HeadObjectOutputTypeDef,
        MultipartUploadTypeDef,
        PartTypeDef,
    )

# Browsers fetch chunk ranges and upload parts; they read back the headers they need to
# resume and verify transfers.
CORS_METHODS = ["GET", "PUT", "HEAD"]
# Lowercase: browsers send preflight header names lowercased and Garage compares them
# case-sensitively.
CORS_ALLOWED_HEADERS = ["range", "content-type", "x-amz-checksum-sha256"]
CORS_EXPOSED_HEADERS = ["Content-Range", "Content-Length", "ETag"]
CORS_MAX_AGE_SECONDS = 3600
ABORT_INCOMPLETE_UPLOADS_AFTER_DAYS = 1
EXPORT_CORS_METHODS = ["GET", "HEAD"]
"""The export bucket serves downloads only; workers upload from outside browsers."""
EXPORT_CORS_ALLOWED_HEADERS = ["range"]
EXPORT_MAX_DAYS = 30
"""The longest an export is kept once ready (spec §14)."""
OBJECT_CONTENT_TYPE = "application/octet-stream"
"""The only Content-Type objects are uploaded and served with (presigned URLs sign it)."""

DELETE_BATCH = 1000
"""Keys per DeleteObjects request (the S3 maximum)."""
READ_BLOCK = 1024 * 1024
"""Bytes read at a time when the server hashes an object."""


def checksum_header(sha256: bytes) -> str:
    """The `x-amz-checksum-sha256` value of a SHA-256 digest: standard padded base64."""
    return base64.b64encode(sha256).decode("ascii")


def stored_sha256(head: HeadObjectOutputTypeDef) -> bytes | None:
    """The whole-object SHA-256 storage verified when the object was written (a single PUT
    that carried one), from its HEAD; None for a multipart object or a PUT without one."""
    value = head.get("ChecksumSHA256")
    if not value or head.get("ChecksumType", "FULL_OBJECT") != "FULL_OBJECT" or "-" in value:
        return None
    return base64.b64decode(value)


def put_headers(sha256: bytes) -> dict[str, str]:
    """The headers a presigned single PUT must carry, as upload slots list them: the URL signs
    the type and the object's SHA-256, which storage checks against the body."""
    return {"Content-Type": OBJECT_CONTENT_TYPE, "x-amz-checksum-sha256": checksum_header(sha256)}


def _client(settings: Settings, endpoint_url: str) -> S3Client:
    config = Config(
        region_name=settings.s3_region,
        signature_version="s3v4",
        s3={"addressing_style": "path"},
        # Garage and other S3 implementations reject the CRC checksums newer botocore adds
        # by default.
        request_checksum_calculation="when_required",
        response_checksum_validation="when_required",
        connect_timeout=5,
        read_timeout=30,
        retries={"max_attempts": 3, "mode": "standard"},
    )
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        aws_access_key_id=settings.s3_access_key_id,
        aws_secret_access_key=settings.s3_secret_access_key.get_secret_value(),
        config=config,
    )


def is_not_found(exc: ClientError) -> bool:
    return exc.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}


def is_no_such_upload(exc: ClientError) -> bool:
    """The multipart upload was completed, aborted, or never existed."""
    return exc.response.get("Error", {}).get("Code") in {"404", "NoSuchUpload"}


@dataclass(frozen=True)
class Storage:
    bucket: str
    client: S3Client
    presigner: S3Client
    presign_expiry_seconds: int

    @classmethod
    def from_settings(cls, settings: Settings) -> Storage:
        return cls(
            bucket=settings.s3_bucket,
            client=_client(settings, settings.s3_endpoint_url),
            presigner=_client(settings, settings.presign_endpoint_url),
            presign_expiry_seconds=settings.s3_presign_expiry_seconds,
        )

    @classmethod
    def for_exports(cls, settings: Settings) -> Storage:
        """The export bucket (architecture §18): plaintext archives, on the same S3 service
        and host as the assets, in a bucket of their own."""
        return cls(
            bucket=settings.s3_export_bucket,
            client=_client(settings, settings.s3_endpoint_url),
            presigner=_client(settings, settings.presign_endpoint_url),
            presign_expiry_seconds=settings.s3_presign_expiry_seconds,
        )

    # --- Presigned URLs (no network) ------------------------------------------------------

    # The S3 host serves inert downloads only (WP-38, review finding H1): whatever an object
    # holds, it never comes back as a page the browser would render or run.
    # - A single PUT must send `Content-Type: application/octet-stream`: the type is signed into
    #   the URL, so any other (or none) fails the signature.
    # - Multipart uploads are created with that type, which the object keeps.
    # - Downloads are answered as an octet-stream attachment, whatever the stored type.
    # Caddy enforces the same on the S3 host in production (deploy/caddy/Caddyfile).
    #
    # Upload URLs store exactly the declared bytes (WP-39, review finding M6):
    # - a single PUT signs its `Content-Length` and `x-amz-checksum-sha256`, so storage refuses
    #   any other length (403) or bytes (400), and the URL can only ever write the declared
    #   object again;
    # - a part signs its `Content-Length`; its bytes are checked when the upload completes
    #   (`sha256`), since neither contract gives the server the parts' digests.

    def presign_get(self, key: str, *, expires_in: int | None = None) -> str:
        return self._presign(
            "get_object",
            key,
            expires_in,
            ResponseContentType=OBJECT_CONTENT_TYPE,
            ResponseContentDisposition="attachment",
        )

    def presign_put(
        self, key: str, size: int, sha256: bytes, *, expires_in: int | None = None
    ) -> str:
        return self._presign(
            "put_object",
            key,
            expires_in,
            ContentType=OBJECT_CONTENT_TYPE,
            ContentLength=size,
            ChecksumSHA256=checksum_header(sha256),
        )

    def presign_checked_part(
        self,
        key: str,
        upload_id: str,
        part_number: int,
        size: int,
        sha256: bytes,
        *,
        expires_in: int | None = None,
    ) -> str:
        """A part URL that signs the part's length and SHA-256, for a multipart upload created
        with ``checksum=True``: storage refuses other lengths (403) and other bytes (400), so the
        URL can only store the declared part (export archives, architecture §18). The PUT sends
        `checked_part_headers(sha256)`."""
        return self._presign(
            "upload_part",
            key,
            expires_in,
            UploadId=upload_id,
            PartNumber=part_number,
            ContentLength=size,
            ChecksumSHA256=checksum_header(sha256),
        )

    def presign_upload_part(
        self,
        key: str,
        upload_id: str,
        part_number: int,
        size: int,
        *,
        expires_in: int | None = None,
    ) -> str:
        # A part's Content-Type is ignored: the object keeps the type its multipart upload was
        # created with (`create_multipart_upload`). It is not signed here because the frozen
        # processor contract (upload-response-v1) gives parts no headers to send; every HTTP
        # client sends the `Content-Length` it signs.
        return self._presign(
            "upload_part",
            key,
            expires_in,
            UploadId=upload_id,
            PartNumber=part_number,
            ContentLength=size,
        )

    def _presign(self, operation: str, key: str, expires_in: int | None, **params: Any) -> str:
        return self.presigner.generate_presigned_url(
            operation,
            Params={"Bucket": self.bucket, "Key": key, **params},
            ExpiresIn=expires_in or self.presign_expiry_seconds,
        )

    # --- Internal operations --------------------------------------------------------------

    async def head(self, key: str) -> HeadObjectOutputTypeDef | None:
        """Object metadata, with any checksum storage keeps for it, or ``None`` if the object
        does not exist."""
        try:
            return await asyncio.to_thread(
                self.client.head_object, Bucket=self.bucket, Key=key, ChecksumMode="ENABLED"
            )
        except ClientError as exc:
            if is_not_found(exc):
                return None
            raise

    async def sha256(self, key: str) -> bytes:
        """The SHA-256 of an object's bytes, read from storage."""

        def run() -> bytes:
            body = self.client.get_object(Bucket=self.bucket, Key=key)["Body"]
            digest = hashlib.sha256()
            for block in body.iter_chunks(READ_BLOCK):
                digest.update(block)
            return digest.digest()

        return await asyncio.to_thread(run)

    async def delete(self, key: str) -> None:
        """Delete an object. Deleting a missing object succeeds."""
        await asyncio.to_thread(self.client.delete_object, Bucket=self.bucket, Key=key)

    async def list_parts(self, key: str, upload_id: str) -> list[PartTypeDef]:
        """Every uploaded part of a multipart upload, in part-number order."""

        def list_all() -> list[PartTypeDef]:
            parts: list[PartTypeDef] = []
            paginator = self.client.get_paginator("list_parts")
            for page in paginator.paginate(Bucket=self.bucket, Key=key, UploadId=upload_id):
                parts.extend(page.get("Parts", []))
            return parts

        return await asyncio.to_thread(list_all)

    async def create_multipart_upload(self, key: str, *, checksum: bool = False) -> str:
        """Start a multipart upload; returns its upload ID. With ``checksum``, storage verifies
        each part against the SHA-256 its PUT carries (`presign_checked_part`)."""
        if checksum:
            created = await asyncio.to_thread(
                self.client.create_multipart_upload,
                Bucket=self.bucket,
                Key=key,
                ContentType=OBJECT_CONTENT_TYPE,
                ChecksumAlgorithm="SHA256",
            )
        else:
            created = await asyncio.to_thread(
                self.client.create_multipart_upload,
                Bucket=self.bucket,
                Key=key,
                ContentType=OBJECT_CONTENT_TYPE,
            )
        return created["UploadId"]

    async def complete_multipart_upload(
        self, key: str, upload_id: str, parts: list[CompletedPartTypeDef]
    ) -> None:
        await asyncio.to_thread(
            self.client.complete_multipart_upload,
            Bucket=self.bucket,
            Key=key,
            UploadId=upload_id,
            MultipartUpload={"Parts": parts},
        )

    async def abort_multipart_upload(self, key: str, upload_id: str) -> None:
        """Abort a multipart upload and drop its parts. A missing upload is not an error."""
        try:
            await asyncio.to_thread(
                self.client.abort_multipart_upload, Bucket=self.bucket, Key=key, UploadId=upload_id
            )
        except ClientError as exc:
            if not is_no_such_upload(exc):
                raise

    async def delete_many(self, keys: list[str]) -> None:
        """Delete objects in batches; missing ones are not an error. Raises on any failure."""

        def run() -> None:
            for start in range(0, len(keys), DELETE_BATCH):
                self._delete_batch(keys[start : start + DELETE_BATCH])

        await asyncio.to_thread(run)

    def _delete_batch(self, keys: list[str]) -> None:
        if not keys:
            return
        result = self.client.delete_objects(
            Bucket=self.bucket,
            Delete={"Objects": [{"Key": key} for key in keys], "Quiet": True},
        )
        if errors := result.get("Errors"):
            raise RuntimeError(f"Storage refused to delete {len(errors)} objects: {errors[:3]}")

    async def list_keys(self, prefix: str = "") -> list[str]:
        """Every object key under ``prefix``."""

        def run() -> list[str]:
            keys: list[str] = []
            paginator = self.client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
                keys.extend(item["Key"] for item in page.get("Contents", []))
            return keys

        return await asyncio.to_thread(run)

    async def delete_prefix(self, prefix: str) -> int:
        """Delete every object whose key starts with ``prefix``; returns how many there were."""
        if not prefix.endswith("/"):
            raise ValueError("A prefix to delete must end with '/'")

        def run() -> int:
            deleted = 0
            paginator = self.client.get_paginator("list_objects_v2")
            for page in paginator.paginate(
                Bucket=self.bucket, Prefix=prefix, PaginationConfig={"PageSize": DELETE_BATCH}
            ):
                keys = [item["Key"] for item in page.get("Contents", [])]
                self._delete_batch(keys)
                deleted += len(keys)
            return deleted

        return await asyncio.to_thread(run)

    async def list_multipart_uploads(self, prefix: str) -> list[MultipartUploadTypeDef]:
        """The multipart uploads in progress under ``prefix``."""

        def run() -> list[MultipartUploadTypeDef]:
            uploads: list[MultipartUploadTypeDef] = []
            paginator = self.client.get_paginator("list_multipart_uploads")
            for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
                uploads.extend(page.get("Uploads", []))
            return uploads

        return await asyncio.to_thread(run)

    async def list_prefixes(self, prefix: str) -> set[str]:
        """The "directories" right below ``prefix`` (up to the next `/`) that hold objects or
        multipart uploads in progress, such as ``p/{project_id}/`` below ``p/``."""

        def run() -> set[str]:
            found: set[str] = set()
            objects = self.client.get_paginator("list_objects_v2")
            for page in objects.paginate(Bucket=self.bucket, Prefix=prefix, Delimiter="/"):
                found.update(item["Prefix"] for item in page.get("CommonPrefixes", []))
            uploads = self.client.get_paginator("list_multipart_uploads")
            for listing in uploads.paginate(Bucket=self.bucket, Prefix=prefix, Delimiter="/"):
                found.update(item["Prefix"] for item in listing.get("CommonPrefixes", []))
            return found

        return await asyncio.to_thread(run)

    async def ping(self) -> None:
        """Raise unless the bucket is reachable with the configured credentials."""
        await asyncio.to_thread(self.client.head_bucket, Bucket=self.bucket)

    async def bootstrap(self, web_origins: list[str]) -> None:
        """Configure the bucket for browser transfers. Idempotent.

        - CORS lets the web origins GET, PUT and HEAD with ``Range``, ``Content-Type`` and
          ``x-amz-checksum-sha256`` and read ``Content-Range``, ``Content-Length`` and ``ETag``.
        - A lifecycle rule aborts multipart uploads left incomplete for a day.
        """

        def apply() -> None:
            self.client.put_bucket_cors(
                Bucket=self.bucket,
                CORSConfiguration={
                    "CORSRules": [
                        {
                            "AllowedOrigins": web_origins,
                            "AllowedMethods": CORS_METHODS,
                            "AllowedHeaders": CORS_ALLOWED_HEADERS,
                            "ExposeHeaders": CORS_EXPOSED_HEADERS,
                            "MaxAgeSeconds": CORS_MAX_AGE_SECONDS,
                        }
                    ]
                },
            )
            self.client.put_bucket_lifecycle_configuration(
                Bucket=self.bucket,
                LifecycleConfiguration={
                    "Rules": [
                        {
                            "ID": "abort-incomplete-multipart-uploads",
                            "Status": "Enabled",
                            "Filter": {"Prefix": ""},
                            "AbortIncompleteMultipartUpload": {
                                "DaysAfterInitiation": ABORT_INCOMPLETE_UPLOADS_AFTER_DAYS
                            },
                        }
                    ]
                },
            )

        await asyncio.to_thread(apply)

    async def bootstrap_exports(self, web_origins: list[str], build_timeout_hours: int) -> None:
        """Configure the export bucket. Idempotent.

        - CORS lets the web origins GET and HEAD with ``Range`` (downloads only).
        - Lifecycle: multipart uploads left incomplete longer than the build timeout are
          aborted, and objects older than the longest an export can live (build timeout plus 30
          days, plus a day) expire, a backstop behind the export sweep.
        """
        build_days = -(-build_timeout_hours // 24)

        def apply() -> None:
            self.client.put_bucket_cors(
                Bucket=self.bucket,
                CORSConfiguration={
                    "CORSRules": [
                        {
                            "AllowedOrigins": web_origins,
                            "AllowedMethods": EXPORT_CORS_METHODS,
                            "AllowedHeaders": EXPORT_CORS_ALLOWED_HEADERS,
                            "ExposeHeaders": CORS_EXPOSED_HEADERS,
                            "MaxAgeSeconds": CORS_MAX_AGE_SECONDS,
                        }
                    ]
                },
            )
            self.client.put_bucket_lifecycle_configuration(
                Bucket=self.bucket,
                LifecycleConfiguration={
                    "Rules": [
                        {
                            "ID": "abort-incomplete-multipart-uploads",
                            "Status": "Enabled",
                            "Filter": {"Prefix": ""},
                            "AbortIncompleteMultipartUpload": {
                                "DaysAfterInitiation": build_days + 1
                            },
                        },
                        {
                            "ID": "expire-archives",
                            "Status": "Enabled",
                            "Filter": {"Prefix": ""},
                            "Expiration": {"Days": build_days + EXPORT_MAX_DAYS + 1},
                        },
                    ]
                },
            )

        await asyncio.to_thread(apply)


def checked_part_headers(sha256: bytes) -> dict[str, str]:
    """The headers a part PUT from `presign_checked_part` must carry."""
    return {"x-amz-checksum-sha256": checksum_header(sha256)}


def get_storage(request: Request) -> Storage:
    storage: Storage = request.app.state.storage
    return storage


AppStorage = Annotated[Storage, Depends(get_storage)]
"""The application's storage, as a route dependency."""


def get_export_storage(request: Request) -> Storage:
    storage: Storage = request.app.state.export_storage
    return storage


ExportStorage = Annotated[Storage, Depends(get_export_storage)]
"""The export bucket, as a route dependency."""
