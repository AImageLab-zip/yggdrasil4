"""Provision the API's bucket and key on a Garage server through its admin API (v2).

The production stack (``deploy/compose.yml``) runs one Garage node. It once created the bucket
and key itself from ``GARAGE_DEFAULT_*`` variables, which put the S3 secret key in Garage's
environment, where ``docker inspect`` shows it (review finding L17). Now ``ygg-admin
storage-bootstrap`` does it here when ``YGG_GARAGE_ADMIN_URL`` is set, with the admin token and
the secret key read from files. Garage serves its admin API on a Unix socket in a volume only
the ``migrate`` service mounts, so no network reaches it.

Every step is idempotent: an existing key must hold the same secret, an existing bucket is
reused, and the key's read, write and owner rights (owner for the CORS and lifecycle rules) are
granted again.
"""

import http.client
import json
import socket
from typing import Any
from urllib.parse import urlencode, urlsplit


class GarageError(RuntimeError):
    """The admin API refused a request, or provisioning found a conflicting key."""


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._path)
        self.sock = sock


class GarageAdmin:
    """A client of Garage's admin API at ``url``: ``unix:/path/to/admin.sock`` or
    ``http://host:3903``."""

    def __init__(self, url: str, token: str, *, timeout: float = 10.0) -> None:
        self._url = url
        self._token = token
        self._timeout = timeout

    def _connection(self) -> http.client.HTTPConnection:
        if self._url.startswith("unix:"):
            return _UnixConnection(self._url.removeprefix("unix:"), self._timeout)
        parts = urlsplit(self._url)
        if parts.scheme != "http" or not parts.hostname:
            raise GarageError(
                f"Unsupported Garage admin URL {self._url!r}: use unix:<path> or http://"
            )
        return http.client.HTTPConnection(parts.hostname, parts.port or 3903, timeout=self._timeout)

    def call(
        self, endpoint: str, *, query: dict[str, str] | None = None, body: object = None
    ) -> tuple[int, Any]:
        """``GET /v2/<endpoint>`` (or ``POST`` with a JSON ``body``): the status and the JSON
        answer."""
        path = f"/v2/{endpoint}" + (f"?{urlencode(query)}" if query else "")
        headers = {"Authorization": f"Bearer {self._token}"}
        payload = None
        if body is not None:
            payload = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        connection = self._connection()
        try:
            connection.request("POST" if body is not None else "GET", path, payload, headers)
            response = connection.getresponse()
            text = response.read()
        finally:
            connection.close()
        return response.status, json.loads(text) if text else None

    def _expect(self, endpoint: str, status: int, answer: Any) -> Any:
        if status != 200:
            code = answer.get("code") if isinstance(answer, dict) else None
            raise GarageError(f"Garage {endpoint} answered {status} ({code or 'no code'})")
        return answer

    def provision(self, *, access_key_id: str, secret_access_key: str, bucket: str) -> None:
        """Make sure the key and the bucket exist and the key may read, write and own it."""
        status, key = self.call("GetKeyInfo", query={"id": access_key_id, "showSecretKey": "true"})
        if status == 404:
            status, key = self.call(
                "ImportKey",
                body={
                    "accessKeyId": access_key_id,
                    "secretAccessKey": secret_access_key,
                    "name": "ygg-api",
                },
            )
            self._expect("ImportKey", status, key)
        else:
            self._expect("GetKeyInfo", status, key)
            if key.get("secretAccessKey") != secret_access_key:
                raise GarageError(
                    f"Garage already has the access key {access_key_id} with another secret; "
                    "keep the secret key of a running instance unchanged"
                )

        status, info = self.call("GetBucketInfo", query={"globalAlias": bucket})
        if status == 404:
            status, info = self.call("CreateBucket", body={"globalAlias": bucket})
            info = self._expect("CreateBucket", status, info)
        else:
            info = self._expect("GetBucketInfo", status, info)

        status, answer = self.call(
            "AllowBucketKey",
            body={
                "bucketId": info["id"],
                "accessKeyId": access_key_id,
                "permissions": {"read": True, "write": True, "owner": True},
            },
        )
        self._expect("AllowBucketKey", status, answer)
